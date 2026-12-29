/* ============================================================================
 * GitHub Action 每天跑这一个脚本（相当于「云端定时任务」）
 *
 * 做三件事：
 *   1. 拉两个玩法的官方最新开奖，写进 data/draws-*.json（网页靠这个文件查奖）
 *   2. 用 SUBS_JSON 里的邮箱和追号对奖
 *   3. 新一期有结果就发邮件，并把「已通知到第几期」记进 state.json
 *
 * 环境变量：
 *   SUBS_JSON  {"email":"...","tickets":[...]}      （仓库 Secret）
 *   SMTP_USER  你的 QQ 邮箱
 *   SMTP_PASS  QQ 邮箱 SMTP 授权码
 *   INPUT_MODE = test 时只发一封测试邮件（手动触发用）
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const { fetchRaw } = require('../lib/draws.js');
const remind = require('../lib/remind.js');
const mail = require('../lib/mail.js');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(ROOT, 'state.json');
const GAMES = ['ssq', 'dlt'];

function log() {
  console.log.apply(console, arguments);
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function writeJSON(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

/* 官方接口偶尔抖一下，重试三次 */
async function fetchWithRetry(game) {
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    try {
      const list = await fetchRaw(game);
      if (list && list.length) return list;
    } catch (e) {
      lastErr = e;
      log(`  ${game} 第 ${i + 1} 次取数失败：${e && e.message}`);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
  throw lastErr || new Error(game + ' 取数为空');
}

async function main() {
  if (!mail.ready()) {
    log('✗ 邮件通道没配好：' + mail.why());
    log('  需要仓库 Secrets 里的 SMTP_USER / SMTP_PASS（QQ 邮箱要用授权码）');
  }

  /* ---------- 1. 取开奖并写快照 ---------- */
  const lists = {};
  let snapshotChanged = false;

  for (const game of GAMES) {
    try {
      const list = await fetchWithRetry(game);
      lists[game] = list;
      const file = path.join(DATA_DIR, `draws-${game}.json`);
      const old = readJSON(file, null);
      const oldIssue = old && old.list && old.list[0] ? old.list[0].issue : '';
      if (!oldIssue || String(old.list[0].issue) !== String(list[0].issue) || old.list.length !== list.length) {
        writeJSON(file, { ok: true, game, list, fetchedAt: new Date().toISOString(), source: list.source === '500' ? '500.com 历史开奖（官方接口对境外 IP 受限时的备用通道）' : '中国福彩/体彩官方发布' });
        snapshotChanged = true;
      }
      log(`✓ ${game} 最新 ${list[0].issue}（${list[0].date}）号码 ${list[0].main.join(' ')} + ${list[0].sub.join(' ')}`);
    } catch (e) {
      log(`✗ ${game} 取开奖失败：${e && e.message}（保留旧快照）`);
    }
  }

  /* ---------- 2. 读订阅配置 ---------- */
  let sub = null;
  const raw = (process.env.SUBS_JSON || '').trim();
  if (!raw) {
    log('· 没有配置 SUBS_JSON，跳过邮件（只更新网页用的开奖快照）');
  } else {
    try {
      sub = JSON.parse(raw);
      if (!sub.email || !Array.isArray(sub.tickets) || !sub.tickets.length) {
        log('✗ SUBS_JSON 里缺 email 或 tickets，跳过邮件');
        sub = null;
      }
    } catch (e) {
      log('✗ SUBS_JSON 不是合法 JSON：' + e.message);
    }
  }

  if (!sub) {
    log(snapshotChanged ? '· 快照已更新，请提交' : '· 无变化');
    return;
  }

  /* ---------- 3. 手动触发：只发一封测试邮件 ---------- */
  if (String(process.env.INPUT_MODE || '') === 'test') {
    const game = lists.ssq ? 'ssq' : (lists.dlt ? 'dlt' : '');
    const list = game ? lists[game] : [];
    const rep = list.length ? remind.buildReport(sub, game, list) : null;
    const r = rep
      ? await mail.send({ to: sub.email, subject: '【追号对奖】手动测试 ' + rep.subject.replace('【追号对奖】', ''), html: rep.html, text: rep.text })
      : await remind.sendWelcome(sub.email, sub.tickets);
    log(r.ok ? '✓ 测试邮件已发到 ' + sub.email : '✗ 发送失败：' + r.reason);
    return;
  }

  /* ---------- 4. 正式对奖 + 发信 ---------- */
  const state = readJSON(STATE_FILE, {});
  let stateChanged = false;

  for (const game of Object.keys(lists)) {
    const list = lists[game];
    const latest = String(list[0].issue);
    if (String(state[game] || '') === latest) {
      log(`· ${game} 第 ${latest} 期已经通知过，跳过`);
      continue;
    }
    const report = remind.buildReport(sub, game, list);
    if (!report) {
      log(`· ${game} 没有在这期范围内的追号，跳过`);
      state[game] = latest;
      stateChanged = true;
      continue;
    }
    const r = await mail.send({ to: sub.email, subject: report.subject, html: report.html, text: report.text });
    if (r.ok) {
      log(`✓ 已发送：${report.subject}`);
      state[game] = latest;
      stateChanged = true;
    } else {
      log(`✗ 发送失败（${game}）：${r.reason}`);
    }
  }

  if (stateChanged) writeJSON(STATE_FILE, state);
  log(snapshotChanged ? '· 快照有更新' : '· 快照无变化');
}

main().catch(e => {
  console.error('运行异常：', e);
  process.exit(1);
});
