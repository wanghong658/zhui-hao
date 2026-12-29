/* ============================================================================
 * Serverless 入口（Vercel / Netlify 等）：GET /api/draws?game=ssq|dlt
 * 部署后小程序/网页可以直接用公网地址访问，不用电脑一直开着
 * ========================================================================== */
const { fetchRaw } = require('../lib/draws.js');

module.exports = async function (req, res) {
  const game = (req.query && req.query.game) === 'dlt' ? 'dlt' : 'ssq';
  try {
    const list = await fetchRaw(game);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true, game, list, fetchedAt: Date.now() }));
  } catch (e) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, message: String(e && e.message) }));
  }
};
