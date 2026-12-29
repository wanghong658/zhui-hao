/* ============================================================================
 * 自动对奖 + 邮件提醒（云端定时任务调这里）
 *
 * 逻辑：
 *   1. 读出所有订阅（邮箱 + 追号）
 *   2. 只拉订阅里出现过的玩法的最新开奖
 *   3. 对每一注算这期中了没；只要有新一期开出来就给这个邮箱发一封信
 *   4. 记下已经通知到哪一期，避免重复发
 * 对奖口径与网页版完全一致（同一份 js/lottery.js 内核，含复式）
 * ========================================================================== */
const L = require('../js/lottery.js');
const { fetchRaw } = require('./draws.js');
const kv = require('./kv.js');
const mail = require('./mail.js');

const GAME_LABEL = { ssq: '双色球', dlt: '大乐透' };
const RENEW_ALERT = 3;   // 剩余期数 ≤ 3 就开始催续投

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function money(n) { return Number(n || 0).toLocaleString('zh-CN'); }

function appUrl() {
  let u = (process.env.APP_URL || '').trim();
  if (!u && process.env.VERCEL_PROJECT_PRODUCTION_URL) u = 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!u && process.env.VERCEL_URL) u = 'https://' + process.env.VERCEL_URL;
  // GitHub Actions 里能从 GITHUB_REPOSITORY（owner/repo）直接推出 Pages 地址
  if (!u && process.env.GITHUB_REPOSITORY && process.env.GITHUB_REPOSITORY.indexOf('/') > 0) {
    const parts = process.env.GITHUB_REPOSITORY.split('/');
    u = 'https://' + parts[0].toLowerCase() + '.github.io/' + parts[1] + '/';
  }
  if (!u) u = 'http://localhost:8080';
  return u.replace(/\/+$/, '');
}

function chipsHtml(nums, red) {
  const bg = red ? '#E43730' : '#4B8CF5';
  return (nums || []).map(n =>
    '<span style="display:inline-block;width:26px;height:26px;line-height:26px;text-align:center;' +
    'border-radius:50%;background:' + bg + ';color:#fff;font-size:13px;font-weight:700;' +
    'font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;margin:0 4px 4px 0">' +
    pad2(n) + '</span>'
  ).join('');
}

