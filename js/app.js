/* ============================================================================
 * 追号对奖 · 前端主逻辑（零依赖，原生 JS）
 * 视图：首页看板 / 添加 / 详情 / 查奖 / 设置
 * ========================================================================== */
(function () {
  'use strict';

  var L = window.Lottery;
  var Api = window.LotteryApi;
  var Store = window.LotteryStore;

  var K_NOTIFIED = 'lt_last_notified';

  var state = {
    game: 'ssq',
    draws: { ssq: [], dlt: [] },
    tickets: [],
    sheet: '',
    loading: false
  };

  var addState = null;
  var drawsState = { keyword: '', expanded: '' };
  var deferredPrompt = null;      // 安卓/桌面 Chrome 的「安装到桌面」事件
  var mailState = { busy: false, last: '' };

  var $ = function (sel) { return document.querySelector(sel); };

  /* ============================ 工具 ============================ */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  function ballsHTML(main, sub, size) {
    var cls = 'ball ' + (size || '');
    var m = (main || []).map(function (n) {
      return '<span class="' + cls + ' red">' + pad2(n) + '</span>';
    }).join('');
    var s = (sub || []).map(function (n) {
      return '<span class="' + cls + ' blue">' + pad2(n) + '</span>';
    }).join('');
    return '<div class="balls">' + m + '<span class="gap"></span>' + s + '</div>';
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 1900);
  }

  /* ---------------- 云端同步 ----------------
   * 两种运行方式：
   *   1) 本地/自建服务：有 api/subscribe 接口，直接 POST 保存
   *   2) 静态托管（GitHub Pages）：没有后端，生成一段配置让你粘到 GitHub 的 Secret 里
   */
  function serverSave(extra) {
    var s = Store.getSettings();
    var payload = Object.assign({
      action: 'save',
      email: s.email,
      tickets: Store.getTickets(),
      test: false
    }, extra || {});
    return fetch('api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(9000) : undefined
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json().then(function (j) {
        if (!j || j.ok === false) throw new Error((j && j.message) || '服务端拒绝');
        return j;
      });
    });
  }

  /* 追号改了以后静默同步（仅服务端模式；静态模式靠用户重新复制配置） */
  function cloudSave(extra) {
    var s = Store.getSettings();
    if (!s.email) return Promise.resolve(null);
    return serverSave(extra).catch(function () { return null; });
  }

  function repoURL() {
    if (!/\.github\.io$/i.test(location.hostname)) return '';
    var repo = (location.pathname.split('/')[1] || '').trim();
    if (!repo) return '';
    return 'https://github.com/' + location.hostname.replace(/\.github\.io$/i, '') + '/' + repo;
  }

  /* 生成给 GitHub Action 用的配置（内容只有邮箱和号码） */
  function cloudConfigText() {
    var s = Store.getSettings();
    var tickets = Store.getTickets().map(function (t) {
      return {
        id: t.id,
        game: t.game,
        name: t.name || '',
        main: L.toIntArray(t.main),
        sub: L.toIntArray(t.sub),
        additional: !!t.additional,
        multiple: t.multiple > 1 ? t.multiple : 1,
        startIssue: t.startIssue,
        periods: t.periods
      };
    });
    return JSON.stringify({ email: s.email || '', remind: true, tickets: tickets }, null, 2);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('复制失败'));
    });
  }

  function openConfigSheet() {
    var cfg = cloudConfigText();
    var repo = repoURL();
    state.sheet = 'config';
    var html = '';
    html += '<div class="cfg-steps">';
    html += '<div class="cfg-step"><b>1</b><div>打开你的 GitHub 仓库 → <b>Settings</b> → <b>Secrets and variables</b> → <b>Actions</b></div></div>';
    html += '<div class="cfg-step"><b>2</b><div>点 <b>New repository secret</b>，Name 填 <code>SUBS_JSON</code></div></div>';
    html += '<div class="cfg-step"><b>3</b><div>Secret 内容就粘下面这段，然后 <b>Add secret</b></div></div>';
    html += '</div>';
    html += '<div class="cfg-box"><pre id="cfgText">' + esc(cfg) + '</pre></div>';
    html += '<div class="cfg-tip">以后改了追号（加号、改期数、删号），要回来重新复制一次，覆盖那个 Secret。</div>';
    if (repo) {
      html += '<div class="cfg-link"><a href="' + repo + '/settings/secrets/actions" target="_blank" rel="noopener">打开仓库的 Secrets 设置 ›</a></div>';
    }
    $('#sheetBody').innerHTML = html;
    var foot = $('#sheetFoot');
    foot.hidden = false;
    foot.innerHTML = '<button class="btn-primary" data-action="copy-config">复制这段配置</button>';
    openSheet('同步到云端');
  }

  function notify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification(title, { body: body, tag: 'lottery-track' }); } catch (e) {}
  }

  /* ============================ 弹层 ============================ */
  function openSheet(title) {
    $('#sheetTitle').textContent = title;
    var s = $('#sheet');
    s.hidden = false;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('sheet-open');
    s.querySelector('.sheet-body').scrollTop = 0;
  }

  function closeSheet() {
    $('#sheet').hidden = true;
    document.body.style.overflow = '';
    document.body.classList.remove('sheet-open');
    state.sheet = '';
    addState = null;
  }

  /* ============================ 数据 ============================ */
  function load(force) {
    if (state.loading) return Promise.resolve();
    state.loading = true;
    $('#sourceText').textContent = '正在同步开奖…';
    var spin = document.querySelector('.lt-refresh');

    return Api.fetchAll({ force: !!force }).then(function (res) {
      state.draws.ssq = (res.ssq && res.ssq.list) || [];
      state.draws.dlt = (res.dlt && res.dlt.list) || [];
      state.tickets = Store.getTickets();

      var errs = [];
      if (res.ssq && res.ssq.error) errs.push('双色球：' + res.ssq.error);
      if (res.dlt && res.dlt.error) errs.push('大乐透：' + res.dlt.error);

      var srcText = '已同步官方开奖数据';
      var fromSsq = res.ssq && res.ssq.from;
      var fromDlt = res.dlt && res.dlt.from;
      if (fromSsq === 'cache' && fromDlt === 'cache') srcText = '本地缓存';
      if (fromSsq === 'stale' || fromDlt === 'stale') srcText = '网络受限，显示上次缓存';
      if (fromSsq === 'static' || fromDlt === 'static') srcText = '开奖快照（每期开完奖自动更新）';

      $('#sourceText').textContent = srcText;

      if (errs.length) {
        showBanner(errs.join('；') + '。可在「设置 → 测试数据源」查看详情。');
      } else {
        hideBanner();
      }

      state.loading = false;
      renderLatest();
      renderTickets();
      checkAndNotify();
      if (spin) spin.classList.remove('spin');
    }).catch(function (e) {
      state.loading = false;
      $('#sourceText').textContent = '同步失败';
      showBanner('开奖获取失败：' + (e && e.message ? e.message : e) +
        '。若是首次使用，请用 node server.js 启动本地服务。');
      renderLatest();
      renderTickets();
    });
  }

  function showBanner(text) {
    var b = $('#banner');
    b.textContent = text;
    b.hidden = false;
  }

  function hideBanner() { $('#banner').hidden = true; }

  /* 检测到新一期且有中奖 -> 弹浏览器通知（仅页面打开时有效） */
  function checkAndNotify() {
    try {
      var last = localStorage.getItem(K_NOTIFIED) || '';
      var best = null;
      state.tickets.forEach(function (t) {
        var list = state.draws[t.game] || [];
        if (!list.length) return;
        var d = list[0];
        if (d.issue === last) return;
        var r = L.checkTicket(t, d);
        if (r.isWin && (!best || r.amount > best.amount)) {
          best = { name: t.name, issue: d.issue, amount: r.amount, levelName: r.levelName };
        }
      });
      var newest = (state.draws.ssq[0] && state.draws.ssq[0].issue) || '';
      if (!newest || newest === last) return;
      if (best) {
        notify('中奖提醒 · ' + best.levelName + ' ' + best.amount + '元',
          best.name + ' 第' + best.issue + '期中奖了');
      }
      localStorage.setItem(K_NOTIFIED, newest);
    } catch (e) {}
  }

  /* ============================ 首页 ============================ */
  function renderLatest() {
    var g = state.game;
    var d = (state.draws[g] || [])[0];
    var next = L.nextDrawInfo(g);
    var html = '';

    html += '<div class="lt-tabs">';
    html += '<button class="lt-tab ' + (g === 'ssq' ? 'on' : '') + '" data-action="switch-tab" data-g="ssq">双色球</button>';
    html += '<button class="lt-tab ' + (g === 'dlt' ? 'on' : '') + '" data-action="switch-tab" data-g="dlt">超级大乐透</button>';
    html += '<button class="lt-refresh" data-action="refresh" title="刷新">↻</button>';
    html += '</div>';

    if (d) {
      html += '<div class="lt-meta"><span class="lt-issue">第 ' + esc(d.issue) + ' 期</span>' +
        '<span class="lt-date">' + esc(d.date) + ' 开奖</span></div>';
      html += ballsHTML(d.main, d.sub, '');
      html += '<div class="lt-pool">奖池 <span class="gold">' +
        (d.pool ? (d.pool / 100000000).toFixed(2) : '—') + '</span> 亿元</div>';
    } else {
      html += '<div class="empty" style="padding:26px 0">暂无开奖数据<br>点右上角 ↻ 重新同步</div>';
    }

    if (next) {
      html += '<div class="lt-next"><span>下一期 ' + esc(next.date) + ' ' + esc(next.weekdayText) +
        ' ' + esc(next.drawTime) + ' 开奖</span><b>还剩 ' + esc(next.countdown) + '</b></div>';
    }

    $('#latestCard').innerHTML = html;
  }

  function renderTickets() {
    var tickets = Store.getTickets();
    state.tickets = tickets;
    var wrap = $('#ticketList');

    if (!tickets.length) {
      wrap.innerHTML = '<div class="empty">还没有追号记录<br>把你一直守的那注号码记下来<br>以后每期开奖自动帮你对</div>';
      return;
    }

    var html = '';
    tickets.forEach(function (t) {
      var v = Store.decorate(t, state.draws[t.game] || []);
      html += '<div class="tcard" data-action="open-detail" data-id="' + esc(v.id) + '">';

      html += '<div class="tcard-top"><div class="tcard-name">';
      html += '<span class="nm">' + esc(v.name) + '</span>';
      html += '<span class="tag game">' + esc(v.shortName) + '</span>';
      if (v.additional) html += '<span class="tag add">追加</span>';
      if (v.isMulti) html += '<span class="tag multi">复式 ' + v.bets + ' 注</span>';
      if (v.multiple > 1) html += '<span class="tag add">' + v.multiple + '倍</span>';
      html += '</div>';
      if (v.expired) html += '<span class="tag dead">已到期</span>';
      html += '</div>';

      html += '<div class="tcard-balls">' + ballsHTML(v.main, v.sub, '') + '</div>';

      html += '<div class="tcard-status ' + v.latestClass + '">';
      if (v.latest && v.latest.isWin) html += '<span class="badge-win">中奖</span>';
      html += esc(v.latestText) + '</div>';

      html += '<div class="progress"><i class="' + (v.statusState === 'ok' ? '' : v.statusState) +
        '" style="width:' + v.pct + '%"></i></div>';

      html += '<div class="tcard-foot"><span>已开 ' + v.checkedCount + '/' + v.periods +
        ' 期 · 中奖 ' + v.win + ' 元' + (v.isMulti ? ' · 每期 ' + v.costUnit + ' 元' : '') + '</span>';
      if (v.expired) {
        html += '<span class="gold">该去投注站续上了</span>';
      } else {
        html += '<span>剩 ' + v.remaining + ' 期</span>';
      }
      html += '</div>';

      html += '</div>';
    });

    wrap.innerHTML = html;
  }

  /* ============================ 添加 / 编辑 ============================ */
  function openAdd(ticket) {
    var g = ticket ? ticket.game : 'ssq';
    addState = {
      game: g,
      mainSel: ticket ? L.toIntArray(ticket.main) : [],
      subSel: ticket ? L.toIntArray(ticket.sub) : [],
      additional: ticket ? !!ticket.additional : false,
      multiple: ticket ? (ticket.multiple || 1) : 1,
      periods: ticket ? (ticket.periods || 10) : 10,
      startIssue: ticket ? (ticket.startIssue || '') : '',
      name: ticket ? (ticket.name || '') : '',
      editId: ticket ? ticket.id : ''
    };
    if (!addState.startIssue) {
      var d = (state.draws[g] || [])[0];
      if (d) addState.startIssue = d.issue;
    }
    state.sheet = 'add';
    renderAddSheet();
    openSheet(ticket ? '编辑追号' : '添加追号');
  }

  /* 选号后的注数/金额提示 */
  function pickInfo(a) {
    var g = L.GAMES[a.game];
    var m = a.mainSel.length, s = a.subSel.length;
    var needM = Math.max(0, g.mainCount - m);
    var needS = Math.max(0, g.subCount - s);
    if (needM || needS) {
      var t = '还需再选';
      if (needM) t += ' ' + needM + ' 个' + g.mainName;
      if (needS) t += (needM ? '、' : ' ') + needS + ' 个' + g.subName;
      return { html: t, multi: false, bets: 0, cost: 0 };
    }
    var bets = L.combos(m, g.mainCount) * L.combos(s, g.subCount);
    var unit = g.price + (a.game === 'dlt' && a.additional ? g.addPrice : 0);
    var cost = bets * unit * (a.multiple > 0 ? a.multiple : 1);
    var html = (bets > 1 ? '复式 ' + bets + ' 注' : '单式 1 注') +
      ' · 每期 ' + cost + ' 元' +
      (a.game === 'dlt' && a.additional ? '（含追加）' : '') +
      (a.multiple > 1 ? '，' + a.multiple + ' 倍' : '');
    return { html: html, multi: bets > 1, bets: bets, cost: cost };
  }

  function renderAddSheet() {
    var a = addState;
    var game = L.GAMES[a.game];
    var html = '';

    /* 玩法 */
    html += '<div class="seg">' +
      '<button class="' + (a.game === 'ssq' ? 'on' : '') + '" data-action="pick-game" data-g="ssq">双色球</button>' +
      '<button class="' + (a.game === 'dlt' ? 'on' : '') + '" data-action="pick-game" data-g="dlt">超级大乐透</button>' +
      '</div>';

    /* 主号 */
    html += '<div class="card"><div class="card-title"><span>' + esc(game.mainName) +
      ' · 至少 ' + game.mainCount + ' 个</span><span>已选 ' + a.mainSel.length + ' 个</span></div>' +
      '<div class="hint" style="margin:0 0 10px">选满 ' + game.mainCount + ' 个是单式；多选即复式，自动按注数算钱</div><div class="grid">';
    for (var i = 1; i <= game.mainMax; i++) {
      var on = a.mainSel.indexOf(i) > -1;
      html += '<button class="num ' + (on ? 'on-red' : '') + '" data-action="tap-main" data-n="' + i + '">' + pad2(i) + '</button>';
    }
    html += '</div></div>';

    /* 副号 */
    html += '<div class="card"><div class="card-title"><span>' + esc(game.subName) +
      ' · 至少 ' + game.subCount + ' 个</span><span>已选 ' + a.subSel.length + ' 个</span></div><div class="grid">';
    for (var j = 1; j <= game.subMax; j++) {
      var on2 = a.subSel.indexOf(j) > -1;
      html += '<button class="num ' + (on2 ? 'on-blue' : '') + '" data-action="tap-sub" data-n="' + j + '">' + pad2(j) + '</button>';
    }
    html += '</div><div class="grid-actions">' +
      '<button class="mini" data-action="random-pick">随机一注</button>' +
      '<button class="mini" data-action="clear-pick">清空</button></div>';
    var info = pickInfo(a);
    html += '<div class="pick-info' + (info.multi ? ' multi' : '') + '">' + esc(info.html) + '</div>';
    html += '</div>';

    /* 投注参数 */
    html += '<div class="card">';
    html += '<div class="row-item"><div class="row-left"><b>追加投注</b><span class="row-hint">' +
      (a.game === 'dlt' ? '每注 +1 元，中一、二等奖额外多得 80%' : '双色球无追加投注') +
      '</span></div>';
    if (a.game === 'dlt') {
      html += '<div class="switch ' + (a.additional ? 'on' : '') + '" data-action="toggle-additional"><i></i></div>';
    } else {
      html += '<div class="switch" style="opacity:.35"><i></i></div>';
    }
    html += '</div><div class="divider"></div>';

    html += '<div class="row-item"><div class="row-left"><b>投注倍数</b><span class="row-hint">每注乘以此倍数</span></div>' +
      '<div class="stepper"><button data-action="step" data-k="multiple" data-d="-1">−</button>' +
      '<span>' + a.multiple + '</span>' +
      '<button data-action="step" data-k="multiple" data-d="1">+</button></div></div>';
    html += '</div>';

    /* 多期投注 */
    html += '<div class="card"><div class="card-title"><span>多期投注（守号）</span><span>决定还剩几期</span></div>';
    html += '<div class="row-item"><div class="row-left"><b>起始期号</b>' +
      '<span class="row-hint">按票面第一期填，拿不准就用最新一期</span></div>' +
      '<input class="input issue" inputmode="numeric" data-role="issue" value="' + esc(a.startIssue) + '" placeholder="期号"></div>';
    html += '<div class="row-item"><div class="row-left"><b>购买期数</b><span class="row-hint">想追多少期就填多少期</span></div>' +
      '<div class="stepper"><button data-action="step" data-k="periods" data-d="-1">−</button>' +
      '<input class="stepper-input" data-role="periods" inputmode="numeric" value="' + a.periods + '">' +
      '<button data-action="step" data-k="periods" data-d="1">+</button></div></div>';
    html += '<div class="hint" id="periodHint">起始期号 ' + esc(a.startIssue || '—') + ' 起，连续 ' + a.periods +
      ' 期。每期开奖后自动扣减，剩余不多时会提醒你提前去投注站续上。</div>';
    html += '</div>';

    /* 备注 */
    html += '<div class="card"><div class="card-title"><span>备注名</span></div>' +
      '<input class="input full" data-role="name" maxlength="20" value="' + esc(a.name) +
      '" placeholder="比如：守了三年的号"></div>';

    $('#sheetBody').innerHTML = html;

    var foot = $('#sheetFoot');
    foot.hidden = false;
    foot.innerHTML = '<button class="btn-primary" data-action="save-ticket">' +
      (a.editId ? '保存修改' : '保存并开始自动对奖') + '</button>';
  }

  function saveTicket() {
    var a = addState;
    var game = L.GAMES[a.game];
    if (a.mainSel.length < game.mainCount) {
      toast('至少选 ' + game.mainCount + ' 个' + game.mainName);
      return;
    }
    if (a.subSel.length < game.subCount) {
      toast('至少选 ' + game.subCount + ' 个' + game.subName);
      return;
    }
    if (!a.startIssue || !L.parseIssue(a.game, a.startIssue)) {
      toast('起始期号格式不对，请按票面填写');
      return;
    }

    var ticket = {
      id: a.editId || '',
      name: (a.name || '').trim() || (game.name + ' ' + L.formatNums(a.mainSel)),
      game: a.game,
      main: L.uniqueSorted(a.mainSel),
      sub: L.uniqueSorted(a.subSel),
      additional: a.game === 'dlt' ? !!a.additional : false,
      multiple: a.multiple,
      startIssue: a.startIssue,
      periods: a.periods
    };

    Store.saveTicket(ticket);
    closeSheet();
    renderTickets();
    cloudSave();
    toast(a.editId ? '已保存' : '添加成功，已开始自动对奖');
  }

  /* ============================ 详情 ============================ */
  function openDetail(id) {
    var t = Store.getTicket(id);
    if (!t) { toast('记录不存在'); return; }
    state.sheet = 'detail';
    renderDetailSheet(t);
    openSheet(t.name || '追号详情');
  }

  function renderDetailSheet(t) {
    var v = Store.decorate(t, state.draws[t.game] || []);
    var html = '';

    html += '<div class="hero"><div class="hero-name">' + esc(v.name) +
      '<span class="tag game">' + esc(v.gameName) + '</span>';
    if (v.additional) html += '<span class="tag add">追加</span>';
    if (v.multiple > 1) html += '<span class="tag add">' + v.multiple + '倍</span>';
    html += '</div>';
    html += ballsHTML(v.main, v.sub, 'lg');
    html += '<div class="hero-status ' + v.latestClass + '" style="margin-top:13px">' + esc(v.latestText) + '</div>';
    html += '</div>';

    html += '<div class="card renew ' + (v.statusState === 'ok' ? '' : v.statusState) + '">';
    html += '<div class="renew-main"><div><div class="renew-label">多期投注剩余</div>' +
      '<div class="renew-num">' + v.remaining + '<small>期</small></div></div>' +
      '<div class="renew-right">已开 ' + v.checkedCount + '/' + v.periods + ' 期' +
      (v.endDate ? '<br>到期 ' + esc(v.endDate) : '') + '</div></div>';
    html += '<div class="progress"><i class="' + (v.statusState === 'ok' ? '' : v.statusState) +
      '" style="width:' + v.pct + '%"></i></div>';
    if (v.expired) {
      html += '<div class="hint" style="background:rgba(228,55,48,.15);color:#FF8C84;margin-top:10px">⚠️ 这张多期票已经开完，号码可以继续守，记得去投注站续上。</div>';
    } else if (v.remaining <= Store.REMIND_THRESHOLD) {
      html += '<div class="hint" style="background:rgba(245,178,60,.14);color:#F5C46B;margin-top:10px">只剩 ' + v.remaining + ' 期了，建议提前去投注站续买。</div>';
    }
    html += '</div>';

    html += '<div class="stats">' +
      '<div class="stat"><b>' + v.cost + '</b><span>累计投入(元)</span></div>' +
      '<div class="stat"><b class="win">' + v.win + '</b><span>累计中奖(元)</span></div>' +
      '<div class="stat"><b class="' + (v.profit >= 0 ? 'gold' : 'dim') + '">' + v.profit + '</b><span>盈亏(元)</span></div>' +
      '</div>';

    if (v.isMulti) {
      html += '<div class="hint">复式 ' + v.bets + ' 注（' + v.main.length + '+' + v.sub.length +
        '），每期投入 ' + v.costUnit + ' 元</div>';
    }

    if (v.bestLevelName) {
      html += '<div style="font-size:12px;color:#8B94A8;margin:-4px 0 12px 4px">历史最好成绩：<span class="gold">' +
        esc(v.bestLevelName) + '</span></div>';
    }

    html += '<div class="card"><div class="card-title"><span>逐期自动对奖</span><span>共 ' +
      v.records.length + ' 期</span></div>';
    if (!v.records.length) {
      html += '<div class="empty" style="padding:24px 0">暂无已开奖记录</div>';
    } else {
      v.records.forEach(function (r) {
        html += '<div class="record">';
        html += '<div class="record-l"><b>第' + esc(r.issue) + '期</b><span>' + esc(r.date) + '</span></div>';
        html += '<div class="record-m">' + (r.isWin ? esc(r.levelText) : '命中 ' + r.hitMain + '+' + r.hitSub) + '</div>';
        html += '<div class="record-r ' + (r.isWin ? 'win' : 'dim') + '">' +
          (r.isWin ? r.amount + ' 元' : '未中奖') + '</div>';
        html += '</div>';
      });
    }
    html += '</div>';

    $('#sheetBody').innerHTML = html;

    var foot = $('#sheetFoot');
    foot.hidden = false;
    foot.innerHTML =
      '<button class="btn-ghost" data-action="del-ticket" data-id="' + esc(v.id) + '">删除</button>' +
      '<button class="btn-primary" data-action="edit-ticket" data-id="' + esc(v.id) + '">编辑</button>';
  }

  /* ============================ 查奖 ============================ */
  function openDraws() {
    state.sheet = 'draws';
    drawsState.expanded = '';
    renderDrawsSheet();
    openSheet('开奖查询');
  }

  function renderDrawsSheet() {
    var g = state.game;
    var raw = state.draws[g] || [];
    var kw = drawsState.keyword.trim();
    var tickets = Store.getTickets().filter(function (t) { return t.game === g; });

    var html = '';
    html += '<div class="seg">' +
      '<button class="' + (g === 'ssq' ? 'on' : '') + '" data-action="pick-game-draws" data-g="ssq">双色球</button>' +
      '<button class="' + (g === 'dlt' ? 'on' : '') + '" data-action="pick-game-draws" data-g="dlt">超级大乐透</button>' +
      '</div>';

    html += '<div class="search"><input data-role="keyword" value="' + esc(drawsState.keyword) +
      '" placeholder="输入期号或日期，如 ' + esc(raw[0] ? raw[0].issue : '2026149') + '">' +
      '<button data-action="do-search">查询</button></div>';

    if (!tickets.length) {
      html += '<div class="hint" style="margin-bottom:12px">这个玩法还没有追号。添加后每期会自动标出你的号码中没中。</div>';
    }

    var shown = 0;
    raw.forEach(function (d) {
      if (kw && String(d.issue).indexOf(kw) === -1 && String(d.date).indexOf(kw) === -1) return;
      shown++;

      html += '<div class="dcard">';
      html += '<div class="dcard-top"><b>第 ' + esc(d.issue) + ' 期</b><span>' + esc(d.date) + '</span></div>';
      html += ballsHTML(d.main, d.sub, 'sm');

      if (tickets.length) {
        html += '<div class="hits">';
        tickets.forEach(function (t) {
          var r = L.checkTicket(t, d);
          html += '<div class="hit"><span class="nm">' + esc(t.name || '追号') + '</span>' +
            '<span class="' + (r.isWin ? 'win' : 'dim') + '">' +
            (r.isWin ? (esc(r.winBets > 1 ? r.winBets + ' 注 ' + r.amount + ' 元' : r.levelName + ' ' + r.amount + '元')) : '未中') +
            '</span></div>';
        });
        html += '</div>';
      }

      var open = drawsState.expanded === String(d.issue);
      html += '<div class="dcard-foot" data-action="toggle-prize" data-issue="' + esc(d.issue) + '">' +
        '<span>' + (open ? '收起各奖级单注奖金' : '各奖级单注奖金') + '</span>' +
        '<span>' + (open ? '▲' : '▼') + '</span></div>';

      if (open) {
        html += '<div class="prize-table">';
        var any = false;
        [1, 2, 3, 4, 5, 6, 7].forEach(function (lv) {
          var p = d.prizes && d.prizes[lv];
          if (!p) return;
          if (p.amount > 0) {
            any = true;
            html += '<div class="prize-row"><span>' + L.LEVEL_NAMES[lv] + '</span><span>' + p.amount + ' 元</span></div>';
          }
          if (p.additional > 0) {
            any = true;
            html += '<div class="prize-row"><span>' + L.LEVEL_NAMES[lv] + '(追加)</span><span>' + p.additional + ' 元</span></div>';
          }
        });
        if (!any) html += '<div class="prize-row"><span class="dim">该期奖级数据缺失</span><span></span></div>';
        html += '</div>';
      }

      html += '</div>';
    });

    if (!shown) html += '<div class="empty">没有匹配的开奖记录</div>';

    $('#sheetBody').innerHTML = html;
    $('#sheetFoot').hidden = true;
  }

  /* ============================ 设置 ============================ */
  function openSettings() {
    state.sheet = 'settings';
    renderSettingsSheet();
    openSheet('设置');
  }

  function renderSettingsSheet() {
    var s = Store.getSettings();
    var tickets = Store.getTickets();
    var cachedSsq = Api.readCache('ssq');
    var cachedDlt = Api.readCache('dlt');
    var at = Math.max(cachedSsq ? cachedSsq.at : 0, cachedDlt ? cachedDlt.at : 0);
    var lastSync = at ? (function (d) {
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
        pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    })(new Date(at)) : '—';

    var html = '';

    html += '<div class="group"><div class="group-title">自动对奖</div>';
    html += '<div class="item"><div class="item-l"><b>打开时自动同步开奖</b>' +
      '<span class="item-h">每次打开页面就会拉最新开奖并对奖</span></div>' +
      '<div class="switch ' + (s.autoCheck ? 'on' : '') + '" data-action="toggle-setting" data-k="autoCheck"><i></i></div></div>';
    html += '<div class="item" data-action="refresh"><div class="item-l"><b>立即同步开奖</b>' +
      '<span class="item-h">上次同步：' + lastSync + '</span></div><span class="arrow">›</span></div>';
    html += '<div class="item" data-action="test-source"><div class="item-l"><b>测试数据源</b>' +
      '<span class="item-h">确认能拿到官方最新开奖</span></div><span class="arrow">›</span></div>';
    html += '</div>';

    html += '<div class="group"><div class="group-title">开奖邮件提醒</div>';
    if (s.email) {
      html += '<div class="item"><div class="item-l"><b>提醒邮箱</b>' +
        '<span class="item-h">' + esc(s.email) + '</span></div>' +
        '<span class="ok-badge">已开启</span></div>';
      html += '<div class="item" data-action="mail-sync"><div class="item-l"><b>同步追号到云端</b>' +
        '<span class="item-h">' + (mailState.last || '生成配置，粘到 GitHub 的 SUBS_JSON 里') + '</span></div><span class="arrow">›</span></div>';
      html += '<div class="item" data-action="mail-test"><div class="item-l"><b>马上跑一次对奖</b>' +
        '<span class="item-h">不用等定时任务，立刻检查并收一次邮件</span></div><span class="arrow">›</span></div>';
      html += '<div class="item" data-action="change-email"><div class="item-l"><b>换个邮箱</b>' +
        '<span class="item-h">重新填一个地址</span></div><span class="arrow">›</span></div>';
      html += '<div class="item" data-action="mail-off"><div class="item-l"><b class="danger">关闭邮件提醒</b>' +
        '<span class="item-h">保留本地追号，不再发邮件</span></div><span class="arrow">›</span></div>';
    } else {
      html += '<div class="mail-box">' +
        '<input id="emailInput" class="input full" type="email" inputmode="email" autocomplete="email" placeholder="你的QQ邮箱，如 123456@qq.com">' +
        '<button class="btn-primary" data-action="save-email">开启邮件提醒</button>' +
        '<div class="mail-tip">每期开完奖，自动对奖结果直接发到这个邮箱；' +
        '剩余期数不足 3 期会额外提醒你去投注站续上。</div>' +
        '</div>';
    }
    html += '<div class="notice">对奖由 GitHub 上的定时任务在开奖后自动完成，邮件直接送到你邮箱，' +
      '所以手机不装 App、不打开网页也能收到。</div>';
    html += '</div>';

    html += '<div class="group"><div class="group-title">装到手机桌面</div>';
    html += '<div class="item" data-action="install-app"><div class="item-l"><b>添加到桌面 / 主屏幕</b>' +
      '<span class="item-h">像 App 一样全屏打开，不用每次输网址</span></div><span class="arrow">›</span></div>';
    html += '<div class="notice">鸿蒙 / 安卓：浏览器菜单里选「添加到桌面」；iPhone：Safari 里点分享 →「添加到主屏幕」。</div>';
    html += '</div>';

    html += '<div class="group"><div class="group-title">数据</div>';
    html += '<div class="item"><div class="item-l"><b>我的追号</b><span class="item-h">全部存在本机浏览器，不上传</span></div>' +
      '<span style="font-size:13px;color:#A9B2C6">' + tickets.length + ' 注</span></div>';
    html += '<div class="item" data-action="clear-cache"><div class="item-l"><b>清空开奖缓存</b>' +
      '<span class="item-h">下次打开会重新拉取</span></div><span class="arrow">›</span></div>';
    html += '<div class="item" data-action="clear-all"><div class="item-l"><b class="danger">清空全部数据</b>' +
      '<span class="item-h">追号、设置全部删除</span></div><span class="arrow">›</span></div>';
    html += '</div>';

    html += '<div class="group"><div class="group-title">关于</div>';
    html += '<div class="item" data-action="show-rules"><div class="item-l"><b>奖级规则版本</b>' +
      '<span class="item-h">双色球 / 大乐透（2026 新规）</span></div><span class="arrow">›</span></div>';
    html += '<div class="item" data-action="show-about"><div class="item-l"><b>数据来源与说明</b>' +
      '<span class="item-h">官方公开发布的开奖信息</span></div><span class="arrow">›</span></div>';
    html += '</div>';

    html += '<div style="text-align:center;font-size:11px;color:#4A5265;line-height:2;padding:6px 0 20px">' +
      '理性购彩 · 未满 18 周岁不得购买彩票<br>本工具不售彩、不代购、不预测号码</div>';

    $('#sheetBody').innerHTML = html;
    $('#sheetFoot').hidden = true;
  }

  /* ============================ 事件 ============================ */
  function bind() {
    document.addEventListener('click', function (e) {
      var el = e.target.closest('[data-action]');
      if (!el) return;
      var a = el.dataset.action;

      switch (a) {
        /* 顶部导航 */
        case 'open-add': openAdd(null); break;
        case 'open-draws': openDraws(); break;
        case 'open-settings': openSettings(); break;
        case 'close-sheet': closeSheet(); break;
        case 'refresh': load(true); break;

        /* 首页 tab */
        case 'switch-tab':
          if (el.dataset.g !== state.game) {
            state.game = el.dataset.g;
            renderLatest();
          }
          break;

        /* 添加表单 */
        case 'pick-game':
          if (el.dataset.g !== addState.game) {
            addState.game = el.dataset.g;
            addState.mainSel = [];
            addState.subSel = [];
            addState.additional = false;
            addState.startIssue = '';
            var d0 = (state.draws[addState.game] || [])[0];
            if (d0) addState.startIssue = d0.issue;
            renderAddSheet();
          }
          break;

        case 'tap-main': {
          var n = parseInt(el.dataset.n, 10);
          var g = L.GAMES[addState.game];
          var i = addState.mainSel.indexOf(n);
          if (i > -1) {
            addState.mainSel.splice(i, 1);
          } else {
            var nextMain = addState.mainSel.concat([n]);
            var subN = Math.max(addState.subSel.length, g.subCount);
            var betsNext = L.combos(nextMain.length, g.mainCount) * L.combos(subN, g.subCount);
            if (betsNext > L.MAX_BETS) {
              toast('这样是 ' + betsNext + ' 注，超过单张票上限（' + L.MAX_BETS + ' 注）');
              return;
            }
            addState.mainSel = nextMain;
          }
          renderAddSheet();
          break;
        }

        case 'tap-sub': {
          var n2 = parseInt(el.dataset.n, 10);
          var g2 = L.GAMES[addState.game];
          var i2 = addState.subSel.indexOf(n2);
          if (i2 > -1) {
            addState.subSel.splice(i2, 1);
          } else {
            var nextSub = addState.subSel.concat([n2]);
            var mainN = Math.max(addState.mainSel.length, g2.mainCount);
            var betsNext2 = L.combos(mainN, g2.mainCount) * L.combos(nextSub.length, g2.subCount);
            if (betsNext2 > L.MAX_BETS) {
              toast('这样是 ' + betsNext2 + ' 注，超过单张票上限（' + L.MAX_BETS + ' 注）');
              return;
            }
            addState.subSel = nextSub;
          }
          renderAddSheet();
          break;
        }

        case 'random-pick': {
          var p = L.randomPick(addState.game);
          addState.mainSel = p.main;
          addState.subSel = p.sub;
          renderAddSheet();
          break;
        }

        case 'clear-pick':
          addState.mainSel = [];
          addState.subSel = [];
          renderAddSheet();
          break;

        case 'toggle-additional':
          addState.additional = !addState.additional;
          renderAddSheet();
          break;

        case 'step': {
          var k = el.dataset.k;
          var delta = parseInt(el.dataset.d, 10);
          var v = addState[k] + delta;
          if (k === 'multiple') { if (v < 1) v = 1; if (v > 99) v = 99; }
          else { if (v < 1) v = 1; if (v > 9999) v = 9999; }
          addState[k] = v;
          var keeper = document.activeElement;
          renderAddSheet();
          if (keeper && keeper.dataset && keeper.dataset.role === 'issue') {
            var inp = $('#sheetBody [data-role="issue"]');
            if (inp) inp.focus();
          }
          break;
        }

        case 'save-ticket': saveTicket(); break;

        /* 详情 */
        case 'open-detail': openDetail(el.dataset.id); break;

        case 'del-ticket': {
          if (!confirm('删除这条追号？删除后对奖记录也会一起清掉，无法恢复。')) return;
          Store.deleteTicket(el.dataset.id);
          closeSheet();
          renderTickets();
          cloudSave();
          toast('已删除');
          break;
        }

        case 'edit-ticket': {
          var t = Store.getTicket(el.dataset.id);
          if (t) openAdd(t);
          break;
        }

        /* 查奖 */
        case 'pick-game-draws':
          if (el.dataset.g !== state.game) {
            state.game = el.dataset.g;
            drawsState.keyword = '';
            drawsState.expanded = '';
            renderLatest();
            renderDrawsSheet();
          }
          break;

        case 'do-search':
          drawsState.keyword = ($('#sheetBody [data-role="keyword"]') || {}).value || '';
          renderDrawsSheet();
          break;

        case 'toggle-prize': {
          var issue = el.dataset.issue;
          drawsState.expanded = drawsState.expanded === issue ? '' : issue;
          renderDrawsSheet();
          break;
        }

        /* 设置 */
        case 'toggle-setting': {
          var key = el.dataset.k;
          var s = Store.getSettings();
          var next = !s[key];
          Store.saveSettings({ [key]: next });
          renderSettingsSheet();
          break;
        }

        case 'test-source': {
          toast('正在测试…');
          Api.fetchDraws(state.game, { force: true }).then(function (r) {
            var d = r.list[0];
            alert('数据源正常\n\n最新一期：第 ' + d.issue + ' 期\n开奖日：' + d.date +
              '\n号码：' + L.formatNums(d.main) + ' + ' + L.formatNums(d.sub));
          }).catch(function (err) {
            alert('数据源不通：' + (err && err.message ? err.message : err) +
              '\n\n请确认已用 node server.js 启动本地服务。');
          });
          break;
        }

        /* 邮件提醒 */
        case 'save-email': {
          var inp = $('#emailInput');
          var val = ((inp && inp.value) || '').trim();
          if (!/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(val)) { toast('邮箱格式不对，检查一下'); return; }
          if (!Store.getTickets().length) { toast('先添加一注追号，再开邮件提醒'); return; }
          Store.saveSettings({ email: val });
          el.disabled = true;
          el.textContent = '正在保存…';
          serverSave({ test: true, resend: true }).then(function (r) {
            mailState.last = '';
            renderSettingsSheet();
            toast(r.test && r.test.ok ? '已开启，去邮箱看看有没有测试邮件' : '已开启邮件提醒');
          }).catch(function () {
            mailState.last = '';
            renderSettingsSheet();
            openConfigSheet();
          });
          break;
        }

        case 'copy-config':
          copyText(cloudConfigText()).then(function () {
            toast('已复制，去 GitHub 粘到 SUBS_JSON');
          }).catch(function () {
            alert('复制失败，请长按上面的内容手动全选复制。');
          });
          break;

        case 'mail-test': {
          var repo2 = repoURL();
          serverSave({ test: true, resend: true }).then(function (r) {
            toast(r.test && r.test.ok ? '测试邮件已发出，去收件箱看看' : '已触发一次对奖');
          }).catch(function () {
            if (repo2) {
              if (confirm('在 GitHub 上点一下就能立刻跑一次：\n\n点「确定」打开 Actions 页面，' +
                '选左边「每日对奖提醒」→ 右边「Run workflow」。跑完一分钟内就会收到邮件。')) {
                window.open(repo2 + '/actions/workflows/remind.yml', '_blank');
              }
            } else {
              alert('立刻跑一次对奖：到 GitHub 仓库的 Actions 页面，选「每日对奖提醒」→ Run workflow。');
            }
          });
          break;
        }

        case 'mail-sync':
          serverSave({ test: false }).then(function (r) {
            var d = new Date();
            mailState.last = '刚刚同步 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + '（共 ' + r.count + ' 注）';
            renderSettingsSheet();
            toast('已同步到云端');
          }).catch(function () {
            openConfigSheet();
          });
          break;

        case 'change-email':
          Store.saveSettings({ email: '' });
          renderSettingsSheet();
          break;

        case 'mail-off': {
          var em = Store.getSettings().email;
          if (!em) { renderSettingsSheet(); return; }
          if (!confirm('关闭后不再给你发开奖邮件，但要自己打开网页看中了没。确定关闭？')) return;
          serverSave({ email: em }).then(function () {
            return fetch('api/subscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'off', email: em })
            });
          }).catch(function () { /* 静态托管没有接口，忽略 */ });
          Store.saveSettings({ email: '' });
          mailState.last = '';
          renderSettingsSheet();
          toast('已关闭。GitHub 里的 SUBS_JSON 记得删掉，否则还会发。');
          break;
        }

        case 'install-app':
          if (deferredPrompt) {
            deferredPrompt.prompt();
            deferredPrompt = null;
          } else {
            alert('把这个网址加到手机桌面：\n\n' +
              '鸿蒙 / 安卓（华为浏览器、Chrome、Edge）：\n点右上角「≡ 或 ⋮」→ 添加到桌面 / 添加到主屏幕\n\n' +
              'iPhone（Safari）：\n点底部「分享」→ 添加到主屏幕\n\n' +
              '当前网址：' + location.origin);
          }
          break;

        case 'clear-cache':
          try {
            localStorage.removeItem('lt_draws_ssq');
            localStorage.removeItem('lt_draws_dlt');
          } catch (e) {}
          toast('缓存已清空');
          renderSettingsSheet();
          break;

        case 'clear-all':
          if (!confirm('清空全部数据？所有追号和设置都会被删除，无法恢复。')) return;
          ['lt_tickets', 'lt_settings', 'lt_draws_ssq', 'lt_draws_dlt', 'lt_last_notified'].forEach(function (k) {
            try { localStorage.removeItem(k); } catch (e) {}
          });
          closeSheet();
          renderTickets();
          toast('已清空');
          break;

        case 'show-rules':
          alert('奖级规则\n\n双色球：6+1 六个奖级，三至六等奖固定 3000/200/10/5 元。\n\n' +
            '超级大乐透（2026 新规）：7 个奖级；一、二等奖为浮动奖，追加投注仅对一、二等奖有效，' +
            '为基本奖金的 80%；三至七等奖固定 5000/300/150/15/5 元（奖池≥8 亿时上浮）。\n\n' +
            '奖金以官方公布的单注奖金为准。');
          break;

        case 'show-about':
          alert('开奖数据来自中国福利彩票发行管理中心、国家体育总局体育彩票管理中心公开发布的开奖信息。\n\n' +
            '本工具只做「查」和「记」，不销售彩票、不代购、不预测号码。\n' +
            '购彩请理性，未满 18 周岁不得购买彩票。');
          break;
      }
    });

    /* 输入框 */
    document.addEventListener('input', function (e) {
      var role = e.target.dataset && e.target.dataset.role;
      if (!role) return;
      if (role === 'issue') {
        addState.startIssue = e.target.value.replace(/[^0-9]/g, '');
        e.target.value = addState.startIssue;
      } else if (role === 'periods') {
        var pv = parseInt(String(e.target.value).replace(/[^0-9]/g, ''), 10);
        if (isNaN(pv) || pv < 1) pv = 1;
        if (pv > 9999) pv = 9999;
        addState.periods = pv;
        var ph = $('#periodHint');
        if (ph) {
          ph.innerHTML = '起始期号 ' + esc(addState.startIssue || '—') + ' 起，连续 ' + pv +
            ' 期。每期开奖后自动扣减，剩余不多时会提醒你提前去投注站续上。';
        }
      } else if (role === 'name') {
        addState.name = e.target.value;
      } else if (role === 'keyword') {
        drawsState.keyword = e.target.value;
        renderDrawsSheet();
        var inp = $('#sheetBody [data-role="keyword"]');
        if (inp) { inp.value = e.target.value; inp.focus(); }
      }
    });

    /* 期数输入框失焦时回填规范化后的数值 */
    document.addEventListener('change', function (e) {
      if (e.target.dataset && e.target.dataset.role === 'periods') {
        e.target.value = addState.periods;
      }
    });

    /* 回车搜索 */
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.dataset && e.target.dataset.role === 'keyword') {
        drawsState.keyword = e.target.value;
        renderDrawsSheet();
      }
    });
  }

  /* ============================ 启动 ============================ */
  function init() {
    bind();

    /* 注册 Service Worker：让网页能装到手机桌面、断网也能打开 */
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () {});
      });
    }

    /* 安卓 / 桌面 Chrome 的安装提示 */
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
    });

    if (location.protocol === 'file:') {
      showBanner('当前是直接打开文件的方式，浏览器会拦截开奖请求。请改用：node server.js 后访问 http://localhost:8080');
    }

    /* 默认选中最近有开奖数据的玩法不影响，固定从双色球开始 */
    load(false);

    /* 页面回到前台时自动刷新一次（间隔超过 1 分钟） */
    var lastActive = Date.now();
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastActive > 60000) load(false);
        lastActive = Date.now();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
