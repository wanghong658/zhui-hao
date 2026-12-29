/* ============================================================================
 * GET /api/cron/remind     云端定时对奖 + 发提醒邮件
 *
 *   参数：
 *     key=xxx      当设置了 CRON_SECRET 环境变量时必填（Vercel Cron 会自动带 Authorization 头）
 *     dry=1        只演练不真发，返回每封信的标题和正文预览
 *     email=...    只处理某一个邮箱
 *     force=1      忽略「这期已通知过」，强制重发（调试用）
 *
 *   触发方式（任选）：
 *     - Vercel Cron（vercel.json 里已经配好，每天 21:40）
 *     - cron-job.org 之类的免费定时服务，每 10 分钟请求一次（更稳）
 * ========================================================================== */
const remind = require('../../lib/remind.js');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  const q = req.query || {};
  const secret = process.env.CRON_SECRET || '';
  if (secret) {
    const auth = String(req.headers.authorization || '');
    const okKey = String(q.key || '') === secret || auth === 'Bearer ' + secret;
    if (!okKey) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ ok: false, message: '缺少或错误的 key' }));
    }
  }

  try {
    const out = await remind.runCheck({
      dryRun: String(q.dry || '') === '1' || String(q.dry || '') === 'true',
      onlyEmail: q.email ? String(q.email) : '',
      force: String(q.force || '') === '1'
    });
    out.at = new Date().toISOString();
    res.statusCode = out.ok ? 200 : 500;
    res.end(JSON.stringify(out));
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, message: String(e && e.message) }));
  }
};
