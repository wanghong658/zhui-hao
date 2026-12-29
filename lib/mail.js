/* ============================================================================
 * 邮件发送（走你自己的邮箱 SMTP，默认适配 QQ 邮箱）
 *
 * 需要的环境变量：
 *   SMTP_USER   你的 QQ 邮箱完整地址，如 123456@qq.com
 *   SMTP_PASS   QQ 邮箱的「SMTP 授权码」（不是 QQ 登录密码！）
 * 可选：
 *   SMTP_HOST   默认按邮箱后缀推断（qq.com → smtp.qq.com，163 → smtp.163.com …）
 *   SMTP_PORT   默认 465（SSL）
 *   MAIL_TO     收件人，默认就是 SMTP_USER 自己
 * ========================================================================== */
let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch (e) { /* 未安装依赖时降级为预览模式 */ }

const HOSTS = {
  'qq.com': 'smtp.qq.com',
  'vip.qq.com': 'smtp.qq.com',
  'foxmail.com': 'smtp.qq.com',
  '163.com': 'smtp.163.com',
  '126.com': 'smtp.126.com',
  'yeah.net': 'smtp.yeah.net',
  'sina.com': 'smtp.sina.com',
  'aliyun.com': 'smtp.aliyun.com',
  '139.com': 'smtp.139.com',
  'gmail.com': 'smtp.gmail.com',
  'outlook.com': 'smtp.office365.com',
  'hotmail.com': 'smtp.office365.com'
};

function config() {
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();
  const domain = user.split('@')[1] || '';
  const host = (process.env.SMTP_HOST || HOSTS[domain] || '').trim();
  const port = Number(process.env.SMTP_PORT) || 465;
  return {
    user, pass, host, port,
    secure: port === 465,
    to: (process.env.MAIL_TO || user).trim()
  };
}

/* 邮件通道是否配置好 */
function ready() {
  const c = config();
  return !!(nodemailer && c.user && c.pass && c.host);
}

function why() {
  const c = config();
  if (!nodemailer) return '服务端缺少 nodemailer 依赖（在项目目录执行 npm install）';
  if (!c.user || !c.pass) return '还没配置邮箱：需要设置 SMTP_USER 与 SMTP_PASS 环境变量';
  if (!c.host) return '无法推断 SMTP 服务器，请显式设置 SMTP_HOST';
  return '';
}

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  const c = config();
  transporter = nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: { user: c.user, pass: c.pass },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 20000
  });
  return transporter;
}

/**
 * 发一封邮件。未配置时进入「预览模式」：不真发，只把内容回传给调用方。
 * @returns {Promise<{ok:boolean,dryRun?:boolean,to?:string,reason?:string,messageId?:string,subject?:string,html?:string}>}
 */
async function send({ to, subject, html, text }) {
  if (!ready()) {
    return { ok: false, dryRun: true, reason: why(), subject: subject, html: html };
  }
  const c = config();
  const target = to || c.to;
  try {
    const info = await getTransporter().sendMail({
      from: '追号对奖 <' + c.user + '>',
      to: target,
      subject: subject,
      text: text,
      html: html
    });
    return { ok: true, to: target, messageId: info.messageId, subject: subject };
  } catch (e) {
    return { ok: false, to: target, reason: '发送失败：' + String(e && e.message) };
  }
}

module.exports = { send, ready, why, config };
