/* ============================================================================
 * 追号对奖 · 核心规则内核
 * 纯函数、无副作用，同一份文件被 小程序端 / 云函数 / Node 单元测试 共用
 * 规则版本：双色球（现行）；超级大乐透（2026 年新规则，7 奖级）
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Lottery = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------------------- 玩法定义 ---------------------------- */
  var GAMES = {
    ssq: {
      key: 'ssq',
      name: '双色球',
      mainName: '红球',
      subName: '蓝球',
      mainCount: 6,
      mainMax: 33,
      subCount: 1,
      subMax: 16,
      price: 2,              // 单注基本投注金额
      addPrice: 0,           // 追加投注金额（双色球无）
      maxLevel: 6,
      drawTime: '21:15',
      stopTime: '20:00',
      weekdays: [0, 2, 4],   // 周日、周二、周四
      weekdayText: '每周二、四、日',
      issueDigits: 4         // 期号年份位数：2026149
    },
    dlt: {
      key: 'dlt',
      name: '超级大乐透',
      mainName: '前区',
      subName: '后区',
      mainCount: 5,
      mainMax: 35,
      subCount: 2,
      subMax: 12,
      price: 2,
      addPrice: 1,
      maxLevel: 7,
      drawTime: '21:25',
      stopTime: '21:00',
      weekdays: [1, 3, 6],   // 周一、周三、周六
      weekdayText: '每周一、三、六',
      issueDigits: 2         // 期号年份位数：26149
    }
  };

  var LEVEL_NAMES = ['未中奖', '一等奖', '二等奖', '三等奖', '四等奖', '五等奖', '六等奖', '七等奖'];

  /* 固定奖默认金额（接口没返回奖金时的兜底值）
   * 双色球三~六等奖为固定奖；大乐透三~七等奖为固定奖
   * 大乐透固定奖在奖池 ≥8 亿时会上浮，所以运行时优先使用官方公布单注奖金 */
  var DEFAULT_PRIZE = {
    ssq: { 3: 3000, 4: 200, 5: 10, 6: 5 },
    dlt: { 3: 5000, 4: 300, 5: 150, 6: 15, 7: 5 }
  };

  /* ---------------------------- 基础工具 ---------------------------- */
  function pad2(n) {
    n = Number(n);
    return n < 10 ? '0' + n : '' + n;
  }

  function toIntArray(list) {
    if (!list) return [];
    if (typeof list === 'string') {
      list = list.split(/[,\s|]+/).filter(function (x) { return x !== ''; });
    }
    return list.map(function (x) { return parseInt(x, 10); })
      .filter(function (x) { return !isNaN(x); });
  }

  function countHit(ticketNums, drawNums) {
    var set = {};
    for (var i = 0; i < drawNums.length; i++) set[drawNums[i]] = 1;
    var n = 0;
    for (var j = 0; j < ticketNums.length; j++) {
      if (set[ticketNums[j]]) n++;
    }
    return n;
  }

  function uniqueSorted(list) {
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i++) {
      var v = parseInt(list[i], 10);
      if (!isNaN(v) && !seen[v]) { seen[v] = 1; out.push(v); }
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  /* ---------------------------- 注数（单式 / 复式） ---------------------------- */
  /* 单张票注数上限：单张彩票投注金额一般不超过 2 万元，即 1 万注 */
  var MAX_BETS = 10000;

  /* 组合数 C(n,k)，k 固定为 5 或 6，数值规模很小 */
  function combos(n, k) {
    if (k < 0 || n < k) return 0;
    if (k === 0) return 1;
    var r = 1;
    for (var i = 1; i <= k; i++) {
      r = r * (n - k + i) / i;
    }
    return Math.round(r);
  }

  /* 一注票拆成几个单注：单式=1，复式=选号组合数之积 */
  function betCount(ticket) {
    var gameKey = ticket.game || 'ssq';
    var g = GAMES[gameKey] || GAMES.ssq;
    var m = uniqueSorted(toIntArray(ticket.main)).length;
    var s = uniqueSorted(toIntArray(ticket.sub)).length;
    if (m < g.mainCount || s < g.subCount) return 0;
    return combos(m, g.mainCount) * combos(s, g.subCount);
  }

  /* 复式拆注后的命中分布：{ 命中个数: 该命中数的单注数 } */
  function hitDistribution(picked, drawNums, k) {
    var set = {};
    for (var i = 0; i < drawNums.length; i++) set[drawNums[i]] = 1;
    var flags = [];
    for (var j = 0; j < picked.length; j++) flags.push(set[picked[j]] ? 1 : 0);

    var dist = {};
    var n = flags.length;
    if (k <= 0 || k > n) return dist;

    var idx = [];
    for (var a = 0; a < k; a++) idx.push(a);

    while (true) {
      var h = 0;
      for (var b = 0; b < k; b++) h += flags[idx[b]];
      dist[h] = (dist[h] || 0) + 1;

      var p = k - 1;
      while (p >= 0 && idx[p] === n - k + p) p--;
      if (p < 0) break;
      idx[p]++;
      for (var q = p + 1; q < k; q++) idx[q] = idx[q - 1] + 1;
    }
    return dist;
  }

  /* ---------------------------- 奖级判定 ---------------------------- */
  /* 返回 0=未中奖，1..7=奖级 */
  function judgeLevel(gameKey, hitMain, hitSub) {
    if (gameKey === 'ssq') {
      // 一 6+1 / 二 6+0 / 三 5+1 / 四 5+0·4+1 / 五 4+0·3+1 / 六 ≤2+1
      if (hitMain === 6 && hitSub === 1) return 1;
      if (hitMain === 6 && hitSub === 0) return 2;
      if (hitMain === 5 && hitSub === 1) return 3;
      if ((hitMain === 5 && hitSub === 0) || (hitMain === 4 && hitSub === 1)) return 4;
      if ((hitMain === 4 && hitSub === 0) || (hitMain === 3 && hitSub === 1)) return 5;
      if (hitSub === 1 && hitMain <= 2) return 6;
      return 0;
    }
    if (gameKey === 'dlt') {
      // 2026 新规则 7 奖级
      // 一 5+2 / 二 5+1 / 三 5+0·4+2 / 四 4+1 / 五 4+0·3+2
      // 六 3+1·2+2 / 七 3+0·2+1·1+2·0+2
      if (hitMain === 5 && hitSub === 2) return 1;
      if (hitMain === 5 && hitSub === 1) return 2;
      if ((hitMain === 5 && hitSub === 0) || (hitMain === 4 && hitSub === 2)) return 3;
      if (hitMain === 4 && hitSub === 1) return 4;
      if ((hitMain === 4 && hitSub === 0) || (hitMain === 3 && hitSub === 2)) return 5;
      if ((hitMain === 3 && hitSub === 1) || (hitMain === 2 && hitSub === 2)) return 6;
      if ((hitMain === 3 && hitSub === 0) || (hitMain === 2 && hitSub === 1) ||
          (hitMain === 1 && hitSub === 2) || (hitMain === 0 && hitSub === 2)) return 7;
      return 0;
    }
    return 0;
  }

  /* ---------------------------- 奖金计算 ---------------------------- */
  /* 优先取官方当期公布的单注奖金，缺失时用固定奖兜底 */
  function baseAmountOf(gameKey, draw, level) {
    var p = draw && draw.prizes && draw.prizes[level];
    if (p && typeof p.amount === 'number' && p.amount > 0) return p.amount;
    var def = DEFAULT_PRIZE[gameKey] || {};
    return def[level] || 0;
  }

  /* 追加奖金：仅大乐透一、二等奖，为基本奖金的 80% */
  function addAmountOf(gameKey, draw, level) {
    if (gameKey !== 'dlt') return 0;
    if (level !== 1 && level !== 2) return 0;
    var p = draw && draw.prizes && draw.prizes[level];
    if (p && typeof p.additional === 'number' && p.additional > 0) return p.additional;
    var base = baseAmountOf(gameKey, draw, level);
    return base > 0 ? Math.round(base * 0.8) : 0;
  }

  /* ---------------------------- 对奖（支持单式 / 复式） ---------------------------- */
  /**
   * 复式票会被拆成多注，每注单独判奖级，奖金逐注相加
   * @param {Object} ticket { game, main:[], sub:[], additional:false, multiple:1 }
   *                         main/sub 可以是 6+1 也可以是 8+2 等复式选号
   * @param {Object} draw   { game, issue, date, main:[], sub:[], prizes:{} }
   * @return {Object} 对奖结果
   */
  function checkTicket(ticket, draw) {
    var gameKey = ticket.game || (draw && draw.game) || 'ssq';
    var g = GAMES[gameKey] || GAMES.ssq;
    var tMain = uniqueSorted(toIntArray(ticket.main));
    var tSub = uniqueSorted(toIntArray(ticket.sub));
    var dMain = toIntArray(draw && draw.main);
    var dSub = toIntArray(draw && draw.sub);
    var multiple = ticket.multiple > 0 ? ticket.multiple : 1;
    var additional = !!ticket.additional && gameKey === 'dlt';

    var res = {
      game: gameKey,
      issue: draw ? draw.issue : '',
      date: draw ? draw.date : '',
      bets: 0,
      winBets: 0,
      levelCounts: {},
      levelText: '',
      hitMain: 0,
      hitSub: 0,
      level: 0,
      levelName: LEVEL_NAMES[0],
      isWin: false,
      isBigPrize: false,
      baseAmount: 0,
      addAmount: 0,
      multiple: multiple,
      amount: 0,
      error: ''
    };

    if (tMain.length < g.mainCount || tSub.length < g.subCount) {
      res.error = '号码数量不足';
      return res;
    }

    /* 复式：先算主号、副号各自的命中分布，再交叉相乘 */
    var mainDist = hitDistribution(tMain, dMain, g.mainCount);
    var subDist = hitDistribution(tSub, dSub, g.subCount);

    var levelCounts = {};
    var bets = 0, winBets = 0, total = 0;
    var bestLevel = 0, bestMain = 0, bestSub = 0;
    var hm, hs, lv, ways, b, ad;

    for (hm in mainDist) {
      if (!Object.prototype.hasOwnProperty.call(mainDist, hm)) continue;
      for (hs in subDist) {
        if (!Object.prototype.hasOwnProperty.call(subDist, hs)) continue;
        ways = mainDist[hm] * subDist[hs];
        bets += ways;
        lv = judgeLevel(gameKey, Number(hm), Number(hs));
        if (lv > 0) {
          b = baseAmountOf(gameKey, draw, lv);
          ad = additional ? addAmountOf(gameKey, draw, lv) : 0;
          total += (b + ad) * ways;
          levelCounts[lv] = (levelCounts[lv] || 0) + ways;
          winBets += ways;
          if (bestLevel === 0 || lv < bestLevel) {
            bestLevel = lv;
            bestMain = Number(hm);
            bestSub = Number(hs);
          }
        }
      }
    }

    var parts = [];
    for (var k = 1; k <= g.maxLevel; k++) {
      if (levelCounts[k]) parts.push(LEVEL_NAMES[k] + ' ' + levelCounts[k] + ' 注');
    }

    res.bets = bets;
    res.winBets = winBets;
    res.levelCounts = levelCounts;
    res.levelText = parts.join('、');
    res.hitMain = bestMain;
    res.hitSub = bestSub;
    res.level = bestLevel;
    res.levelName = LEVEL_NAMES[bestLevel];
    res.isWin = bestLevel > 0;
    res.isBigPrize = bestLevel === 1 || bestLevel === 2;
    res.baseAmount = bestLevel > 0 ? baseAmountOf(gameKey, draw, bestLevel) : 0;
    res.addAmount = (bestLevel > 0 && additional) ? addAmountOf(gameKey, draw, bestLevel) : 0;
    res.amount = total * multiple;
    return res;
  }

  /* 单期投入（元）：单注价 × 注数 × 倍数；复式注数按拆注算 */
  function betCost(ticket) {
    var g = GAMES[ticket.game] || GAMES.ssq;
    var n = betCount(ticket) || 1;
    var unit = g.price;
    if (ticket.game === 'dlt' && ticket.additional) unit += g.addPrice;
    return unit * n * (ticket.multiple > 0 ? ticket.multiple : 1);
  }

  /* ---------------------------- 期号工具 ---------------------------- */
  /* 期号 → { year, serial, index }，index 用于跨年比较 */
  function parseIssue(gameKey, issue) {
    var g = GAMES[gameKey] || GAMES.ssq;
    var s = String(issue || '').replace(/[^0-9]/g, '');
    if (!s) return null;
    var yearDigits = g.issueDigits;
    if (s.length <= yearDigits) return null;
    var year = parseInt(s.slice(0, yearDigits), 10);
    if (yearDigits === 2) year += 2000;
    var serial = parseInt(s.slice(yearDigits), 10);
    if (isNaN(year) || isNaN(serial)) return null;
    return { year: year, serial: serial, index: year * 1000 + serial };
  }

  function issueIndex(gameKey, issue) {
    var p = parseIssue(gameKey, issue);
    return p ? p.index : -1;
  }

  /* 期号 + n（同一年内递增；超出当年序号上限返回 null，不猜跨年）
   * 注意：跨年时各玩法期号会重置，所以「剩余期数」一律用开奖日历按日期算，
   * 不依赖期号加减，见 remainingPeriods() */
  function addIssue(gameKey, issue, n) {
    var g = GAMES[gameKey] || GAMES.ssq;
    var p = parseIssue(gameKey, issue);
    if (!p) return null;
    var serial = p.serial + n;
    if (serial < 1 || serial > 999) return null;
    var yStr = g.issueDigits === 4 ? String(p.year) : pad2(p.year % 100);
    var sStr = ('000' + serial).slice(-3);
    return yStr + sStr;
  }

  /* ------------------------ 开奖日历推算 ------------------------ */
  function parseYmd(str) {
    var m = String(str || '').match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (!m) return null;
    return { y: +m[1], m: +m[2], d: +m[3] };
  }

  /* 从 startDate 起（含当天，若当天是开奖日）连续取 count 个开奖日
   * 春节休市期间会略多算，属于可接受的近似 */
  function drawDatesFrom(gameKey, startDate, count) {
    var g = GAMES[gameKey] || GAMES.ssq;
    var p = parseYmd(startDate);
    if (!p || !(count > 0)) return [];
    var out = [];
    var cur = new Date(p.y, p.m - 1, p.d);
    // 每周开奖天数越多，需要的自然日越少；这里按每周期数反推需要的自然日上限，
    // 保证「买 200 期甚至 9999 期」也能一路算到最后一个开奖日（原来固定 400 天会截断）
    var perWeek = (g.weekdays && g.weekdays.length) || 3;
    var maxDays = Math.ceil(count / perWeek) * 7 + 14;
    var guard = 0;
    while (out.length < count && guard < maxDays) {
      if (g.weekdays.indexOf(cur.getDay()) > -1) out.push(fmtDate(cur));
      cur = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 1);
      guard++;
    }
    return out;
  }

  /**
   * 计算多期投注的到期日与剩余期数（跨年安全）
   * @param startDate 起始期开奖日期 'YYYY-MM-DD'
   * @param periods   购买的期数
   * @param latestDate 最新已开奖日期 'YYYY-MM-DD'
   */
  function remainingPeriods(gameKey, startDate, periods, latestDate) {
    var dates = drawDatesFrom(gameKey, startDate, periods);
    if (!dates.length) return { endDate: '', remaining: 0, expired: false, total: periods };
    var endDate = dates[dates.length - 1];
    var remaining = 0;
    for (var i = 0; i < dates.length; i++) {
      if (dates[i] > latestDate) remaining++;
    }
    return {
      endDate: endDate,
      remaining: remaining,
      expired: remaining === 0,
      total: periods
    };
  }

  /* ---------------------------- 开奖日历 ---------------------------- */
  /* 距离下一次开奖：{ date: 'YYYY-MM-DD', weekday: 3, countdown: '2天3小时', isToday } */
  function nextDrawInfo(gameKey, now) {
    var g = GAMES[gameKey] || GAMES.ssq;
    now = now || new Date();
    var stopHour = parseInt(g.stopTime.split(':')[0], 10);
    var stopMin = parseInt(g.stopTime.split(':')[1], 10);
    var drawHour = parseInt(g.drawTime.split(':')[0], 10);
    var drawMin = parseInt(g.drawTime.split(':')[1], 10);

    for (var offset = 0; offset < 8; offset++) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
      var wd = d.getDay();
      if (g.weekdays.indexOf(wd) === -1) continue;
      if (offset === 0) {
        // 今天开奖：停售前算今天，停售后算下一期
        var mins = now.getHours() * 60 + now.getMinutes();
        if (mins >= stopHour * 60 + stopMin) continue;
      }
      var target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), drawHour, drawMin, 0);
      var diffMs = target.getTime() - now.getTime();
      if (diffMs < 0) diffMs = 0;
      var totalMin = Math.floor(diffMs / 60000);
      var days = Math.floor(totalMin / 1440);
      var hours = Math.floor((totalMin % 1440) / 60);
      var minsLeft = totalMin % 60;
      var cd = '';
      if (days > 0) cd += days + '天';
      if (hours > 0 || days > 0) cd += hours + '小时';
      cd += minsLeft + '分钟';
      return {
        date: fmtDate(d),
        weekday: wd,
        weekdayText: '周' + '日一二三四五六'.charAt(wd),
        drawTime: g.drawTime,
        stopTime: g.stopTime,
        isToday: offset === 0,
        countdown: cd,
        ts: target.getTime()
      };
    }
    return null;
  }

  function fmtDate(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /* ---------------------------- 追号整体核算 ---------------------------- */
  /**
   * 汇总一注追号在给定开奖列表中的表现
   * 期数区间一律按「日期」判定，跨年不会算错
   * @param ticket 追号 { game, main, sub, additional, multiple, startIssue, periods }
   * @param draws  该玩法的开奖列表（可乱序）
   */
  function summarize(ticket, draws) {
    var gameKey = ticket.game;
    var list = (draws || []).slice().sort(function (a, b) {
      return issueIndex(gameKey, b.issue) - issueIndex(gameKey, a.issue);
    });
    if (!list.length) {
      return {
        records: [], checkedCount: 0, cost: 0, win: 0, profit: 0, winCount: 0,
        winRate: 0, bestLevel: 0, bestLevelName: '未中奖', remaining: 0,
        total: (ticket.periods > 0 ? ticket.periods : 1),
        endDate: '', expired: false, latest: null, startDate: ''
      };
    }

    // 起始期开奖日期：优先从历史开奖里查，查不到就用期号低位估算
    var startDate = '';
    for (var a = 0; a < list.length; a++) {
      if (String(list[a].issue) === String(ticket.startIssue)) { startDate = list[a].date; break; }
    }
    var periods = ticket.periods > 0 ? ticket.periods : 1;
    var latestDate = list[0].date;
    var plan = null;

    if (startDate) {
      plan = remainingPeriods(gameKey, startDate, periods, latestDate);
    } else {
      // 兜底：按同年期号索引区间统计（历史里查不到起始期时）
      var sIdx = issueIndex(gameKey, ticket.startIssue);
      var cnt = periods;
      for (var b = 0; b < list.length; b++) {
        if (issueIndex(gameKey, list[b].issue) === sIdx) { startDate = list[b].date; break; }
      }
      plan = { endDate: '', remaining: cnt, expired: false, total: cnt };
    }

    var checked = [];
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (startDate && d.date < startDate) continue;
      if (plan && plan.endDate && d.date > plan.endDate) continue;
      checked.push(checkTicket(ticket, d));
    }

    var cost = 0, win = 0, winCount = 0, bestLevel = 0;
    for (var j = 0; j < checked.length; j++) {
      cost += betCost(ticket);
      if (checked[j].isWin) {
        win += checked[j].amount;
        winCount++;
        if (bestLevel === 0 || checked[j].level < bestLevel) bestLevel = checked[j].level;
      }
    }

    return {
      records: checked,          // 已开奖期的逐期结果，最新在前
      checkedCount: checked.length,
      cost: cost,
      win: win,
      profit: win - cost,
      winCount: winCount,
      winRate: checked.length ? winCount / checked.length : 0,
      bestLevel: bestLevel,
      bestLevelName: LEVEL_NAMES[bestLevel],
      remaining: plan ? plan.remaining : 0,
      total: periods,
      endDate: plan ? plan.endDate : '',
      expired: plan ? plan.expired : false,
      startDate: startDate,
      latest: checked.length ? checked[0] : null
    };
  }

  /* 随机一注（选号器用） */
  function randomPick(gameKey) {
    var g = GAMES[gameKey] || GAMES.ssq;
    function pick(count, max) {
      var pool = [];
      for (var i = 1; i <= max; i++) pool.push(i);
      var out = [];
      for (var j = 0; j < count; j++) {
        var k = Math.floor(Math.random() * pool.length);
        out.push(pool[k]);
        pool.splice(k, 1);
      }
      return out.sort(function (a, b) { return a - b; });
    }
    return { main: pick(g.mainCount, g.mainMax), sub: pick(g.subCount, g.subMax) };
  }

  /* 号码格式化展示 */
  function formatNums(list, width) {
    width = width || 2;
    return toIntArray(list).map(function (n) {
      var s = String(n);
      while (s.length < width) s = '0' + s;
      return s;
    }).join(' ');
  }

  return {
    GAMES: GAMES,
    LEVEL_NAMES: LEVEL_NAMES,
    DEFAULT_PRIZE: DEFAULT_PRIZE,
    pad2: pad2,
    toIntArray: toIntArray,
    uniqueSorted: uniqueSorted,
    countHit: countHit,
    combos: combos,
    betCount: betCount,
    hitDistribution: hitDistribution,
    MAX_BETS: MAX_BETS,
    judgeLevel: judgeLevel,
    checkTicket: checkTicket,
    betCost: betCost,
    parseIssue: parseIssue,
    issueIndex: issueIndex,
    addIssue: addIssue,
    drawDatesFrom: drawDatesFrom,
    remainingPeriods: remainingPeriods,
    nextDrawInfo: nextDrawInfo,
    fmtDate: fmtDate,
    summarize: summarize,
    randomPick: randomPick,
    formatNums: formatNums
  };
});
