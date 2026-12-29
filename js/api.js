/* ============================================================================
 * 开奖数据获取（浏览器版）
 *   通道 1：同源代理 api/draws        （本地 server.js / 自建服务时可用）
 *   通道 2：公共 CORS 中转 → 官方接口  （静态托管时的实时刷新，能用就用）
 *   通道 3：直连官方接口               （个别环境允许）
 *   通道 4：仓库里的快照 data/draws-*.json（GitHub Action 每天更新，兜底永远有数据）
 *   都失败则回退本地缓存
 * ========================================================================== */
(function (global) {
  'use strict';

  var L = global.Lottery;

  var URLS = {
    ssq: 'https://www.cwl.gov.cn/cwl_admin/front/cwlkj/search/kjxx/findDrawNotice' +
      '?name=ssq&issueCount=&issueStart=&issueEnd=&dayStart=&dayEnd=&pageNo=1&pageSize=30&week=&systemType=PC',
    dlt: 'https://webapi.sporttery.cn/gateway/lottery/getHistoryPageListV1.qry' +
      '?gameNo=85&provinceId=0&pageSize=30&isVerify=1&pageNo=1'
  };

  var PROXIES = [
    function (u) { return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u); },
    function (u) { return 'https://corsproxy.io/?url=' + encodeURIComponent(u); }
  ];

  var CACHE_AGE = 30 * 60 * 1000;
  var cacheKey = function (g) { return 'lt_draws_' + g; };

  function timeoutSignal(ms) {
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(ms);
    return undefined;
  }

  /* ------------------------- 解析官方结构 ------------------------- */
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
        main: L.toIntArray(it.red),
        sub: L.toIntArray(it.blue),
        prizes: prizes,
        pool: parseInt(it.poolmoney, 10) || 0
      };
    });
  }

  function normDlt(json) {
    return (((json && json.value && json.value.list) || [])).map(function (it) {
      var nums = L.toIntArray(it.lotteryDrawResult);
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

  /* ------------------------- 缓存 ------------------------- */
  function readCache(game) {
    try {
      var raw = localStorage.getItem(cacheKey(game));
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (v && v.list && v.list.length) return v;
    } catch (e) {}
    return null;
  }

  function writeCache(game, list) {
    var v = { list: list, at: Date.now() };
    try { localStorage.setItem(cacheKey(game), JSON.stringify(v)); } catch (e) {}
    return v;
  }

  /* ------------------------- 四条通道 ------------------------- */
  function viaProxy(game) {
    return fetch('api/draws?game=' + game, { cache: 'no-store', signal: timeoutSignal(9000) })
      .then(function (r) {
        if (!r.ok) throw new Error('同源代理返回 ' + r.status);
        return r.json();
      })
      .then(function (j) {
        if (!j.ok) throw new Error(j.message || '同源代理取数失败');
        return j.list;
      });
  }

  function viaCorsProxy(game) {
    var lastErr = null;
    function step(i) {
      if (i >= PROXIES.length) return Promise.reject(lastErr || new Error('中转全部失败'));
      return fetch(PROXIES[i](URLS[game]), { cache: 'no-store', signal: timeoutSignal(9000) })
        .then(function (r) {
          if (!r.ok) throw new Error('中转返回 ' + r.status);
          return r.json();
        })
        .then(function (j) {
          var list = game === 'ssq' ? normSsq(j) : normDlt(j);
          if (!list || !list.length) throw new Error('中转解析为空');
          return list;
        })
        .catch(function (e) { lastErr = e; return step(i + 1); });
    }
    return step(0);
  }

  function viaDirect(game) {
    return fetch(URLS[game], {
      headers: { 'Accept': '*/*' },
      cache: 'no-store',
      signal: timeoutSignal(8000)
    }).then(function (r) {
      if (!r.ok) throw new Error('官方接口返回 ' + r.status);
      return r.json();
    }).then(function (j) {
      var list = game === 'ssq' ? normSsq(j) : normDlt(j);
      if (!list.length) throw new Error('官方接口解析为空');
      return list;
    });
  }

  /* 仓库里的快照（由 GitHub Action 每天写好并提交） */
  function viaStatic(game) {
    return fetch('data/draws-' + game + '.json', { cache: 'no-store', signal: timeoutSignal(9000) })
      .then(function (r) {
        if (!r.ok) throw new Error('快照不存在');
        return r.json();
      })
      .then(function (j) {
        if (!j || !j.list || !j.list.length) throw new Error('快照为空');
        return j.list;
      });
  }

  /**
   * 拉取开奖列表
   * @returns Promise<{list, from:'cache'|'network'|'static'|'stale', at, error?}>
   */
  function fetchDraws(game, opts) {
    opts = opts || {};
    var cached = readCache(game);
    if (!opts.force && cached && (Date.now() - cached.at < CACHE_AGE)) {
      return Promise.resolve({ list: cached.list, from: 'cache', at: cached.at });
    }

    // 依次尝试：同源代理 → 公共中转 → 直连官方 → 仓库快照
    var chain = [
      { fn: viaProxy, from: 'network' },
      { fn: viaCorsProxy, from: 'network' },
      { fn: viaDirect, from: 'network' },
      { fn: viaStatic, from: 'static' }
    ];
    var lastErr = null;

    function step(i) {
      if (i >= chain.length) {
        if (cached) return Promise.resolve({ list: cached.list, from: 'stale', at: cached.at, error: String(lastErr) });
        return Promise.reject(lastErr || new Error('取数失败'));
      }
      return chain[i].fn(game).then(function (list) {
        // 快照可能比本地缓存旧，取更新的那份
        if (cached && cached.list.length && chain[i].from === 'static') {
          var c0 = cached.list[0], n0 = list[0];
          if (L.issueIndex(game, c0.issue) > L.issueIndex(game, n0.issue)) {
            return { list: cached.list, from: 'cache', at: cached.at };
          }
        }
        writeCache(game, list);
        return { list: list, from: chain[i].from, at: Date.now() };
      }).catch(function (e) {
        lastErr = e;
        return step(i + 1);
      });
    }

    return step(0);
  }

  function fetchAll(opts) {
    return Promise.all([
      fetchDraws('ssq', opts).catch(function (e) { return { list: [], error: String(e && e.message || e) }; }),
      fetchDraws('dlt', opts).catch(function (e) { return { list: [], error: String(e && e.message || e) }; })
    ]).then(function (arr) {
      return { ssq: arr[0], dlt: arr[1] };
    });
  }

  global.LotteryApi = {
    fetchDraws: fetchDraws,
    fetchAll: fetchAll,
    readCache: readCache,
    writeCache: writeCache,
    normSsq: normSsq,
    normDlt: normDlt
  };
})(window);
