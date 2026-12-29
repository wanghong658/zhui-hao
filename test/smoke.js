/* 网页版集成冒烟测试：模拟浏览器环境，跑通「录入 -> 取真实开奖 -> 自动对奖 -> 剩余期数」全链路 */
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE = 'http://localhost:8080';

let pass = 0, fail = 0;
function ok(c, m) { c ? pass++ : (fail++, console.log('  ✗ ' + m)); }
function eq(a, b, m) { a === b ? pass++ : (fail++, console.log(`  ✗ ${m} 期望=${b} 实际=${a}`)); }

/* ---------- 构造浏览器沙箱 ---------- */
const storage = new Map();
const sandbox = {
  console,
  Date, Math, JSON, Promise, setTimeout, clearTimeout,
  localStorage: {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  },
  // 把相对路径 /api/... 补成绝对地址，模拟浏览器同源请求
  fetch: (url, opt) => fetch(url.startsWith('/') ? BASE + url : url, opt),
  alert: () => {},
  confirm: () => true,
  Notification: undefined,
  location: { protocol: 'http:', hostname: 'localhost' }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

['js/lottery.js', 'js/api.js', 'js/store.js'].forEach(f => {
  const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
  vm.runInContext(code, sandbox, { filename: f });
});

const L = sandbox.Lottery;
const Api = sandbox.LotteryApi;
const Store = sandbox.LotteryStore;

console.log('[1] 沙箱模块加载');
ok(!!L && typeof L.checkTicket === 'function', 'lottery.js 未正确挂到 window');
ok(!!Api && typeof Api.fetchAll === 'function', 'api.js 未正确挂到 window');
ok(!!Store && typeof Store.decorate === 'function', 'store.js 未正确挂到 window');

(async () => {
  console.log('[2] 经本地代理取真实开奖');
  const all = await Api.fetchAll({ force: true });
  ok(all.ssq.list.length >= 10, '双色球开奖数量不足');
  ok(all.dlt.list.length >= 10, '大乐透开奖数量不足');
  ok(all.ssq.from === 'network', `双色球应走网络，实际 ${all.ssq.from}`);
  console.log(`  双色球最新 ${all.ssq.list[0].issue} ${all.ssq.list[0].date}`);
  console.log(`  大乐透最新 ${all.dlt.list[0].issue} ${all.dlt.list[0].date}`);

  console.log('[3] 缓存命中');
  const cached = await Api.fetchDraws('ssq');
  eq(cached.from, 'cache', '30 分钟内应命中缓存');

  console.log('[4] 录入追号并自动对奖；用真实开奖号码当成自己的号');
  const d0 = all.ssq.list[0];
  const d3 = all.ssq.list[3];
  const ticket = Store.saveTicket({
    game: 'ssq',
    name: '守了三年的号',
    main: d0.main,
    sub: d0.sub,
    additional: false,
    multiple: 1,
    startIssue: d3.issue,
    periods: 4
  });
  ok(!!ticket.id, '保存后应生成 id');
  eq(Store.getTickets().length, 1, '本地应有 1 注追号');

  const v = Store.decorate(ticket, all.ssq.list);
  console.log(`  最新对奖：${v.latestText}`);
  console.log(`  已开 ${v.checkedCount}/4 期，累计投入 ${v.cost} 元，中奖 ${v.win} 元，剩余 ${v.remaining} 期`);

  eq(v.checkedCount, 4, '应已对 4 期');
  eq(v.cost, 8, '投入 = 4 期 × 2 元');
  ok(v.win >= d0.prizes[1].amount, '中奖金额应至少含一等奖');
  eq(v.latest.level, 1, '最新一期应中一等奖');
  eq(v.remaining, 0, '买 4 期已开 4 期，剩余应为 0');
  eq(v.expired, true, '应判定为已到期');
  eq(v.statusState, 'dead', '状态应为 dead');
  eq(v.records[0].issue, d0.issue, '记录最新一期在最前');

  console.log('[5] 剩余期数（买 10 期，已开 4 期 -> 剩 6 期）');
  const t2 = Store.saveTicket({
    game: 'ssq', name: '多期测试', main: [1, 2, 3, 4, 5, 6], sub: [1],
    startIssue: d3.issue, periods: 10
  });
  const v2 = Store.decorate(t2, all.ssq.list);
  eq(v2.remaining, 6, '应剩 6 期');
  ok(!v2.expired, '不应到期');

  console.log('[6] 大乐透追加成本与奖金');
  const dlt0 = all.dlt.list[0];
  const tDlt = Store.saveTicket({
    game: 'dlt', name: '大乐透测试', main: dlt0.main, sub: dlt0.sub,
    additional: true, multiple: 2, startIssue: dlt0.issue, periods: 3
  });
  const vDlt = Store.decorate(tDlt, all.dlt.list);
  eq(vDlt.latest.level, 1, '应中一等奖');
  const expectPer = dlt0.prizes[1].amount + (dlt0.prizes[1].additional > 0
    ? dlt0.prizes[1].additional : Math.round(dlt0.prizes[1].amount * 0.8));
  eq(vDlt.win, expectPer * 2, '2 倍追加一等奖应等于 (基本+追加)×2');
  eq(vDlt.cost, 3 * 2, '追加2倍单期投入应 6 元');
  eq(vDlt.statusState, 'warn', '买3期已开1期，剩2期应触发预警');

  console.log('[7] 删除');
  Store.deleteTicket(ticket.id);
  eq(Store.getTickets().length, 2, '删除后应剩 2 注');

  console.log('[8] 页面与脚本一致性');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');

  // 脚本里引用的 #id 必须存在于页面
  const idRefs = new Set();
  let m;
  const idRe = /\$\('#([A-Za-z0-9_-]+)'\)/g;
  while ((m = idRe.exec(appJs))) idRefs.add(m[1]);
  idRefs.forEach(id => ok((html + appJs).indexOf('id="' + id + '"') > -1,
    `页面与模板里都找不到 id="${id}"`));

  // 模板里用到的 data-action 必须有对应分支
  const cases = new Set();
  const caseRe = /case '([a-z0-9-]+)':/g;
  while ((m = caseRe.exec(appJs))) cases.add(m[1]);
  const actions = new Set();
  const actRe = /data-action="([a-z0-9-]+)"/g;
  while ((m = actRe.exec(appJs))) actions.add(m[1]);
  actions.forEach(a => ok(cases.has(a), `data-action="${a}" 没有对应的 switch 分支`));

  console.log('[9] 复式（多选号码）');

  // 注数：选 8 红 1 蓝 = C(8,6)=28 注；6 红 3 蓝 = C(3,1)=3 注
  eq(L.combos(8, 6), 28, 'C(8,6) 应为 28');
  eq(L.combos(6, 6), 1, 'C(6,6) 应为 1');
  eq(L.betCount({ game: 'ssq', main: [1, 2, 3, 4, 5, 6, 7, 8], sub: [1] }), 28, '8+1 应拆 28 注');
  eq(L.betCount({ game: 'ssq', main: [1, 2, 3, 4, 5, 6], sub: [1, 2, 3] }), 3, '6+3 应拆 3 注');
  eq(L.betCount({ game: 'dlt', main: [1, 2, 3, 4, 5, 6], sub: [1, 2, 3] }), 18, '大乐透 6+3 应拆 18 注');

  // 单期投入：8 注 × 2 元
  eq(L.betCost({ game: 'ssq', main: [1, 2, 3, 4, 5, 6, 7, 8], sub: [1] }), 56, '双色球 8+1 单期应 56 元');
  eq(L.betCost({ game: 'dlt', main: [1, 2, 3, 4, 5, 6], sub: [1, 2, 3], additional: true }), 54,
    '大乐透 6+3 追加单期应 54 元');

  // 用真实开奖号码做票面，验证复式奖金逐注累加
  const dS = all.ssq.list[0];
  const dD = all.dlt.list[0];
  const missS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 25, 26, 28, 29, 30, 31, 32, 33]
    .filter(x => dS.main.indexOf(x) === -1).slice(0, 2);
  const multiS = { game: 'ssq', main: dS.main.concat(missS), sub: [dS.sub[0]] };
  const rS = L.checkTicket(multiS, dS);
  eq(rS.bets, 28, '双色球 8+1 复式应拆 28 注');
  eq(rS.level, 1, '含全部开奖号的复式应中一等奖');
  if (dS.prizes && dS.prizes[1] && dS.prizes[3] && dS.prizes[4]) {
    const want = dS.prizes[1].amount + 12 * dS.prizes[3].amount + 15 * dS.prizes[4].amount;
    eq(rS.amount, want, '复式奖金应为一等奖1注+三等奖12注+四等奖15注之和');
    eq(rS.levelCounts[1], 1, '一等奖应为 1 注');
    eq(rS.levelCounts[3], 12, '三等奖应为 12 注');
    eq(rS.levelCounts[4], 15, '四等奖应为 15 注');
    console.log(`  双色球 8+1：28 注，中 1+12+15 注，共 ${rS.amount} 元`);
  } else {
    ok(rS.amount > 0, '复式奖金应大于 0');
  }

  const missD = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 20, 21, 22, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35]
    .filter(x => dD.main.indexOf(x) === -1)[0];
  const missD2 = [1, 2, 3, 4, 5, 8, 9, 10, 11, 12].filter(x => dD.sub.indexOf(x) === -1)[0];
  const multiD = { game: 'dlt', main: dD.main.concat([missD]), sub: dD.sub.concat([missD2]), additional: true };
  const rD = L.checkTicket(multiD, dD);
  eq(rD.bets, 18, '大乐透 6+3 复式应拆 18 注');
  eq(rD.level, 1, '大乐透复式应中一等奖');
  eq(rD.levelCounts[1], 1, '大乐透一等奖 1 注');
  eq(rD.levelCounts[2], 2, '大乐透二等奖 2 注');
  eq(rD.levelCounts[3], 5, '大乐透三等奖 5 注');
  eq(rD.levelCounts[4], 10, '大乐透四等奖 10 注');
  if (dD.prizes && dD.prizes[1] && dD.prizes[1].additional) {
    eq(rD.amount, (dD.prizes[1].amount + dD.prizes[1].additional) +
      2 * (dD.prizes[2].amount + dD.prizes[2].additional) +
      5 * dD.prizes[3].amount + 10 * dD.prizes[4].amount,
      '大乐透复式追加奖金应逐注累加（追加只对一、二等奖）');
  }

  // 复式票存进本地后，卡片的注数与每期投入要正确
  const multiTicket = Store.saveTicket({
    name: '复式测试', game: 'ssq', main: [1, 2, 3, 4, 5, 6, 7, 8], sub: [1],
    multiple: 1, startIssue: all.ssq.list[3].issue, periods: 4
  });
  const vm2 = Store.decorate(multiTicket, all.ssq.list);
  eq(vm2.bets, 28, '复式票注数应为 28');
  eq(vm2.isMulti, true, '复式票应标记 isMulti');
  eq(vm2.costUnit, 56, '复式票每期投入应为 56 元');
  eq(vm2.cost, 56 * 4, '已开 4 期累计投入应为 224 元');
  Store.deleteTicket(multiTicket.id);

  console.log('[10] 邮件提醒内容（服务端对奖）');
  const remind = require(path.join(ROOT, 'lib/remind.js'));
  const mailDoc = {
    email: 'demo@qq.com',
    tickets: [
      { id: 'a', game: 'ssq', name: '守号', main: multiS.main, sub: multiS.sub, multiple: 1,
        startIssue: all.ssq.list[3].issue, periods: 20 },
      { id: 'b', game: 'dlt', name: '大乐透', main: multiD.main, sub: multiD.sub, additional: true,
        multiple: 1, startIssue: all.dlt.list[5].issue, periods: 6 }
    ]
  };
  const repS = remind.buildReport(mailDoc, 'ssq', all.ssq.list);
  ok(!!repS, '双色球应生成邮件');
  eq(repS.issue, dS.issue, '邮件期号应为最新一期');
  ok(/中奖/.test(repS.subject), '中奖时标题应含「中奖」：' + repS.subject);
  ok(repS.text.indexOf(L.formatNums(dS.main)) > -1, '正文应含开奖号码');
  ok(/一等奖/.test(repS.text), '正文应写明中一等奖');
  eq(repS.winAmount, rS.amount, '邮件里的中奖金额应与对奖一致');
  ok(repS.html.indexOf('一等奖') > -1, 'HTML 版应含奖级');

  const repD = remind.buildReport(mailDoc, 'dlt', all.dlt.list);
  ok(!!repD, '大乐透应生成邮件');
  if (!repD) throw new Error('大乐透邮件没生成，后续断言无法继续');
  ok(repD.renew === true, '剩余 1 期（≤3）应触发续投提醒');
  ok(/还剩 1 期/.test(repD.subject) || /记得续投/.test(repD.subject), '催续投时标题应体现：' + repD.subject);

  const noneRep = remind.buildReport({ email: 'x@qq.com', tickets: [] }, 'ssq', all.ssq.list);
  eq(noneRep, null, '没有追号时不应生成邮件');

  console.log('[11] 长期守号：期数可以随便设（1 ~ 9999）');
  const longTicket = Store.saveTicket({
    name: '长期守号测试', game: 'ssq', main: dS.main, sub: dS.sub,
    multiple: 1, startIssue: all.ssq.list[3].issue, periods: 200
  });
  const lv = Store.decorate(longTicket, all.ssq.list);
  eq(lv.periods, 200, '200 期应原样保存，不被截断');
  eq(lv.remaining, 196, '已开 4 期后应剩 196 期');
  eq(lv.checkedCount, 4, '已开期数应为 4');
  ok(lv.pct > 0 && lv.pct < 5, '进度百分比应很小：' + lv.pct);
  Store.deleteTicket(longTicket.id);

  const longDlt = Store.saveTicket({
    name: '大乐透长期', game: 'dlt', main: dD.main, sub: dD.sub,
    additional: true, multiple: 1, startIssue: all.dlt.list[5].issue, periods: 500
  });
  const ld = Store.decorate(longDlt, all.dlt.list);
  eq(ld.periods, 500, '大乐透 500 期也应原样保存');
  ok(ld.remaining > 400, '大乐透剩余期数应按日历算：' + ld.remaining);
  Store.deleteTicket(longDlt.id);

  const repLong = remind.buildReport({ email: 'x@qq.com', tickets: [
    { id: 'c', game: 'ssq', name: '长期', main: dS.main, sub: dS.sub, multiple: 1,
      startIssue: all.ssq.list[3].issue, periods: 200 }
  ] }, 'ssq', all.ssq.list);
  ok(!!repLong && repLong.renew === false, '剩 196 期时不应催续投');
  ok(repLong.text.indexOf('200') > -1, '邮件正文应体现总期数 200');

  console.log(`\n=== 网页版冒烟测试：通过 ${pass} / 失败 ${fail} ===`);
  if (fail) process.exit(1);
})().catch(e => { console.error('运行异常', e); process.exit(1); });
