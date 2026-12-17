'use strict';
/**
 * Accès PostgreSQL (Supabase). Variable d'environnement : DATABASE_URL
 * (ou POSTGRES_URL, ajoutée par l'intégration Supabase de Vercel).
 * Sur Vercel, utilisez l'adresse « Transaction pooler » de Supabase (port 6543).
 */
const { Pool, types } = require('pg');
const SCHEMA = require('./schema');
const MIGRATE = require('./migrate');

types.setTypeParser(20, (v) => parseInt(v, 10)); // bigint -> number

const RAW = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '';
const configured = !!RAW;
let pool = null;

function getPool() {
  if (!pool) {
    const url = RAW.split('?')[0]; // on retire sslmode & co : le SSL est réglé ci-dessous
    const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(url);
    pool = new Pool({
      connectionString: url,
      ssl: local ? false : { rejectUnauthorized: false },
      max: process.env.VERCEL ? 3 : 10,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 8000,
    });
    pool.on('error', (e) => console.error('pg pool error:', e.message));
  }
  return pool;
}

const q = async (text, params) => (await getPool().query(text, params)).rows;

async function tx(fn) {
  const c = await getPool().connect();
  try {
    await c.query('begin');
    const out = await fn({ q: async (t, p) => (await c.query(t, p)).rows });
    await c.query('commit');
    return out;
  } catch (e) {
    try { await c.query('rollback'); } catch {}
    throw e;
  } finally { c.release(); }
}

let ready = null;
/** Crée les tables au premier démarrage (une seule fois, protégé contre les démarrages simultanés). */
function ensureSchema() {
  if (!ready) {
    ready = (async () => {
      await tx(async (c) => {
        await c.q('select pg_advisory_xact_lock(727272)');
        const [{ t }] = await c.q("select to_regclass('public.shops') as t");
        if (!t) await c.q(SCHEMA);
        const [{ ok }] = await c.q("select (exists(select 1 from information_schema.columns where table_schema = 'public' and table_name = 'shops' and column_name = 'sub_until') and to_regclass('public.payments') is not null) as ok");
        if (!ok) await c.q(MIGRATE);
      });
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

module.exports = { configured, q, tx, ensureSchema, getPool };
