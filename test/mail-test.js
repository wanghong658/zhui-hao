/* ============================================================================
 * 发一封测试邮件，验证 QQ 邮箱 SMTP 是否配好
 *
 *   方式一（推荐）：把邮箱和授权码写到项目根目录的 .env.local 里
 *     SMTP_USER=123456@qq.com
 *     SMTP_PASS=授权码
 *   然后直接跑： npm run mail-test
 *
 *   方式二：命令行临时给环境变量（PowerShell）
 *     $env:SMTP_USER="123456@qq.com"
 *     $env:SMTP_PASS="授权码"
 *     npm run mail-test
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

/* 读项目根目录的 .env.local（只是给人少敲几行，不是通用 dotenv） */
(function loadLocalEnv() {
  const p = path.join(__dirname, '..', '.env.local');
  if (!fs.existsSync(p)) return;
  fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) return;
    if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
})();

const mail = require('../lib/mail.js');

async function main() {
  if (!mail.ready()) {
    console.log('✗ 还没配好：' + mail.why());
    console.log('');
    console.log('请在命令行先设置环境变量（PowerShell 写法）：');
    console.log('  $env:SMTP_USER="123456@qq.com"');
    console.log('  $env:SMTP_PASS="QQ邮箱设置里生成的授权码"');
    console.log('  npm run mail-test');
    process.exit(1);
  }
  const c = mail.config();
  console.log('SMTP：' + c.host + ':' + c.port + '  发件人：' + c.user + '  收件人：' + c.to);
  const r = await mail.send({
    subject: '【追号对奖】测试邮件',
    text: '这是一封测试邮件。看到它就说明提醒通道已经通了。',
    html: '<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:15px;color:#1A2030">' +
      '<p style="font-size:18px;font-weight:800">测试邮件 ✅</p>' +
      '<p>看到这封邮件，说明「追号对奖」的提醒通道已经通了。</p>' +
      '<p style="color:#8891A4;font-size:12px">理性购彩 · 未满 18 周岁不得购买彩票</p></div>'
  });
  if (r.ok) {
    console.log('✓ 已发出：' + r.to + '  messageId=' + r.messageId);
  } else {
    console.log('✗ ' + r.reason);
    process.exit(1);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
