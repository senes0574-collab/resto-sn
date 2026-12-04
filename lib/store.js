'use strict';
/**
 * Couche de stockage.
 *  - Sur Vercel (ou si KV_REST_API_URL / UPSTASH_REDIS_REST_URL sont définies) : Redis via l'API REST d'Upstash.
 *  - En local sans Redis : mémoire + sauvegarde dans data/db.json.
 * Toutes les valeurs sont stockées en JSON (chaînes), comme dans Redis.
 */
const fs = require('fs');
const path = require('path');

const URL_ = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const USE_REDIS = !!(URL_ && TOKEN);
const needsRedis = !!process.env.VERCEL && !USE_REDIS;

const J = (v) => JSON.stringify(v);
const P = (v) => (v == null ? null : JSON.parse(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function redisStore() {
  async function cmd(...a) {
    const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: J(a) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || 'Redis ' + r.status);
    return j.result;
  }
  const pairs = (r) => {
    const o = {};
    if (Array.isArray(r)) for (let i = 0; i < r.length; i += 2) o[r[i]] = P(r[i + 1]);
    else if (r) for (const k of Object.keys(r)) o[k] = P(r[k]);
    return o;
  };
  return {
    kind: 'redis',
    get: async (k) => P(await cmd('GET', k)),
    set: async (k, v, ex) => { await (ex ? cmd('SET', k, J(v), 'EX', ex) : cmd('SET', k, J(v))); },
    setnx: async (k, v, ex) => (await cmd('SET', k, J(v), 'NX', 'EX', ex)) === 'OK',
    del: (k) => cmd('DEL', k),
    hget: async (h, id) => P(await cmd('HGET', h, id)),
    hset: async (h, id, v) => { await cmd('HSET', h, id, J(v)); },
    hdel: async (h, id) => { await cmd('HDEL', h, id); },
    hall: async (h) => pairs(await cmd('HGETALL', h)),
    incr: (k) => cmd('INCR', k),
    expire: (k, s) => cmd('EXPIRE', k, s),
  };
}

function memoryStore() {
  const file = process.env.VERCEL ? null : path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'db.json');
  let d = { kv: {}, h: {} };
  if (file) {
    try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const dump = () => { try { fs.writeFileSync(file + '.tmp', J(d)); fs.renameSync(file + '.tmp', file); } catch (e) { console.error('Sauvegarde impossible:', e.message); } };
    let t = null;
    store_save = () => { if (!t) t = setTimeout(() => { t = null; dump(); }, 500); };
    process.on('exit', dump);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  }
  const live = (k) => { const e = d.kv[k]; if (!e) return null; if (e.exp && e.exp < Date.now()) { delete d.kv[k]; return null; } return e; };
  const H = (h) => d.h[h] || (d.h[h] = {});
  return {
    kind: 'memory',
    get: async (k) => P(live(k)?.v),
    set: async (k, v, ex) => { d.kv[k] = { v: J(v), exp: ex ? Date.now() + ex * 1000 : 0 }; store_save(); },
    setnx: async (k, v, ex) => { if (live(k)) return false; d.kv[k] = { v: J(v), exp: ex ? Date.now() + ex * 1000 : 0 }; store_save(); return true; },
    del: async (k) => { delete d.kv[k]; store_save(); },
    hget: async (h, id) => P(H(h)[id]),
    hset: async (h, id, v) => { H(h)[id] = J(v); store_save(); },
    hdel: async (h, id) => { delete H(h)[id]; store_save(); },
    hall: async (h) => { const o = {}; for (const [k, v] of Object.entries(H(h))) o[k] = P(v); return o; },
    incr: async (k) => { const e = live(k); const n = (e ? Number(P(e.v)) : 0) + 1; d.kv[k] = { v: J(n), exp: e ? e.exp : 0 }; store_save(); return n; },
    expire: async (k, s) => { const e = live(k); if (e) { e.exp = Date.now() + s * 1000; store_save(); } },
  };
}
let store_save = () => {};

const store = USE_REDIS ? redisStore() : memoryStore();
store.needsRedis = needsRedis;

/** Verrou court pour éviter que deux requêtes modifient la même commande en même temps. */
store.withLock = async (key, fn) => {
  const k = 'lock:' + key;
  let ok = false;
  for (let i = 0; i < 30; i++) { if (await store.setnx(k, 1, 10)) { ok = true; break; } await sleep(100); }
  if (!ok) throw Object.assign(new Error('Serveur occupé, réessayez dans un instant.'), { status: 503 });
  try { return await fn(); } finally { await store.del(k).catch(() => {}); }
};

module.exports = store;
