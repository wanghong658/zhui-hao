/* ============================================================================
 * 开奖取数与解析（Node 端共享模块）
 * 被两个入口复用：
 *   - server.js      本地服务
 *   - api/draws.js   部署到 Vercel 等平台的 Serverless 函数
 * ========================================================================== */
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');

const UPSTREAM = {
  ssq: {
    url: 'https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice' +
      '?name=ssq&issueCount=&issueStart=&issueEnd=&dayStart=&dayEnd=&pageNo=1&pageSize=30&week=&systemType=PC',
    referer: 'https://www.cwl.gov.cn/ygkj/wqkjgg/ssq/'
  },
  dlt: {
    url: 'https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry' +
      '?gameNo=85&provinceId=0&pageSize=30&isVerify=1&pageNo=1',
    referer: 'https://www.sporttery.cn/'
  }
};

/* 备用源：500.com 历史开奖页
 * 官方接口对境外 IP 有风控（双色球 403 / 大乐透 567），GitHub Actions 的机器在境外，
 * 所以必须有一条国内可访问的备用通道。这里解析它的历史表格，只取
 * 期号 / 号码 / 奖池 / 一、二等奖的单注奖金与注数；三~七等奖是固定奖，对奖内核自带兜底。 */
const BACKUP = {
  ssq: 'https://datachart.500.com/ssq/history/newinc/history.php?start=25001&end=26999',
  dlt: 'https://datachart.500.com/dlt/history/newinc/history.php?start=25001&end=26999'
};

function numOf(s) {
  var v = parseInt(String(s || '').replace(/[^0-9]/g, ''), 10);
  return isNaN(v) ? 0 : v;
}

function parse500(html, game) {
  var rows = html.match(/<tr class="t_tr1">[\s\S]*?<\/tr>/g) || [];
  var list = [];
  for (var i = 0; i < rows.length; i++) {
    var tds = [];
    var re = /<td[^>]*>([\s\S]*?)<\/td>/g;
    var m;
    while ((m = re.exec(rows[i])) !== null) {
      tds.push(m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').replace(/\s+/g, '').trim());
    }
    var issueIdx = -1;
    for (var k = 0; k < tds.length; k++) {
      if (/^\d{5}$/.test(tds[k])) { issueIdx = k; break; }
    }
    if (issueIdx < 0) continue;

    // 期号后面紧跟 7 个开奖号码（双色球 6 红 + 1 蓝；大乐透 5 前区 + 2 后区）
    var nums = [];
    for (var j = issueIdx + 1; j < tds.length && nums.length < 7; j++) {
      if (/^\d{1,2}$/.test(tds[j])) nums.push(parseInt(tds[j], 10));
    }
    if (nums.length < 7) continue;

    // 之后依次是：奖池、一等奖注数、一等奖奖金、二等奖注数、二等奖奖金、总投注额、开奖日期
    var tail = [];
    for (var t = issueIdx + 8; t < tds.length; t++) {
      if (tds[t] !== '') tail.push(tds[t]);
    }
    var dateIdx = -1;
    for (var d = tail.length - 1; d >= 0; d--) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(tail[d])) { dateIdx = d; break; }
    }
    if (dateIdx < 5) continue;

    var prizes = {};
    var a1 = numOf(tail[dateIdx - 4]);
    var a2 = numOf(tail[dateIdx - 2]);
    if (a1 > 0) prizes[1] = { amount: a1 };
    if (a2 > 0) prizes[2] = { amount: a2 };

    var raw = tds[issueIdx];                       // 26149 这种 2 位年 + 3 位序
    var issue = game === 'dlt' ? raw : '20' + raw; // 双色球内部统一成 7 位，例如 2026149

    list.push({
      game: game,
      issue: issue,
      date: tail[dateIdx],
      main: game === 'dlt' ? nums.slice(0, 5) : nums.slice(0, 6),
      sub: game === 'dlt' ? nums.slice(5) : nums.slice(6),
      prizes: prizes,
      pool: numOf(tail[dateIdx - 6]),
      source: '500'
    });
  }
  return list;
}

function fetch500(game) {
  var key = game === 'dlt' ? 'dlt' : 'ssq';
  return httpGet(BACKUP[key], { Referer: 'https://datachart.500.com/' }).then(function (html) {
    var list = parse500(html, key);
    if (!list.length) throw new Error('备用源解析为空');
    list.source = '500';
    return list;
  });
}

