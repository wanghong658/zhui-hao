/* ============================================================================
 * POST /api/subscribe   订阅管理（存号 / 关闭 / 查询状态）
 *   body: { action: 'status' | 'save' | 'off', email, tickets: [...], test?: true }
 * 只存「邮箱 + 追号 + 已通知到第几期」，不存任何身份信息
 * ========================================================================== */
const kv = require('../lib/kv.js');
const mail = require('../lib/mail.js');
const remind = require('../lib/remind.js');

const L = require('../js/lottery.js');

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch (e) { return {}; }
  }
  return await new Promise(resolve => {
    let buf = '';
    req.on('data', c => { buf += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(buf || '{}')); } catch (e) { resolve({}); }
    });
  });
}

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function intList(v, max) {
  const arr = Array.isArray(v) ? v : String(v || '').split(/[,\s]+/);
  const out = [];
  arr.forEach(x => {
    const n = parseInt(x, 10);
    if (!isNaN(n) && n >= 1 && n <= max && out.indexOf(n) < 0) out.push(n);
  });
  return out.sort((a, b) => a - b);
}

/* 把前端传上来的追号洗干净，非法数据直接丢弃 */
function sanitizeTickets(tickets) {
  const out = [];
  (Array.isArray(tickets) ? tickets : []).slice(0, 80).forEach(t => {
    if (!t || (t.game !== 'ssq' && t.game !== 'dlt')) return;
    const g = L.GAMES[t.game];
    const main = intList(t.main, t.game === 'dlt' ? 35 : 33);
    const sub = intList(t.sub, t.game === 'dlt' ? 12 : 16);
    if (main.length < g.mainCount || sub.length < g.subCount) return;
    if ((L.betCount({ game: t.game, main, sub }) || 0) > L.MAX_BETS) return;
    const tk = {
      id: String(t.id || '').slice(0, 40) || ('tk' + Math.random().toString(36).slice(2)),
      game: t.game,
      name: String(t.name || '').slice(0, 20),
      main: main,
      sub: sub,
      additional: t.game === 'dlt' ? !!t.additional : false,
      multiple: Math.min(99, Math.max(1, parseInt(t.multiple, 10) || 1)),
      startIssue: String(t.startIssue || '').replace(/[^0-9]/g, '').slice(0, 8),
      periods: Math.min(999, Math.max(1, parseInt(t.periods, 10) || 1))
    };
    if (!tk.startIssue) return;
    out.push(tk);
  });
  return out;
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  try {
    let body = {};
    if (req.method === 'POST') body = await readBody(req);
    else body = Object.assign({}, req.query || {});

    const action = String(body.action || 'status');
    const email = String(body.email || '').trim().toLowerCase();

    const base = {
      ok: true,
      storage: kv.kind(),
      mailReady: mail.ready(),
      mailWhy: mail.ready() ? '' : mail.why()
    };

    if (action === 'status') {
      if (!EMAIL_RE.test(email)) return json(res, 200, Object.assign(base, { subscribed: false, reason: '邮箱格式不对' }));
      const sub = await kv.getSub(email);
      return json(res, 200, Object.assign(base, {
        subscribed: !!(sub && sub.remind !== false),
        tickets: sub ? (sub.tickets || []).length : 0,
        lastNotified: sub ? (sub.lastNotified || {}) : {}
      }));
    }

    if (action === 'off') {
      if (!EMAIL_RE.test(email)) return json(res, 400, { ok: false, message: '邮箱格式不对' });
      if (body.delete === true) await kv.delSub(email);
      else {
        const sub = await kv.getSub(email);
        if (sub) await kv.putSub(Object.assign({}, sub, { remind: false }));
      }
      return json(res, 200, Object.assign(base, { subscribed: false }));
    }

    if (action === 'save') {
      if (!EMAIL_RE.test(email)) return json(res, 400, { ok: false, message: '邮箱格式不对，请填写完整地址' });
      const tickets = sanitizeTickets(body.tickets);
      if (!tickets.length) return json(res, 400, { ok: false, message: '没有有效的追号可以保存' });
      if (kv.kind() === 'file' && process.env.VERCEL) {
        return json(res, 500, {
          ok: false,
          message: '云端还没有配置存储（Upstash Redis）。请先按说明在 Vercel 里创建存储后再试。'
        });
      }
      const before = await kv.getSub(email);
      const doc = await kv.putSub({ email, remind: true, tickets });
      let testResult = null;
      if (body.test !== false && mail.ready() && !before) {
        testResult = await remind.sendWelcome(email, tickets);
      }
      return json(res, 200, Object.assign(base, {
        subscribed: true,
        count: doc.tickets.length,
        test: testResult ? { ok: testResult.ok, reason: testResult.reason || '' } : null
      }));
    }

    return json(res, 400, { ok: false, message: '未知操作：' + action });
  } catch (e) {
    return json(res, 500, { ok: false, message: String(e && e.message) });
  }
};
