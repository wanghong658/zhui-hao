/* ============================================================================
 * 订阅账号的云端存储（只存「邮箱 + 追号号码 + 上次通知到的期号」）
 *
 * 优先用 Upstash Redis（Vercel 在 Storage 里一键创建，会自动注入环境变量）：
 *   KV_REST_API_URL / KV_REST_API_TOKEN
 *   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN
 * 没有配置时，退回本地文件 .data/subs.json（只在电脑上跑本地服务时有用）
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KEY = 'lt_subs';
const DIR = process.env.DATA_DIR || path.join(__dirname, '..', '.data');
const FILE = path.join(DIR, 'subs.json');

function kind() {
  if (KV_URL && KV_TOKEN) return 'kv';
  return 'file';
}

async function kvCmd(cmd) {
  const res = await fetch(KV_URL, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + KV_TOKEN,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(cmd)
  });
  if (!res.ok) throw new Error('存储服务返回 HTTP ' + res.status);
  const j = await res.json();
  if (j && j.error) throw new Error('存储服务错误：' + j.error);
  return j ? j.result : null;
}

function readFileAll() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}

function writeFileAll(obj) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(obj, null, 2), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

async function readAll() {
  if (kind() === 'kv') {
    const raw = await kvCmd(['GET', KEY]);
    if (!raw) return {};
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : {};
    } catch (e) {
      return {};
    }
  }
  return readFileAll();
}

async function writeAll(obj) {
  if (kind() === 'kv') {
    await kvCmd(['SET', KEY, JSON.stringify(obj)]);
    return true;
  }
  return writeFileAll(obj);
}

async function getSub(email) {
  const all = await readAll();
  return all[String(email).toLowerCase()] || null;
}

async function putSub(doc) {
  const all = await readAll();
  const k = String(doc.email).toLowerCase();
  const old = all[k] || {};
  all[k] = Object.assign({}, old, doc, {
    email: k,
    updatedAt: new Date().toISOString(),
    lastNotified: Object.assign({}, old.lastNotified || {}, doc.lastNotified || {})
  });
  await writeAll(all);
  return all[k];
}

async function delSub(email) {
  const all = await readAll();
  delete all[String(email).toLowerCase()];
  await writeAll(all);
  return true;
}

async function count() {
  const all = await readAll();
  return Object.keys(all).length;
}

module.exports = { kind, readAll, writeAll, getSub, putSub, delSub, count, FILE };
