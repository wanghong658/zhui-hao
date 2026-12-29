/* ============================================================================
 * 追号对奖 · 本地服务（零依赖，只要装了 Node）
 *   作用：1) 提供网页  2) 代理官方开奖接口（浏览器直连会被跨域拦截）
 *        3) 本地调试邮件订阅与定时对奖（可选）
 *   启动：node server.js   →  浏览器打开 http://localhost:8080
 *   手机同 WiFi：http://<电脑局域网IP>:8080
 * ========================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');

/* 本机调试用：读项目根目录的 .env.local（线上没有这个文件，靠平台环境变量） */
(function loadLocalEnv() {
  try {
    const p = path.join(__dirname, '.env.local');
    if (!fs.existsSync(p)) return;
    fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!m || process.env[m[1]]) return;
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    });
  } catch (e) { /* 忽略 */ }
})();

const { fetchRaw } = require('./lib/draws.js');

const subscribeHandler = require('./api/subscribe.js');
const cronHandler = require('./api/cron/remind.js');

const PORT = Number(process.env.PORT) || 8080;
const WEB = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/* --------------------------- 开奖代理 --------------------------- */
async function handleDraws(req, res, u) {
  const game = u.searchParams.get('game') === 'dlt' ? 'dlt' : 'ssq';
  try {
    const list = await fetchRaw(game);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({ ok: true, game, list, fetchedAt: Date.now() }));
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, message: String(e && e.message) }));
  }
}

/* --------------------------- 静态文件 --------------------------- */
const BLOCK = /(^|[\\/])(lib|api|test|node_modules|\.data|\.git)([\\/]|$)/;

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (/\/$/.test(rel)) rel += 'index.html';   // 目录默认找 index.html（和 GitHub Pages 一致）
  const filePath = path.join(WEB, path.normalize(rel));

  if (!filePath.startsWith(WEB)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  // 不把源码 / 数据目录暴露成可下载文件
  if (BLOCK.test(rel) || /^((\.env[^\\/]*|server\.js|package\.json)|vercel\.json|使用说明\.md)$/.test(rel.replace(/^\//, ''))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 不对外提供');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 找不到 ' + rel);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const isSw = /(^|[\\/])sw\.js$/.test(rel);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // Service Worker 必须不缓存，否则更新推不下去
      'Cache-Control': isSw ? 'no-store' : 'no-cache'
    });
    res.end(data);
  });
}

/* --------------------------- 启动 --------------------------- */
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = u.pathname;

  if (p === '/api/draws') return handleDraws(req, res, u);
  if (p === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, ts: Date.now() }));
  }
  if (p === '/api/subscribe') {
    req.query = Object.fromEntries(u.searchParams.entries());
    return subscribeHandler(req, res);
  }
  if (p === '/api/cron/remind') {
    req.query = Object.fromEntries(u.searchParams.entries());
    return cronHandler(req, res);
  }

  serveStatic(req, res, p);
});

server.listen(PORT, () => {
  const nets = os.networkInterfaces();
  const lan = [];
  Object.keys(nets).forEach(k => {
    (nets[k] || []).forEach(n => {
      if (n.family === 'IPv4' && !n.internal) lan.push(n.address);
    });
  });
  console.log('');
  console.log('  追号对奖 已启动');
  console.log('  --------------------------------------------------');
  console.log('  本机访问： http://localhost:' + PORT);
  lan.forEach(ip => console.log('  手机访问： http://' + ip + ':' + PORT + '   (需同一 WiFi)'));
  console.log('  --------------------------------------------------');
  console.log('  邮件提醒：在「设置 → 开奖邮件提醒」里填写邮箱');
  console.log('  手动试跑： http://localhost:' + PORT + '/api/cron/remind?dry=1');
  console.log('  按 Ctrl+C 停止');
  console.log('');
});
