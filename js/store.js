/* ============================================================================
 * 本地数据层（localStorage）
 * 追号、设置、订阅开关全部存在浏览器本地，不上传任何服务器
 * ========================================================================== */
(function (global) {
  'use strict';

  var L = global.Lottery;

  var K_TICKETS = 'lt_tickets';
  var K_SETTINGS = 'lt_settings';
  var K_SEEN = 'lt_seen';
  var REMIND_THRESHOLD = 3;   // 剩余期数 ≤ 3 触发预警

  function uid() {
    return 'tk' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  }

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
    return val;
  }

  /* ------------------------------ 追号 ------------------------------ */
  function getTickets() {
    var v = readJSON(K_TICKETS, []);
    return Array.isArray(v) ? v : [];
  }

  function saveTicket(t) {
    var list = getTickets();
    if (!t.id) {
      t.id = uid();
      t.createdAt = Date.now();
      list.unshift(t);
    } else {
      var hit = false;
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === t.id) {
          list[i] = Object.assign({}, list[i], t);
          hit = true;
          break;
        }
      }
      if (!hit) list.unshift(t);
    }
    writeJSON(K_TICKETS, list);
    return t;
  }

  function deleteTicket(id) {
    var list = getTickets().filter(function (x) { return x.id !== id; });
    writeJSON(K_TICKETS, list);
    return list;
  }

  function getTicket(id) {
    var list = getTickets();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /* ------------------------------ 设置 ------------------------------ */
  var DEFAULTS = { autoCheck: true, remindEnabled: true };

  function getSettings() {
    return Object.assign({}, DEFAULTS, readJSON(K_SETTINGS, {}));
  }

  function saveSettings(patch) {
    var s = Object.assign({}, getSettings(), patch);
    writeJSON(K_SETTINGS, s);
    return s;
  }

  /* ------------------------------ 视图模型 ------------------------------ */
  function decorate(ticket, draws) {
    var game = L.GAMES[ticket.game] || L.GAMES.ssq;
    var s = L.summarize(ticket, draws || []);
    var periods = ticket.periods > 0 ? ticket.periods : 1;
    var done = Math.max(0, periods - s.remaining);
    var pct = Math.min(100, Math.round(done / periods * 100));

    var state = 'ok';
    if (s.expired) state = 'dead';
    else if (s.remaining <= REMIND_THRESHOLD) state = 'warn';

    var latest = s.latest;
    var latestText = '等待本期开奖';
    var latestClass = 'dim';
    if (latest) {
      if (latest.isWin) {
        if (latest.winBets > 1) {
          latestText = '第 ' + latest.issue + ' 期 中 ' + latest.winBets + ' 注 共 ' +
            latest.amount + ' 元';
        } else {
          latestText = '第 ' + latest.issue + ' 期 中' + latest.levelName + ' ' + latest.amount + ' 元';
        }
        latestClass = 'win';
      } else {
        latestText = '第 ' + latest.issue + ' 期 未中奖';
        latestClass = 'dim';
      }
    }

    var bets = L.betCount(ticket);
    var game2 = L.GAMES[ticket.game] || L.GAMES.ssq;
    var unit = game2.price + (ticket.game === 'dlt' && ticket.additional ? game2.addPrice : 0);
    var costUnit = (bets || 1) * unit * (ticket.multiple > 0 ? ticket.multiple : 1);

    return {
      ticket: ticket,
      id: ticket.id,
      name: ticket.name || '我的追号',
      game: ticket.game,
      gameName: game.name,
      shortName: game.name === '超级大乐透' ? '大乐透' : game.name,
      additional: !!ticket.additional && ticket.game === 'dlt',
      multiple: ticket.multiple > 1 ? ticket.multiple : 1,
      main: L.toIntArray(ticket.main),
      sub: L.toIntArray(ticket.sub),
      mainText: L.formatNums(ticket.main),
      subText: L.formatNums(ticket.sub),
      bets: bets || 1,
      isMulti: (bets || 1) > 1,
      costUnit: costUnit,
      latest: latest,
      latestText: latestText,
      latestClass: latestClass,
      checkedCount: s.checkedCount,
      winCount: s.winCount,
      bestLevelName: s.bestLevel > 0 ? s.bestLevelName : '',
      cost: s.cost,
      win: s.win,
      profit: s.profit,
      remaining: s.remaining,
      periods: periods,
      done: done,
      pct: pct,
      endDate: s.endDate,
      startDate: s.startDate,
      expired: s.expired,
      statusState: state,
      records: s.records
    };
  }

  global.LotteryStore = {
    uid: uid,
    getTickets: getTickets,
    getTicket: getTicket,
    saveTicket: saveTicket,
    deleteTicket: deleteTicket,
    getSettings: getSettings,
    saveSettings: saveSettings,
    decorate: decorate,
    REMIND_THRESHOLD: REMIND_THRESHOLD
  };
})(window);