function httpGet(urlStr, headers, redirects) {
  redirects = redirects || 0;
  return new Promise(function (resolve, reject) {
    if (redirects > 3) return reject(new Error('重定向过多'));
    const u = new URL(urlStr);
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: 'GET',
      timeout: 15000,
      headers: Object.assign({
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        'Accept': '*/*',
        'Accept-Encoding': 'gzip, deflate'
      }, headers || {})
    }, function (res) {
      if ([301, 302, 303, 307, 308].indexOf(res.statusCode) > -1 && res.headers.location) {
        res.resume();
        return resolve(httpGet(new URL(res.headers.location, urlStr).toString(), headers, redirects + 1));
      }
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc === 'gzip') buf = zlib.gunzipSync(buf);
          else if (enc === 'deflate') buf = zlib.inflateSync(buf);
          else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
        } catch (e) { /* 忽略解压异常 */ }
        if (res.statusCode !== 200) return reject(new Error('上游 HTTP ' + res.statusCode));
        resolve(buf.toString('utf8'));
      });
    });
    req.on('error', reject);
    req.on('timeout', function () { req.destroy(new Error('上游请求超时')); });
    req.end();
  });
}

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function toIntArray(v) {
  if (!v) return [];
  if (typeof v === 'string') v = v.split(/[,\s|]+/).filter(function (x) { return x !== ''; });
  return v.map(function (x) { return parseInt(x, 10); }).filter(function (x) { return !isNaN(x); });
}

function normSsq(json) {
  return ((json && json.result) || []).map(function (it) {
    var prizes = {};
    (it.prizegrades || []).forEach(function (g) {
      var lv = parseInt(g.type, 10);
      var amt = parseInt(String(g.typemoney || '').replace(/[^0-9]/g, ''), 10);
      if (lv >= 1 && lv <= 7 && amt > 0) prizes[lv] = { amount: amt };
    });
    return {
      game: 'ssq',
      issue: String(it.code),
      date: String(it.date || '').split('(')[0],
      main: toIntArray(it.red),
      sub: toIntArray(it.blue),
      prizes: prizes,
      pool: parseInt(it.poolmoney, 10) || 0
    };
  });
}

function normDlt(json) {
  return (((json && json.value && json.value.list) || [])).map(function (it) {
    var nums = toIntArray(it.lotteryDrawResult);
    var prizes = {};
    (it.prizeLevelList || []).forEach(function (p) {
      var name = String(p.prizeLevel || '');
      var lv = 0;
      if (name.indexOf('一等奖') === 0) lv = 1;
      else if (name.indexOf('二等奖') === 0) lv = 2;
      else if (name.indexOf('三等奖') === 0) lv = 3;
      else if (name.indexOf('四等奖') === 0) lv = 4;
      else if (name.indexOf('五等奖') === 0) lv = 5;
      else if (name.indexOf('六等奖') === 0) lv = 6;
      else if (name.indexOf('七等奖') === 0) lv = 7;
      if (!lv) return;
      var amt = parseInt(p.stakeAmountFormat, 10);
      if (!prizes[lv]) prizes[lv] = { amount: 0 };
      if (name.indexOf('追加') > -1) { if (amt > 0) prizes[lv].additional = amt; }
      else if (amt > 0) prizes[lv].amount = amt;
    });
    return {
      game: 'dlt',
      issue: String(it.lotteryDrawNum),
      date: it.lotteryDrawTime,
      main: nums.slice(0, 5),
      sub: nums.slice(5),
      prizes: prizes,
      pool: parseInt(String(it.poolBalanceAfterdraw || '').replace(/,/g, ''), 10) || 0
    };
  }).filter(function (d) { return d.main.length === 5 && d.sub.length === 2; });
}

async function fetchRaw(game) {
  var isSsq = game !== 'dlt';
  var up = UPSTREAM[isSsq ? 'ssq' : 'dlt'];
  var errors = [];
  var force = String(process.env.FORCE_SOURCE || '');
  if (force !== '500') {
    try {
      var body = await httpGet(up.url, { Referer: up.referer });
      var json = JSON.parse(body);
      var list = isSsq ? normSsq(json) : normDlt(json);
      if (list.length) {
        list.source = 'official';
        return list;
      }
      errors.push('官方接口解析为空');
    } catch (e) {
      errors.push('官方:' + e.message);
      if (force === 'official') throw new Error(errors.join(' / '));
    }
  }
  try {
    var backup = await fetch500(isSsq ? 'ssq' : 'dlt');
    console.log('· 改用备用源 500.com' + (errors.length ? '（' + errors.join(' / ') + '）' : ''));
    return backup;
  } catch (e2) {
    errors.push('备用:' + e2.message);
  }
  throw new Error(errors.join(' / '));
}

module.exports = {
  fetchRaw: fetchRaw,
  normSsq: normSsq,
  normDlt: normDlt,
  toIntArray: toIntArray,
  UPSTREAM: UPSTREAM
};