function ticketLineHtml(tk, rec) {
  const game = tk.game;
  const isMulti = (L.betCount(tk) || 1) > 1;
  const meta = [];
  meta.push(isMulti ? '复式 ' + L.betCount(tk) + ' 注' : '单式 1 注');
  if (tk.game === 'dlt' && tk.additional) meta.push('追加');
  if (tk.multiple > 1) meta.push(tk.multiple + ' 倍');
  meta.push('每期 ' + L.betCost(tk) + ' 元');

  const nameLine =
    '<div style="font-size:15px;font-weight:700;color:#1A2030;margin:0 0 6px">' +
    escapeHtml(tk.name || '我的追号') +
    '<span style="font-weight:400;color:#8891A4;font-size:12px;margin-left:8px">' + meta.join(' · ') + '</span></div>';

  const numsLine =
    '<div style="margin:0 0 8px">' + chipsHtml(tk.main, true) +
    '<span style="display:inline-block;width:8px"></span>' + chipsHtml(tk.sub, false) + '</div>';

  let resultLine;
  if (!rec) {
    resultLine = '<div style="font-size:13px;color:#8891A4">这一注还没到开奖范围（起始期 ' +
      escapeHtml(tk.startIssue) + '）</div>';
  } else if (rec.isWin) {
    resultLine =
      '<div style="font-size:14px;color:#1D7A46;font-weight:700">中了 ' + rec.levelName +
      (rec.levelText ? '（' + rec.levelText + '）' : '') +
      ' 共 ' + money(rec.amount) + ' 元</div>';
  } else {
    resultLine = '<div style="font-size:14px;color:#8891A4">本期未中奖</div>';
  }

  return '<div style="border:1px solid #E6E9F0;border-radius:12px;padding:14px;margin:0 0 10px;background:#fff">' +
    nameLine + numsLine + resultLine + '</div>';
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 为一封邮件算出「这期该说些什么」
 * @returns {{game,issue,draw,subject,html,text,wins,covered,renew,expired}|null}
 *          没有任何在范围内的追号时返回 null
 */
function buildReport(doc, game, list) {
  const latest = list[0];
  if (!latest) return null;

  const tickets = (doc.tickets || []).filter(t => t.game === game);
  if (!tickets.length) return null;

  const rows = [];
  let wins = 0;
  let winAmount = 0;
  let minRemain = null;
  let expiredCount = 0;

  tickets.forEach(tk => {
    const s = L.summarize(tk, list);
    const rec = s.latest && String(s.latest.issue) === String(latest.issue) ? s.latest : null;
    if (!rec) return;
    rows.push({ tk, rec, s });
    if (rec.isWin) { wins++; winAmount += rec.amount; }
    if (s.expired) expiredCount++;
    else if (minRemain === null || s.remaining < minRemain) minRemain = s.remaining;
  });

  if (!rows.length) return null;

  const prize = (latest.prizes || {})[1] || {};
  const pool = latest.pool ? (latest.pool / 1e8).toFixed(2) + ' 亿元' : '';

  const renew = (minRemain !== null && minRemain <= RENEW_ALERT) || expiredCount > 0;

  const head = '<div style="font-size:20px;font-weight:800;color:#0F1420;margin:0 0 4px">' +
    GAME_LABEL[game] + ' 第 ' + escapeHtml(latest.issue) + ' 期</div>' +
    '<div style="font-size:13px;color:#8891A4;margin:0 0 14px">开奖日期 ' +
    escapeHtml(latest.date || '') + '</div>' +
    '<div style="margin:0 0 10px">' + chipsHtml(latest.main, true) +
    '<span style="display:inline-block;width:8px"></span>' + chipsHtml(latest.sub, false) + '</div>' +
    '<div style="font-size:13px;color:#6B7488;margin:0 0 18px">' +
    (prize.amount ? '一等奖单注 ' + money(prize.amount) + ' 元' : '') +
    (prize.amount && pool ? ' · ' : '') + (pool ? '奖池 ' + pool : '') + '</div>';

  const body = rows.map(r => ticketLineHtml(r.tk, r.rec)).join('');

  let totals = '';
  rows.forEach(r => {
    const label = escapeHtml(r.tk.name || '我的追号');
    totals += '<div style="font-size:12px;color:#6B7488;line-height:1.9">' + label + '：已开 ' +
      r.s.checkedCount + '/' + (r.s.periods || r.s.total || 0) + ' 期，投入 ' + money(r.s.cost) + ' 元，中奖 ' + money(r.s.win) +
      ' 元，剩余 ' + r.s.remaining + ' 期' +
      (r.s.endDate ? '（到 ' + escapeHtml(r.s.endDate) + '）' : '') +
      (r.s.expired ? ' <b style="color:#E43730">已到期</b>' : '') + '</div>';
  });

  let alert = '';
  if (renew) {
    const txt = expiredCount && minRemain === null
      ? '这注已经到期了，想接着追就要去投注站重新打一张。'
      : '还剩 ' + minRemain + ' 期' + (expiredCount ? '（另有 ' + expiredCount + ' 注已到期）' : '') +
        '，记得去投注站把这注续上，别断了。';
    alert = '<div style="border-left:4px solid #F5B23C;background:#FFF8E8;padding:12px 14px;' +
      'border-radius:8px;font-size:14px;color:#6B4A00;margin:16px 0 0">' + txt + '</div>';
  }

  const url = appUrl();
  const foot = '<div style="margin:20px 0 0"><a href="' + url + '" style="display:inline-block;' +
    'background:#E43730;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;' +
    'font-size:14px;font-weight:700">打开网页看完整记录</a></div>' +
    '<div style="font-size:12px;color:#6B7280;line-height:1.8;margin:10px 0 0;word-break:break-all">' +
    '如果按钮点不开，手动复制这个地址到浏览器打开：<br>' +
    '<span style="color:#1A2030">' + url + '</span></div>' +
    '<div style="font-size:11px;color:#A0A8B8;line-height:1.8;margin:18px 0 0">' +
    '本邮件由「追号对奖」自动发送 · 数据来自福彩/体彩官方公开发布<br>' +
    '理性购彩，未满 18 周岁不得购买彩票 · 本工具不售彩、不代购、不预测号码</div>';

  const html = '<div style="background:#F4F6FA;padding:24px 12px;font-family:-apple-system,' +
    'BlinkMacSystemFont,\'Segoe UI\',Helvetica,Arial,\'PingFang SC\',\'Microsoft YaHei\',sans-serif">' +
    '<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:22px">' +
    head + body +
    '<div style="border-top:1px solid #EEF1F6;margin:6px 0 12px"></div>' +
    '<div style="font-size:13px;font-weight:700;color:#1A2030;margin:0 0 6px">累计</div>' +
    totals + alert + foot + '</div></div>';

  // 纯文本版（老邮件客户端/短信网关用）
  let text = GAME_LABEL[game] + ' 第 ' + latest.issue + ' 期（' + (latest.date || '') + '）\n' +
    '开奖号码：' + L.formatNums(latest.main) + ' + ' + L.formatNums(latest.sub) + '\n\n';
  rows.forEach(r => {
    text += '· ' + (r.tk.name || '我的追号') + '  ' + L.formatNums(r.tk.main) + ' + ' + L.formatNums(r.tk.sub) + '\n';
    text += r.rec.isWin
      ? '  中了 ' + r.rec.levelName + (r.rec.levelText ? '（' + r.rec.levelText + '）' : '') + ' 共 ' + money(r.rec.amount) + ' 元\n'
      : '  本期未中奖\n';
    text += '  已开 ' + r.s.checkedCount + '/' + (r.s.periods || r.s.total || 0) + ' 期，投入 ' + money(r.s.cost) + ' 元，中奖 ' + money(r.s.win) +
      ' 元，剩余 ' + r.s.remaining + ' 期' + (r.s.expired ? '（已到期）' : '') + '\n';
  });
  if (renew) text += '\n还剩 ' + (minRemain === null ? 0 : minRemain) + ' 期，记得去投注站续上。\n';
  text += '\n' + url;

  let subject;
  if (wins) {
    subject = '【追号对奖】' + GAME_LABEL[game] + ' ' + latest.issue + ' 中奖 ' + money(winAmount) + ' 元';
    if (renew) subject += ' · 记得续投';
  } else {
    subject = '【追号对奖】' + GAME_LABEL[game] + ' ' + latest.issue + ' 未中奖';
    if (renew) subject += ' · 还剩 ' + (minRemain === null ? 0 : minRemain) + ' 期记得续投';
  }

  return { game, issue: latest.issue, subject, html, text, wins, winAmount, rows, renew, minRemain, expiredCount };
}

/**
 * 跑一轮：对所有订阅检查最新开奖并（可选）发邮件
 * @param {{dryRun?:boolean, onlyEmail?:string, force?:boolean}} opts
 */
async function runCheck(opts) {
  opts = opts || {};
  const started = Date.now();
  const out = { ok: true, storage: kv.kind(), mailReady: mail.ready(), sent: [], skipped: [], errors: [] };

  if (!mail.ready() && !opts.dryRun) {
    out.ok = false;
    out.errors.push('邮件通道未配置：' + mail.why());
    return out;
  }

  const all = await kv.readAll();
  let emails = Object.keys(all);
  if (opts.onlyEmail) emails = emails.filter(e => e === String(opts.onlyEmail).toLowerCase());
  if (!emails.length) {
    out.skipped.push('没有任何订阅');
    return out;
  }

  // 只拉订阅里真的用到的玩法
  const needGames = {};
  emails.forEach(e => (all[e].tickets || []).forEach(t => { needGames[t.game] = true; }));
  const lists = {};
  for (const g of Object.keys(needGames)) {
    try {
      lists[g] = await fetchRaw(g);
    } catch (e) {
      out.errors.push(g + ' 取开奖失败：' + String(e && e.message));
    }
  }

  for (const email of emails) {
    const doc = all[email];
    if (doc.remind === false) { out.skipped.push(email + ' 已关闭提醒'); continue; }
    const lastNotified = Object.assign({}, doc.lastNotified || {});
    let touched = false;

    for (const g of Object.keys(lists)) {
      const list = lists[g];
      const latestIssue = list[0] && String(list[0].issue);
      if (!latestIssue) continue;

      const lastIdx = L.issueIndex(g, lastNotified[g] || '');
      const newIdx = L.issueIndex(g, latestIssue);
      if (!opts.force && lastIdx >= newIdx) continue;   // 这一期已经通知过

      const report = buildReport(doc, g, list);
      if (!report) { out.skipped.push(email + ' ' + g + ' 无在范围内的追号'); continue; }

      if (opts.dryRun) {
        out.sent.push({
          email, game: g, issue: report.issue, dryRun: true,
          subject: report.subject, text: report.text
        });
      } else {
        const r = await mail.send({ to: email, subject: report.subject, html: report.html, text: report.text });
        if (r.ok) {
          out.sent.push({ email, game: g, issue: report.issue, subject: report.subject, messageId: r.messageId });
          lastNotified[g] = report.issue;
          touched = true;
        } else {
          out.errors.push(email + ' ' + g + ' 发送失败：' + r.reason);
        }
      }
    }

    if (touched) {
      doc.lastNotified = lastNotified;
      try { await kv.putSub(doc); } catch (e) { out.errors.push('回写通知状态失败：' + String(e && e.message)); }
    }
  }

  out.ms = Date.now() - started;
  return out;
}

/* 订阅时发一封「通道测试」邮件 */
async function sendWelcome(email, tickets) {
  const url = appUrl();
  const list = (tickets || []).map(t =>
    '<li style="margin:0 0 6px">' + GAME_LABEL[t.game] + ' ' + L.formatNums(t.main) + ' + ' +
    L.formatNums(t.sub) + (t.name ? '（' + escapeHtml(t.name) + '）' : '') + '</li>'
  ).join('');

  const html = '<div style="background:#F4F6FA;padding:24px 12px;font-family:-apple-system,\'Segoe UI\',Helvetica,Arial,\'PingFang SC\',sans-serif">' +
    '<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:22px">' +
    '<div style="font-size:20px;font-weight:800;color:#0F1420;margin:0 0 10px">提醒已开启 ✅</div>' +
    '<div style="font-size:14px;color:#4A5265;line-height:1.9">以后每期开奖后，我会自动对奖并把结果发到这个邮箱；' +
    '剩余期数少于 3 期时会提醒你去投注站续上。</div>' +
    '<div style="font-size:14px;color:#4A5265;margin:16px 0 6px">正在帮你盯的号：</div>' +
    '<ul style="font-size:14px;color:#1A2030;padding-left:20px;margin:0">' + (list || '<li>暂无追号</li>') + '</ul>' +
    '<div style="margin:20px 0 0"><a href="' + url + '" style="display:inline-block;background:#E43730;color:#fff;' +
    'text-decoration:none;padding:10px 18px;border-radius:10px;font-size:14px;font-weight:700">打开网页</a></div>' +
    '<div style="font-size:12px;color:#6B7280;margin:10px 0 0;word-break:break-all">' +
    '如果按钮点不开，手动复制这个地址到浏览器打开：<br><span style="color:#1A2030">' + url + '</span></div>' +
    '<div style="font-size:11px;color:#A0A8B8;margin:18px 0 0">理性购彩 · 未满 18 周岁不得购买彩票</div>' +
    '</div></div>';

  const text = '提醒已开启。以后每期开奖后会自动对奖并发到本邮箱。\n' + url;
  return mail.send({ to: email, subject: '【追号对奖】提醒已开启', html, text });
}

module.exports = { runCheck, buildReport, sendWelcome, appUrl, GAME_LABEL, RENEW_ALERT };
