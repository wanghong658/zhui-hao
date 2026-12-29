/* ============================================================================
 * 本地演练：不真发邮件，看看「开完奖会给邮箱发什么」
 *   运行： npm run remind
 *   用一份临时数据跑一遍真实开奖，把邮件标题和正文打印出来
 * ========================================================================== */
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-dry-'));
process.env.DATA_DIR = tmp;

const L = require('../js/lottery.js');
const kv = require('../lib/kv.js');
const remind = require('../lib/remind.js');

function latestIssueOf(game) {
  // 用真实历史里最近一期做起始期不合适（追号得从更早开始），这里直接从上游拿
  return null;
}

async function main() {
  // 造两个「正在追」的号：起始期取历史里能找到的较早一期
  const { fetchRaw } = require('../lib/draws.js');
  const ssq = await fetchRaw('ssq');
  const dlt = await fetchRaw('dlt');
  const ssqStart = ssq[Math.min(6, ssq.length - 1)].issue;
  const dltStart = dlt[Math.min(6, dlt.length - 1)].issue;

  const tickets = [
    {
      id: 't1', game: 'ssq', name: '守了半年的号',
      main: [2, 6, 17, 19, 24, 27, 30, 33], sub: [12],
      additional: false, multiple: 1, startIssue: ssqStart, periods: 12
    },
    {
      id: 't2', game: 'dlt', name: '大乐透复式',
      main: [1, 9, 15, 18, 23, 33], sub: [6, 7, 11],
      additional: true, multiple: 1, startIssue: dltStart, periods: 10
    }
  ];

  await kv.putSub({ email: 'demo@qq.com', remind: true, tickets });

  const out = await remind.runCheck({ dryRun: true });
  console.log('存储：' + out.storage + '   邮件通道：' + (out.mailReady ? '已配置' : '未配置（预览模式）'));
  console.log('演练结果：' + out.sent.length + ' 封待发，跳过 ' + out.skipped.length + ' 项');
  out.sent.forEach(s => {
    console.log('\n============================================================');
    console.log('收件人：' + s.email);
    console.log('标题：' + s.subject);
    console.log('------------------------------------------------------------');
    console.log(s.text);
  });
  if (out.errors.length) console.log('\n错误：', out.errors);

  // 断言：两注都属于「在范围内」，应该各有一封信
  let bad = 0;
  if (out.sent.length !== 2) { bad++; console.log('\n✗ 期望 2 封，实际 ' + out.sent.length); }
  out.sent.forEach(s => {
    if (!/【追号对奖】/.test(s.subject)) { bad++; console.log('✗ 标题格式不对：' + s.subject); }
    if (!/开奖号码/.test(s.text)) { bad++; console.log('✗ 正文缺少开奖号码'); }
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(bad === 0 ? '\n✓ 演练通过（共 ' + out.sent.length + ' 封）' : '\n✗ 有 ' + bad + ' 项不符合预期');
  process.exit(bad === 0 ? 0 : 1);
}

main().catch(e => { console.error('演练失败：', e); process.exit(1); });
