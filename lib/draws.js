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
  var body = await httpGet(up.url, { Referer: up.referer });
  var json = JSON.parse(body);
  var list = isSsq ? normSsq(json) : normDlt(json);
  if (!list.length) throw new Error('官方接口解析为空，可能接口有调整');
  return list;
}

module.exports = {
  fetchRaw: fetchRaw,
  normSsq: normSsq,
  normDlt: normDlt,
  toIntArray: toIntArray,
  UPSTREAM: UPSTREAM
};
