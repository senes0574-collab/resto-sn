'use strict';
/**
 * Plateforme multi-boutiques : API Express (Vercel ou local) sur PostgreSQL (Supabase).
 *  - Un commerçant crée son compte + sa boutique (lien /s/<slug>) et l'administre seul.
 *  - Toutes les données portent un shop_id ; chaque requête est filtrée dessus.
 *  - Le suivi de livraison se fait par actualisation régulière (pas de WebSocket).
 */
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const PLAN = require('./plan');
const db = require('./db');
const { q, tx } = db;

/* ================= Utilitaires ================= */
const uid = () => crypto.randomBytes(6).toString('hex');
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() {
  const b = crypto.randomBytes(8);
  let c = '';
  for (let i = 0; i < 8; i++) c += CODE_ALPHABET[b[i] % CODE_ALPHABET.length];
  return c;
}
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const validLat = (v) => isNum(v) && v >= -90 && v <= 90;
const validLng = (v) => isNum(v) && v >= -180 && v <= 180;
const PHONE_RE = /^\+?[0-9 ]{8,16}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const URL_RE = /^(\/uploads\/[\w.-]+|https?:\/\/[^\s"'<>]+)$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const RESERVED = new Set(['admin', 'api', 's', 'suivi', 'livreur', 'plateforme', 'uploads', 'www', 'app', 'shop', 'boutique', 'login', 'register', 'static', 'public', 'assets', 'support', 'aide', 'help', 'test']);

class HE extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function hashPw(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pw), salt, 32).toString('hex') };
}
function checkPw(pw, salt, hash) {
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(String(pw), salt, 32), b = Buffer.from(hash, 'hex');
  return b.length === h.length && crypto.timingSafeEqual(h, b);
}
function distKm(a, b, c, d) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(c - a), dLng = rad(d - b);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const RL_MULT = Number(process.env.RATE_LIMIT_MULT) || 1; // uniquement pour les tests automatiques
async function limit(key, max, sec) {
  max *= RL_MULT;
  const now = Date.now();
  const r = await q(
    `insert into rate_limits(key, n, reset_at) values ($1, 1, $2)
     on conflict (key) do update set
       n = case when rate_limits.reset_at < $3 then 1 else rate_limits.n + 1 end,
       reset_at = case when rate_limits.reset_at < $3 then $2 else rate_limits.reset_at end
     returning n`, [key, now + sec * 1000, now]);
  if (Math.random() < 0.01) q('delete from rate_limits where reset_at < $1', [now]).catch(() => {});
  return r[0].n <= max;
}
const bump = (c, shopId) => c.q('update shops set rev = rev + 1 where id = $1', [shopId]);
const ipOf = (req) => req.ip || 'x';

/* ================= Boutiques : paramètres par défaut ================= */
function defaultSettings({ name, businessType, phone, city }) {
  return {
    name, businessType: businessType || 'Commerce', tagline: '', description: '',
    logo: '', heroImage: '', phone: phone || '', whatsapp: '', address: city || '', city: city || '',
    openHours: 'Tous les jours, 8h - 22h', primaryColor: '#5b3df5', currency: 'FCFA',
    deliveryFee: 1000, minOrder: 0, isOpen: true, listed: true, lat: 14.7167, lng: -17.4677,
    footer: '', paymentInfo: '', facebook: '', instagram: '', tiktok: '',
    paymentMethods: [{ name: 'Paiement à la livraison', cash: true }, { name: 'Wave', cash: false }, { name: 'Orange Money', cash: false }],
  };
}
const DEFAULT_CATS = ['Produits populaires', 'Autres produits'];

/* ================= Conversions ligne SQL -> objet API ================= */
const oRow = (r) => ({
  id: r.id, code: r.code, createdAt: r.created_at, type: r.type, name: r.name, phone: r.phone, address: r.address, note: r.note,
  payment: r.payment, items: r.items, subtotal: r.subtotal, fee: r.fee, total: r.total, lat: r.lat, lng: r.lng, status: r.status,
  driverId: r.driver_id, rejectReason: r.reject_reason, history: r.history,
  cLat: r.clat ?? null, cLng: r.clng ?? null,
});
const dRow = (r) => ({ id: r.id, shopId: r.shop_id, name: r.name, phone: r.phone, plate: r.plate, status: r.status, online: r.online, createdAt: r.created_at, pin: { salt: r.pin_salt, hash: r.pin_hash } });
const pRow = (r) => ({ id: r.id, categoryId: r.category_id, name: r.name, description: r.description, price: r.price, image: r.image, available: r.available, pos: r.pos });
const cRow = (r) => ({ id: r.id, name: r.name, order: r.ord });
const rRow = (r) => ({ id: r.id, name: r.name, rating: r.rating, comment: r.comment, status: r.status, verified: r.verified, createdAt: r.created_at });

const TERMINAL = ['delivered', 'rejected', 'cancelled'];
const ACTIVE = ['pending', 'accepted', 'preparing', 'ready', 'delivering'];
const ACTIVE_SQL = "('pending','accepted','preparing','ready','delivering')";
const DRIVER_VISIBLE = ['accepted', 'preparing', 'ready', 'delivering'];
const MAX_ACTIVE_PER_DRIVER = 3;
const pushStatus = (o, status, note) => { o.status = status; o.history.push({ s: status, at: Date.now(), note: note || '' }); };
const isDispatchable = (o) => o.type === 'delivery' && !o.driverId && ['accepted', 'preparing', 'ready'].includes(o.status);
const isCash = (s, o) => { const m = s.paymentMethods.find((x) => x.name === o.payment); return m ? !!m.cash : /livraison|esp[eè]ces|cash/i.test(o.payment); };
const custPos = (o) => {
  if (o.cLat != null && o.cLng != null) return { lat: o.cLat, lng: o.cLng };
  return validLat(o.lat) && validLng(o.lng) ? { lat: o.lat, lng: o.lng } : null;
};
const shopInfo = (s, slug) => ({ name: s.name, lat: s.lat, lng: s.lng, phone: s.phone, address: s.address, logo: s.logo, primaryColor: s.primaryColor, currency: s.currency, slug });

/* ---------- Vues ---------- */
function pubDriver(d, l) {
  return { id: d.id, name: d.name, phone: d.phone, plate: d.plate, status: d.status, online: !!d.online, lat: l ? l.lat : null, lng: l ? l.lng : null, lastSeen: l ? l.ts : null, createdAt: d.createdAt };
}
function adminOrder(o, drivers, locs) {
  const d = o.driverId ? drivers[o.driverId] : null;
  const cp = custPos(o);
  const { cLat, cLng, ...rest } = o;
  return { ...rest, lat: cp ? cp.lat : null, lng: cp ? cp.lng : null, driver: d ? pubDriver(d, locs[d.id]) : null };
}
function drvOrder(o, s) {
  const cp = custPos(o);
  return {
    id: o.id, code: o.code, status: o.status, name: o.name, phone: o.phone, address: o.address, note: o.note, items: o.items,
    total: o.total, fee: o.fee, payment: o.payment, cash: isCash(s, o), createdAt: o.createdAt, lat: cp ? cp.lat : null, lng: cp ? cp.lng : null,
  };
}
function drvAvail(o, s) { // avant d'accepter : ni nom ni téléphone du client
  const hasPos = validLat(o.lat) && validLng(o.lng);
  return {
    id: o.id, code: o.code, status: o.status, address: o.address, itemCount: o.items.reduce((n, i) => n + i.qty, 0), total: o.total, fee: o.fee,
    payment: o.payment, cash: isCash(s, o), createdAt: o.createdAt, distKm: hasPos ? Math.round(distKm(s.lat, s.lng, o.lat, o.lng) * 10) / 10 : null,
  };
}

/* ================= App ================= */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self)');
  next();
});
const jsonSmall = express.json({ limit: '100kb' });
app.use((req, res, next) => (req.path === '/api/admin/upload' ? next() : jsonSmall(req, res, next)));

const dbReady = wrap(async (req, res, next) => {
  if (!db.configured) throw new HE(503, "Base de données non connectée : ajoutez la variable DATABASE_URL (voir README).");
  await db.ensureSchema();
  next();
});
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, dbReady);

/* ---------- Sessions & authentification ---------- */
async function newSession(role, subjectId, shopId) {
  const t = crypto.randomBytes(24).toString('hex');
  await q('insert into sessions(token_hash, role, subject_id, shop_id, expires_at) values ($1,$2,$3,$4,$5)', [sha(t), role, subjectId, shopId || null, Date.now() + 30 * 864e5]);
  if (Math.random() < 0.02) q('delete from sessions where expires_at < $1', [Date.now()]).catch(() => {});
  return t;
}
const auth = (role) => wrap(async (req, res, next) => {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const s = /^[a-f0-9]{48}$/.test(t) ? (await q('select * from sessions where token_hash = $1 and expires_at > $2', [sha(t), Date.now()]))[0] : null;
  if (!s || s.role !== role) throw new HE(401, 'Session expirée. Reconnectez-vous.');
  if (role === 'owner') {
    const r = (await q('select s.*, o.email from shops s join owners o on o.id = s.owner_id where s.owner_id = $1', [s.subject_id]))[0];
    if (!r) throw new HE(401, 'Session expirée. Reconnectez-vous.');
    if (r.status !== 'active') throw new HE(403, 'Votre boutique est suspendue. Contactez la plateforme.');
    req.shop = r; req.settings = r.settings;
    if (!(r.sub_until > Date.now()) && !req.originalUrl.startsWith('/api/admin/subscription')) throw new HE(402, 'Votre abonnement a expiré. Renouvelez-le pour réactiver votre boutique.');
  }
  if (role === 'driver') {
    const d = (await q('select d.*, s.slug, s.status as shop_status, s.sub_until, s.settings from drivers d join shops s on s.id = d.shop_id where d.id = $1', [s.subject_id]))[0];
    if (!d || d.status !== 'active' || d.shop_status !== 'active' || !(d.sub_until > Date.now())) throw new HE(403, "Compte non actif. Contactez l'administrateur de la boutique.");
    req.driver = dRow(d); req.shopId = d.shop_id; req.settings = d.settings; req.slug = d.slug;
  }
  next();
});
const OWNER = auth('owner'), DRIVER = auth('driver'), PLATFORM = auth('platform');

async function shopBySlug(slug) {
  const r = (await q('select id, slug, status, sub_until, settings, rev from shops where slug = $1', [String(slug || '').toLowerCase()]))[0];
  if (!r || r.status !== 'active' || !(r.sub_until > Date.now())) throw new HE(404, 'Boutique introuvable ou indisponible.');
  return r;
}

/* ================= Plateforme : annuaire, inscription, connexion ================= */
app.get('/api/shops', wrap(async (req, res) => {
  const rows = await q("select slug, settings from shops where status = 'active' and sub_until > $1 and coalesce((settings->>'listed')::boolean, true) order by created_at desc limit 200", [Date.now()]);
  res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
  res.json(rows.map((r) => ({ slug: r.slug, name: r.settings.name, businessType: r.settings.businessType, city: r.settings.city, tagline: r.settings.tagline, logo: r.settings.logo, primaryColor: r.settings.primaryColor, isOpen: r.settings.isOpen })));
}));

app.get('/api/slug-check', wrap(async (req, res) => {
  const slug = String(req.query.slug || '').toLowerCase();
  if (!SLUG_RE.test(slug)) return res.json({ available: false, reason: 'Utilisez 3 à 40 lettres minuscules, chiffres ou tirets.' });
  if (RESERVED.has(slug)) return res.json({ available: false, reason: 'Ce nom est réservé.' });
  const taken = (await q('select 1 from shops where slug = $1', [slug])).length > 0;
  res.json({ available: !taken, reason: taken ? 'Ce lien est déjà pris.' : '' });
}));

app.post('/api/auth/register', wrap(async (req, res) => {
  if (!(await limit('reg:' + ipOf(req), 6, 3600))) throw new HE(429, 'Trop de créations de compte. Réessayez plus tard.');
  const b = req.body || {};
  const email = str(b.email, 254).toLowerCase(), password = String(b.password || '');
  const shopName = str(b.shopName, 80), slug = str(b.slug, 40).toLowerCase();
  const phone = str(b.phone, 30), city = str(b.city, 60), businessType = str(b.businessType, 40);
  if (!EMAIL_RE.test(email)) throw new HE(400, 'Adresse e-mail invalide.');
  if (password.length < 8) throw new HE(400, 'Le mot de passe doit faire au moins 8 caractères.');
  if (!shopName) throw new HE(400, 'Le nom de la boutique est obligatoire.');
  if (!SLUG_RE.test(slug) || RESERVED.has(slug)) throw new HE(400, 'Lien de boutique invalide ou réservé.');
  if (phone && !PHONE_RE.test(phone)) throw new HE(400, 'Numéro de téléphone invalide.');
  const ownerId = uid(), shopId = uid(), pw = hashPw(password), now = Date.now();
  try {
    await tx(async (c) => {
      await c.q('insert into owners(id, email, pw_salt, pw_hash, name, created_at) values ($1,$2,$3,$4,$5,$6)', [ownerId, email, pw.salt, pw.hash, str(b.ownerName, 60), now]);
      await c.q('insert into shops(id, owner_id, slug, settings, created_at, sub_until, sub_plan) values ($1,$2,$3,$4,$5,$6,$7)', [shopId, ownerId, slug, JSON.stringify(defaultSettings({ name: shopName, businessType, phone, city })), now, now + PLAN.trialDays * PLAN.DAY, 'trial']);
      let i = 0;
      for (const name of DEFAULT_CATS) await c.q('insert into categories(id, shop_id, name, ord) values ($1,$2,$3,$4)', [uid(), shopId, name, ++i]);
    });
  } catch (e) {
    if (e.code === '23505') throw new HE(409, /owners/.test(e.constraint || e.detail || '') || /email/.test(e.detail || '') ? 'Un compte existe déjà avec cet e-mail.' : 'Ce lien de boutique est déjà pris.');
    throw e;
  }
  res.json({ token: await newSession('owner', ownerId, shopId), slug });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const email = str(req.body?.email, 254).toLowerCase();
  if (!(await limit('login:' + ipOf(req) + ':' + email, 8, 900))) throw new HE(429, 'Trop de tentatives. Patientez 15 minutes.');
  const o = (await q('select o.*, s.id as shop_id, s.slug, s.status from owners o join shops s on s.owner_id = o.id where o.email = $1', [email]))[0];
  if (!o || !checkPw(req.body?.password, o.pw_salt, o.pw_hash)) throw new HE(401, 'E-mail ou mot de passe incorrect.');
  if (o.status !== 'active') throw new HE(403, 'Votre boutique est suspendue. Contactez la plateforme.');
  res.json({ token: await newSession('owner', o.id, o.shop_id), slug: o.slug });
}));

/* ================= API publique d'une boutique ================= */
app.get('/api/s/:slug/public', wrap(async (req, res) => {
  const shop = await shopBySlug(req.params.slug);
  const [cats, prods, revs] = await Promise.all([
    q('select * from categories where shop_id = $1 order by ord', [shop.id]),
    q('select * from products where shop_id = $1 order by pos', [shop.id]),
    q("select * from reviews where shop_id = $1 and status = 'approved' order by created_at desc", [shop.id]),
  ]);
  const avg = revs.length ? revs.reduce((n, r) => n + r.rating, 0) / revs.length : 0;
  res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=30');
  res.json({
    slug: shop.slug, settings: shop.settings, categories: cats.map(cRow), products: prods.map(pRow),
    reviews: revs.slice(0, 30).map((r) => ({ name: r.name, rating: r.rating, comment: r.comment, createdAt: r.created_at, verified: r.verified })),
    rating: { avg: Math.round(avg * 10) / 10, count: revs.length },
  });
}));

app.post('/api/s/:slug/orders', wrap(async (req, res) => {
  if (!(await limit('order:' + ipOf(req), 10, 3600))) throw new HE(429, 'Trop de commandes. Réessayez plus tard.');
  const shop = await shopBySlug(req.params.slug), s = shop.settings;
  if (!s.isOpen) throw new HE(400, 'Nous sommes fermés pour le moment.');
  const b = req.body || {};
  const type = b.type === 'pickup' ? 'pickup' : 'delivery';
  const name = str(b.name, 60), phone = str(b.phone, 20), address = str(b.address, 200), note = str(b.note, 300);
  if (!name) throw new HE(400, 'Votre nom est obligatoire.');
  if (!PHONE_RE.test(phone)) throw new HE(400, 'Numéro de téléphone invalide.');
  if (type === 'delivery' && address.length < 3) throw new HE(400, "L'adresse de livraison est obligatoire.");
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40) throw new HE(400, 'Votre panier est vide.');
  const ids = [...new Set(b.items.map((i) => String(i?.id || '')))];
  const prods = Object.fromEntries((await q('select * from products where shop_id = $1 and id = any($2)', [shop.id, ids])).map((r) => [r.id, r]));
  const items = [];
  for (const it of b.items) {
    const p = prods[it?.id], qty = Math.floor(Number(it?.qty));
    if (!p || !p.available) throw new HE(400, "Un article du panier n'est plus disponible.");
    if (!(qty >= 1 && qty <= 50)) throw new HE(400, 'Quantité invalide.');
    const ex = items.find((x) => x.id === p.id);
    if (ex) ex.qty = Math.min(50, ex.qty + qty); else items.push({ id: p.id, name: p.name, price: p.price, qty });
  }
  const subtotal = items.reduce((n, i) => n + i.price * i.qty, 0);
  if (subtotal < s.minOrder) throw new HE(400, `Commande minimum : ${s.minOrder} ${s.currency}.`);
  const fee = type === 'delivery' ? s.deliveryFee : 0;
  const payment = s.paymentMethods.find((m) => m.name === b.payment)?.name || s.paymentMethods[0]?.name || 'Paiement à la livraison';
  const hasPos = type === 'delivery' && validLat(b.lat) && validLng(b.lng);
  const now = Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    try {
      await tx(async (c) => {
        await c.q(
          `insert into orders(id, shop_id, code, created_at, type, name, phone, address, note, payment, items, subtotal, fee, total, lat, lng, status, history)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending',$17)`,
          [uid(), shop.id, code, now, type, name, phone, address, note, payment, JSON.stringify(items), subtotal, fee, subtotal + fee, hasPos ? b.lat : null, hasPos ? b.lng : null, JSON.stringify([{ s: 'pending', at: now, note: '' }])]);
        await bump(c, shop.id);
      });
      return res.json({ code });
    } catch (e) { if (e.code !== '23505') throw e; }
  }
  throw new HE(500, 'Impossible de créer la commande. Réessayez.');
}));

app.post('/api/s/:slug/reviews', wrap(async (req, res) => {
  if (!(await limit('review:' + ipOf(req), 5, 3600))) throw new HE(429, "Trop d'avis envoyés. Réessayez plus tard.");
  const shop = await shopBySlug(req.params.slug), b = req.body || {};
  const name = str(b.name, 40), comment = str(b.comment, 500), rating = Math.round(Number(b.rating));
  if (!name || !comment) throw new HE(400, 'Nom et commentaire obligatoires.');
  if (!(rating >= 1 && rating <= 5)) throw new HE(400, 'Note invalide.');
  const o = b.code ? (await q('select status from orders where code = $1 and shop_id = $2', [String(b.code).toUpperCase(), shop.id]))[0] : null;
  await tx(async (c) => {
    await c.q('insert into reviews(id, shop_id, name, rating, comment, verified, created_at) values ($1,$2,$3,$4,$5,$6,$7)', [uid(), shop.id, name, rating, comment, !!(o && o.status === 'delivered'), Date.now()]);
    await bump(c, shop.id);
  });
  res.json({ ok: true });
}));

/* ================= Suivi de commande (par code) ================= */
const TRACK_SQL = `select o.*, s.slug, s.settings, d.name as dname, d.phone as dphone, d.plate as dplate,
    dl.lat as dlat, dl.lng as dlng, dl.ts as dts, ol.lat as clat, ol.lng as clng
  from orders o join shops s on s.id = o.shop_id
  left join drivers d on d.id = o.driver_id left join driver_loc dl on dl.driver_id = d.id left join order_loc ol on ol.order_id = o.id`;
async function trackRow(code) { return (await q(TRACK_SQL + ' where o.code = $1', [String(code || '').toUpperCase()]))[0]; }
function trackView(r) {
  const o = oRow(r), cp = custPos(o), showDriver = r.dname && DRIVER_VISIBLE.includes(o.status);
  return {
    code: o.code, type: o.type, status: o.status, items: o.items, subtotal: o.subtotal, fee: o.fee, total: o.total, payment: o.payment, address: o.address,
    createdAt: o.createdAt, history: o.history, rejectReason: o.rejectReason || '',
    driver: showDriver ? { name: r.dname, phone: r.dphone, plate: r.dplate, lat: r.dlat ?? null, lng: r.dlng ?? null, lastSeen: r.dts ?? null } : null,
    customer: cp, shop: shopInfo(r.settings, r.slug),
  };
}
app.get('/api/orders/:code', wrap(async (req, res) => {
  const r = await trackRow(req.params.code);
  if (!r) throw new HE(404, 'Commande introuvable. Vérifiez votre code.');
  res.json(trackView(r));
}));

/** Modifie une commande dans une transaction, ligne verrouillée. fn(o) peut lever une HE. */
function mutateOrder(shopId, id, fn) {
  return tx(async (c) => {
    const r = (await c.q('select * from orders where id = $1 and shop_id = $2 for update', [id, shopId]))[0];
    if (!r) throw new HE(404, 'Commande introuvable.');
    const o = oRow(r);
    const out = await fn(o, c);
    await c.q('update orders set status = $2, driver_id = $3, reject_reason = $4, history = $5 where id = $1', [o.id, o.status, o.driverId, o.rejectReason, JSON.stringify(o.history)]);
    await bump(c, shopId);
    return out === undefined ? o : out;
  });
}
app.post('/api/orders/:code/cancel', wrap(async (req, res) => {
  const r = await trackRow(req.params.code);
  if (!r) throw new HE(404, 'Commande introuvable.');
  await mutateOrder(r.shop_id, r.id, (o) => {
    if (o.status !== 'pending') throw new HE(400, "Cette commande est déjà en cours de traitement. Appelez-nous pour l'annuler.");
    pushStatus(o, 'cancelled', 'Annulée par le client');
  });
  res.json({ ok: true });
}));
app.post('/api/orders/:code/location', wrap(async (req, res) => {
  const r = await trackRow(req.params.code);
  const { lat, lng } = req.body || {};
  if (!r || r.type !== 'delivery' || !ACTIVE.includes(r.status)) throw new HE(400, 'Partage de position impossible.');
  if (!validLat(lat) || !validLng(lng)) throw new HE(400, 'Position invalide.');
  await q('insert into order_loc(order_id, lat, lng, ts) values ($1,$2,$3,$4) on conflict (order_id) do update set lat = $2, lng = $3, ts = $4', [r.id, lat, lng, Date.now()]);
  res.json({ ok: true });
}));

/* ================= API de l'administrateur de la boutique ================= */
const SHOP_ROWS = 'o.*, ol.lat as clat, ol.lng as clng';
async function adminState(shop) {
  const [cats, prods, orders, revs, drivers, locs, rows] = await Promise.all([
    q('select * from categories where shop_id = $1 order by ord', [shop.id]),
    q('select * from products where shop_id = $1 order by pos', [shop.id]),
    q(`select ${SHOP_ROWS} from orders o left join order_loc ol on ol.order_id = o.id where o.shop_id = $1 order by o.created_at desc limit 400`, [shop.id]),
    q('select * from reviews where shop_id = $1 order by created_at desc', [shop.id]),
    q('select * from drivers where shop_id = $1 order by created_at', [shop.id]),
    q('select dl.* from driver_loc dl join drivers d on d.id = dl.driver_id where d.shop_id = $1', [shop.id]),
    q('select rev, settings from shops where id = $1', [shop.id]),
  ]);
  const dmap = Object.fromEntries(drivers.map((d) => [d.id, dRow(d)]));
  const lmap = Object.fromEntries(locs.map((l) => [l.driver_id, { lat: l.lat, lng: l.lng, ts: l.ts }]));
  return {
    rev: rows[0].rev, slug: shop.slug, email: shop.email, settings: rows[0].settings,
    categories: cats.map(cRow), products: prods.map(pRow),
    orders: orders.map((r) => adminOrder(oRow(r), dmap, lmap)), reviews: revs.map(rRow),
    drivers: Object.values(dmap).map((d) => pubDriver(d, lmap[d.id])),
  };
}
app.get('/api/admin/state', OWNER, wrap(async (req, res) => res.json(await adminState(req.shop))));
/* Actualisation légère : ne renvoie l'état complet que si quelque chose a changé */
app.get('/api/admin/poll', OWNER, wrap(async (req, res) => {
  const [rv, locs, clocs] = await Promise.all([
    q('select rev from shops where id = $1', [req.shop.id]),
    q('select dl.* from driver_loc dl join drivers d on d.id = dl.driver_id where d.shop_id = $1', [req.shop.id]),
    q(`select ol.* from order_loc ol join orders o on o.id = ol.order_id where o.shop_id = $1 and o.status in ${ACTIVE_SQL}`, [req.shop.id]),
  ]);
  const rev = rv[0].rev, same = String(rev) === String(req.query.rev);
  res.json({
    rev, state: same ? null : await adminState(req.shop),
    locs: Object.fromEntries(locs.map((l) => [l.driver_id, { lat: l.lat, lng: l.lng, ts: l.ts }])),
    clocs: Object.fromEntries(clocs.map((l) => [l.order_id, { lat: l.lat, lng: l.lng, ts: l.ts }])),
  });
}));

app.post('/api/admin/password', OWNER, wrap(async (req, res) => {
  const { current, next } = req.body || {};
  const o = (await q('select * from owners where id = $1', [req.shop.owner_id]))[0];
  if (!checkPw(current, o.pw_salt, o.pw_hash)) throw new HE(400, 'Mot de passe actuel incorrect.');
  if (String(next || '').length < 8) throw new HE(400, 'Le nouveau mot de passe doit faire au moins 8 caractères.');
  const pw = hashPw(next);
  await q('update owners set pw_salt = $2, pw_hash = $3 where id = $1', [o.id, pw.salt, pw.hash]);
  res.json({ ok: true });
}));

const S_STR = { name: 80, businessType: 40, tagline: 160, description: 600, phone: 30, whatsapp: 30, address: 200, city: 60, openHours: 160, footer: 200, paymentInfo: 300, currency: 10 };
const S_URL = ['logo', 'heroImage', 'facebook', 'instagram', 'tiktok'];
const S_NUM = { deliveryFee: [0, 100000], minOrder: [0, 1000000], lat: [-90, 90], lng: [-180, 180] };
app.put('/api/admin/settings', OWNER, wrap(async (req, res) => {
  const b = req.body || {}, s = { ...req.settings };
  for (const [k, max] of Object.entries(S_STR)) if (k in b) s[k] = str(b[k], max);
  if (!s.name) s.name = 'Ma boutique';
  if (!s.currency) s.currency = 'FCFA';
  for (const k of S_URL) if (k in b) { const v = str(b[k], 300); if (v && !URL_RE.test(v)) throw new HE(400, `Lien invalide pour « ${k} ».`); s[k] = v; }
  for (const [k, [lo, hi]] of Object.entries(S_NUM)) if (k in b) { const n = Number(b[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw new HE(400, `Valeur invalide pour « ${k} ».`); s[k] = n; }
  if ('primaryColor' in b) { if (!/^#[0-9a-fA-F]{6}$/.test(b.primaryColor)) throw new HE(400, 'Couleur invalide.'); s.primaryColor = b.primaryColor; }
  if ('isOpen' in b) s.isOpen = !!b.isOpen;
  if ('listed' in b) s.listed = !!b.listed;
  if ('paymentMethods' in b) {
    if (!Array.isArray(b.paymentMethods)) throw new HE(400, 'Moyens de paiement invalides.');
    const pm = b.paymentMethods.slice(0, 8).map((m) => ({ name: str(m?.name, 40), cash: !!m?.cash })).filter((m) => m.name);
    if (!pm.length) throw new HE(400, 'Il faut au moins un moyen de paiement.');
    s.paymentMethods = pm;
  }
  await q('update shops set settings = $2 where id = $1', [req.shop.id, JSON.stringify(s)]);
  res.json(s);
}));

/* ---- Images (stockées dans la base, réduites côté navigateur) ---- */
function imageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
app.post('/api/admin/upload', OWNER, express.json({ limit: '1.2mb' }), wrap(async (req, res) => {
  const data = String(req.body?.data || '');
  if (!data || data.length > 900000 || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HE(400, 'Image invalide ou trop lourde.');
  const buf = Buffer.from(data, 'base64'), ext = imageExt(buf);
  if (!ext) throw new HE(400, 'Format non supporté (JPG, PNG ou WebP).');
  const [{ n }] = await q('select count(*)::int as n from images where shop_id = $1', [req.shop.id]);
  if (n >= 200) throw new HE(400, "Limite d'images atteinte (200). Supprimez des produits avant d'en ajouter.");
  const name = crypto.randomBytes(10).toString('hex') + '.' + ext;
  await q('insert into images(name, shop_id, mime, data, created_at) values ($1,$2,$3,$4,$5)', [name, req.shop.id, MIME[ext], buf, Date.now()]);
  res.json({ url: '/uploads/' + name });
}));
app.get('/uploads/:name', wrap(async (req, res) => {
  if (!db.configured) throw new HE(503, 'Base de données non connectée.');
  await db.ensureSchema();
  if (!/^[a-f0-9]{20}\.(jpg|png|webp)$/.test(req.params.name)) throw new HE(404, 'Introuvable.');
  const img = (await q('select mime, data from images where name = $1', [req.params.name]))[0];
  if (!img) throw new HE(404, 'Introuvable.');
  res.setHeader('Content-Type', img.mime);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.end(img.data);
}));

/* ---- Catégories & produits ---- */
app.post('/api/admin/categories', OWNER, wrap(async (req, res) => {
  const name = str(req.body?.name, 40);
  if (!name) throw new HE(400, 'Nom obligatoire.');
  const c = (await q('insert into categories(id, shop_id, name, ord) values ($1,$2,$3, coalesce((select max(ord) from categories where shop_id = $2), 0) + 1) returning *', [uid(), req.shop.id, name]))[0];
  res.json(cRow(c));
}));
app.put('/api/admin/categories/:id', OWNER, wrap(async (req, res) => {
  const c = (await q('select * from categories where id = $1 and shop_id = $2', [req.params.id, req.shop.id]))[0];
  if (!c) throw new HE(404, 'Introuvable.');
  let name = c.name, ord = c.ord;
  if ('name' in req.body) { name = str(req.body.name, 40); if (!name) throw new HE(400, 'Nom obligatoire.'); }
  if ('order' in req.body && Number.isFinite(Number(req.body.order))) ord = Math.round(Number(req.body.order));
  res.json(cRow((await q('update categories set name = $2, ord = $3 where id = $1 returning *', [c.id, name, ord]))[0]));
}));
app.delete('/api/admin/categories/:id', OWNER, wrap(async (req, res) => {
  const [{ n }] = await q('select count(*)::int as n from products where category_id = $1 and shop_id = $2', [req.params.id, req.shop.id]);
  if (n) throw new HE(400, "Cette catégorie contient encore des produits. Déplacez-les ou supprimez-les d'abord.");
  await q('delete from categories where id = $1 and shop_id = $2', [req.params.id, req.shop.id]);
  res.json({ ok: true });
}));

async function readProduct(shopId, b) {
  const cat = (await q('select id from categories where id = $1 and shop_id = $2', [String(b.categoryId || ''), shopId]))[0];
  if (!cat) throw new HE(400, 'Choisissez une catégorie.');
  const name = str(b.name, 80); if (!name) throw new HE(400, 'Nom obligatoire.');
  const price = Math.round(Number(b.price)); if (!(price >= 0 && price <= 10000000)) throw new HE(400, 'Prix invalide.');
  const image = str(b.image, 300); if (image && !URL_RE.test(image)) throw new HE(400, 'Image invalide.');
  return { categoryId: cat.id, name, description: str(b.description, 300), price, image, available: b.available !== false };
}
app.post('/api/admin/products', OWNER, wrap(async (req, res) => {
  const p = await readProduct(req.shop.id, req.body || {});
  const r = (await q('insert into products(id, shop_id, category_id, name, description, price, image, available, pos) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [uid(), req.shop.id, p.categoryId, p.name, p.description, p.price, p.image, p.available, Date.now()]))[0];
  res.json(pRow(r));
}));
app.put('/api/admin/products/:id', OWNER, wrap(async (req, res) => {
  const cur = (await q('select * from products where id = $1 and shop_id = $2', [req.params.id, req.shop.id]))[0];
  if (!cur) throw new HE(404, 'Introuvable.');
  const p = await readProduct(req.shop.id, { ...pRow(cur), ...req.body });
  const r = (await q('update products set category_id=$2, name=$3, description=$4, price=$5, image=$6, available=$7 where id = $1 returning *', [cur.id, p.categoryId, p.name, p.description, p.price, p.image, p.available]))[0];
  res.json(pRow(r));
}));
app.delete('/api/admin/products/:id', OWNER, wrap(async (req, res) => {
  await q('delete from products where id = $1 and shop_id = $2', [req.params.id, req.shop.id]);
  res.json({ ok: true });
}));

/* ---- Commandes ---- */
const ADMIN_NEXT = {
  pending: ['accepted', 'rejected'], accepted: ['preparing', 'ready', 'cancelled'], preparing: ['ready', 'cancelled'],
  ready: ['delivered', 'cancelled'], delivering: ['delivered', 'cancelled'],
};
app.post('/api/admin/orders/:id/status', OWNER, wrap(async (req, res) => {
  const status = req.body?.status;
  await mutateOrder(req.shop.id, req.params.id, (o) => {
    if (!(ADMIN_NEXT[o.status] || []).includes(status)) throw new HE(400, 'Changement de statut impossible.');
    if (status === 'rejected') o.rejectReason = str(req.body?.reason, 200);
    pushStatus(o, status, status === 'rejected' ? o.rejectReason : '');
  });
  res.json({ ok: true });
}));
app.post('/api/admin/orders/:id/assign', OWNER, wrap(async (req, res) => {
  const driverId = req.body?.driverId ? String(req.body.driverId) : null;
  const d = driverId ? (await q('select * from drivers where id = $1 and shop_id = $2', [driverId, req.shop.id]))[0] : null;
  if (driverId && (!d || d.status !== 'active')) throw new HE(400, 'Livreur invalide.');
  await mutateOrder(req.shop.id, req.params.id, (o) => {
    if (o.type !== 'delivery' || !['accepted', 'preparing', 'ready'].includes(o.status)) throw new HE(400, 'Assignation impossible pour cette commande.');
    o.driverId = d ? d.id : null;
    o.history.push({ s: o.status, at: Date.now(), note: d ? `Livreur assigné : ${d.name}` : 'Livreur retiré' });
  });
  res.json({ ok: true });
}));

/* ---- Avis ---- */
app.put('/api/admin/reviews/:id', OWNER, wrap(async (req, res) => {
  if (!['approved', 'rejected', 'pending'].includes(req.body?.status)) throw new HE(400, 'Statut invalide.');
  const r = await tx(async (c) => {
    const row = (await c.q('update reviews set status = $3 where id = $1 and shop_id = $2 returning *', [req.params.id, req.shop.id, req.body.status]))[0];
    if (!row) throw new HE(404, 'Introuvable.');
    await bump(c, req.shop.id);
    return row;
  });
  res.json(rRow(r));
}));
app.delete('/api/admin/reviews/:id', OWNER, wrap(async (req, res) => {
  await tx(async (c) => { await c.q('delete from reviews where id = $1 and shop_id = $2', [req.params.id, req.shop.id]); await bump(c, req.shop.id); });
  res.json({ ok: true });
}));

/* ---- Livreurs de la boutique ---- */
async function newDriver(c, shopId, b, status) {
  const name = str(b.name, 60), phone = str(b.phone, 20).replace(/\s+/g, ''), plate = str(b.plate, 20), pin = String(b.pin || '');
  if (!name) throw new HE(400, 'Le nom est obligatoire.');
  if (!PHONE_RE.test(phone)) throw new HE(400, 'Numéro de téléphone invalide.');
  if (!/^[0-9]{4,6}$/.test(pin)) throw new HE(400, 'Le code PIN doit contenir 4 à 6 chiffres.');
  const h = hashPw(pin);
  try {
    const r = await c.q('insert into drivers(id, shop_id, name, phone, plate, pin_salt, pin_hash, status, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *', [uid(), shopId, name, phone, plate, h.salt, h.hash, status, Date.now()]);
    await bump(c, shopId);
    return dRow(r[0]);
  } catch (e) { if (e.code === '23505') throw new HE(400, 'Ce numéro est déjà enregistré dans cette boutique.'); throw e; }
}
app.post('/api/admin/drivers', OWNER, wrap(async (req, res) => res.json(pubDriver(await tx((c) => newDriver(c, req.shop.id, req.body || {}, 'active'))))));
app.put('/api/admin/drivers/:id', OWNER, wrap(async (req, res) => {
  if (!['active', 'blocked', 'pending'].includes(req.body?.status)) throw new HE(400, 'Statut invalide.');
  const d = await tx(async (c) => {
    const r = (await c.q('update drivers set status = $3, online = case when $3 = \'active\' then online else false end where id = $1 and shop_id = $2 returning *', [req.params.id, req.shop.id, req.body.status]))[0];
    if (!r) throw new HE(404, 'Introuvable.');
    await bump(c, req.shop.id);
    return dRow(r);
  });
  res.json(pubDriver(d));
}));
app.delete('/api/admin/drivers/:id', OWNER, wrap(async (req, res) => {
  const [{ n }] = await q(`select count(*)::int as n from orders where driver_id = $1 and shop_id = $2 and status in ${ACTIVE_SQL}`, [req.params.id, req.shop.id]);
  if (n) throw new HE(400, 'Ce livreur a une livraison en cours.');
  await tx(async (c) => { await c.q('delete from drivers where id = $1 and shop_id = $2', [req.params.id, req.shop.id]); await bump(c, req.shop.id); });
  res.json({ ok: true });
}));

/* ================= API livreur (propre à une boutique) ================= */
app.post('/api/driver/register', wrap(async (req, res) => {
  if (!(await limit('dreg:' + ipOf(req), 5, 3600))) throw new HE(429, 'Trop de demandes. Réessayez plus tard.');
  const shop = await shopBySlug(req.body?.slug);
  await tx((c) => newDriver(c, shop.id, req.body || {}, 'pending'));
  res.json({ ok: true, shop: shop.settings.name });
}));
app.post('/api/driver/login', wrap(async (req, res) => {
  const phone = str(req.body?.phone, 20).replace(/\s+/g, ''), slug = str(req.body?.slug, 40).toLowerCase();
  if (!(await limit('dlogin:' + ipOf(req) + ':' + phone, 8, 900))) throw new HE(429, 'Trop de tentatives. Patientez 15 minutes.');
  const r = (await q('select d.*, s.status as shop_status, s.sub_until from drivers d join shops s on s.id = d.shop_id where s.slug = $1 and d.phone = $2', [slug, phone]))[0];
  if (!r || !checkPw(req.body?.pin, r.pin_salt, r.pin_hash)) throw new HE(401, 'Boutique, téléphone ou code PIN incorrect.');
  if (r.shop_status !== 'active' || !(r.sub_until > Date.now())) throw new HE(403, 'Cette boutique est indisponible.');
  if (r.status === 'pending') throw new HE(403, "Votre compte est en attente de validation par la boutique.");
  if (r.status === 'blocked') throw new HE(403, 'Votre compte est suspendu.');
  res.json({ token: await newSession('driver', r.id, r.shop_id) });
}));
app.get('/api/driver/state', DRIVER, wrap(async (req, res) => {
  const d = req.driver, s = req.settings;
  const [mine, avail, loc] = await Promise.all([
    q(`select ${SHOP_ROWS} from orders o left join order_loc ol on ol.order_id = o.id where o.shop_id = $1 and o.driver_id = $2 and o.status in ${ACTIVE_SQL} order by o.created_at`, [d.shopId, d.id]),
    q("select o.* from orders o where o.shop_id = $1 and o.driver_id is null and o.type = 'delivery' and o.status in ('accepted','preparing','ready') order by o.created_at", [d.shopId]),
    q('select * from driver_loc where driver_id = $1', [d.id]),
  ]);
  res.json({
    me: pubDriver(d, loc[0] && { lat: loc[0].lat, lng: loc[0].lng, ts: loc[0].ts }),
    mine: mine.map((r) => drvOrder(oRow(r), s)), available: avail.map((r) => drvAvail(oRow(r), s)), shop: shopInfo(s, req.slug),
  });
}));
app.post('/api/driver/online', DRIVER, wrap(async (req, res) => {
  const d = req.driver, on = !!req.body?.online;
  if (!on) {
    const [{ n }] = await q(`select count(*)::int as n from orders where driver_id = $1 and status in ${ACTIVE_SQL}`, [d.id]);
    if (n) throw new HE(400, 'Terminez vos livraisons en cours avant de vous mettre hors ligne.');
  }
  await tx(async (c) => { await c.q('update drivers set online = $2 where id = $1', [d.id, on]); await bump(c, d.shopId); });
  res.json({ online: on });
}));
app.post('/api/driver/location', DRIVER, wrap(async (req, res) => {
  const { lat, lng } = req.body || {};
  if (!validLat(lat) || !validLng(lng)) throw new HE(400, 'Position invalide.');
  await q('insert into driver_loc(driver_id, lat, lng, ts) values ($1,$2,$3,$4) on conflict (driver_id) do update set lat = $2, lng = $3, ts = $4', [req.driver.id, lat, lng, Date.now()]);
  res.json({ ok: true });
}));
app.post('/api/driver/orders/:id/accept', DRIVER, wrap(async (req, res) => {
  const d = req.driver;
  if (!(await q('select online from drivers where id = $1', [d.id]))[0]?.online) throw new HE(400, 'Mettez-vous en ligne pour accepter une livraison.');
  const o = await tx(async (c) => {
    await c.q('select 1 from drivers where id = $1 for update', [d.id]); // un livreur à la fois
    const r = (await c.q('select * from orders where id = $1 and shop_id = $2 for update', [req.params.id, d.shopId]))[0];
    if (!r || !isDispatchable(oRow(r))) throw new HE(409, "Cette livraison n'est plus disponible.");
    const [{ n }] = await c.q(`select count(*)::int as n from orders where driver_id = $1 and status in ${ACTIVE_SQL}`, [d.id]);
    if (n >= MAX_ACTIVE_PER_DRIVER) throw new HE(400, `Maximum ${MAX_ACTIVE_PER_DRIVER} livraisons en même temps.`);
    const o = oRow(r);
    o.driverId = d.id;
    o.history.push({ s: o.status, at: Date.now(), note: `Livreur : ${d.name}` });
    await c.q('update orders set driver_id = $2, history = $3 where id = $1', [o.id, d.id, JSON.stringify(o.history)]);
    await bump(c, d.shopId);
    return o;
  });
  res.json(drvOrder(o, req.settings));
}));
function driverAction(from, to, note) {
  return wrap(async (req, res) => {
    await mutateOrder(req.driver.shopId, req.params.id, (o) => {
      if (o.driverId !== req.driver.id) throw new HE(404, 'Commande introuvable.');
      if (!from.includes(o.status)) throw new HE(400, 'Action impossible pour le moment.');
      if (to) pushStatus(o, to, note);
      else { o.driverId = null; o.history.push({ s: o.status, at: Date.now(), note: "Le livreur s'est désisté" }); }
    });
    res.json({ ok: true });
  });
}
app.post('/api/driver/orders/:id/release', DRIVER, driverAction(['accepted', 'preparing', 'ready'], null));
app.post('/api/driver/orders/:id/pickup', DRIVER, driverAction(['ready'], 'delivering', 'Commande récupérée, en route'));
app.post('/api/driver/orders/:id/deliver', DRIVER, driverAction(['delivering'], 'delivered', 'Livrée'));

/* ================= Abonnements ================= */
const planInfo = () => ({ trialDays: PLAN.trialDays, monthly: PLAN.monthly, yearly: PLAN.yearly, currency: PLAN.currency, contact: PLAN.contact });
app.get('/api/plans', (req, res) => { res.setHeader('Cache-Control', 'public, max-age=300'); res.json(planInfo()); });
const subState = (r) => {
  const now = Date.now(), until = Number(r.sub_until) || 0;
  return { plan: r.sub_plan, until, expired: until <= now, daysLeft: Math.max(0, Math.ceil((until - now) / PLAN.DAY)) };
};
app.get('/api/admin/subscription', OWNER, wrap(async (req, res) => {
  const pays = await q('select plan, amount, months, method, new_until, created_at from payments where shop_id = $1 order by created_at desc limit 12', [req.shop.id]);
  res.json({ ...subState(req.shop), ...planInfo(), shopName: req.settings.name,
    payments: pays.map((p) => ({ plan: p.plan, amount: p.amount, months: p.months, method: p.method, until: p.new_until, at: p.created_at })) });
}));

/* ================= Panneau propriétaire de la plateforme ================= */
app.post('/api/platform/login', wrap(async (req, res) => {
  const real = process.env.PLATFORM_ADMIN_PASSWORD;
  if (!real) throw new HE(503, "Panneau non configuré : définissez PLATFORM_ADMIN_PASSWORD sur le serveur.");
  if (!(await limit('plogin:' + ipOf(req), 6, 900))) throw new HE(429, 'Trop de tentatives. Patientez 15 minutes.');
  const a = Buffer.from(sha(req.body?.password || '')), b = Buffer.from(sha(real));
  if (!crypto.timingSafeEqual(a, b)) throw new HE(401, 'Mot de passe incorrect.');
  res.json({ token: await newSession('platform', 'platform', null) });
}));
app.get('/api/platform/shops', PLATFORM, wrap(async (req, res) => {
  const rows = await q(`select s.id, s.slug, s.status, s.settings, s.created_at, s.sub_until, s.sub_plan, o.id as owner_id, o.email, o.name as owner_name,
      (select count(*)::int from orders x where x.shop_id = s.id) as orders,
      (select coalesce(sum(total), 0)::bigint from orders x where x.shop_id = s.id and x.status = 'delivered') as revenue,
      (select max(created_at) from orders x where x.shop_id = s.id) as last_order,
      (select count(*)::int from drivers d where d.shop_id = s.id and d.status = 'active') as drivers,
      (select coalesce(sum(amount), 0)::bigint from payments p where p.shop_id = s.id) as paid
    from shops s join owners o on o.id = s.owner_id order by s.created_at desc`);
  res.json(rows.map((r) => ({ id: r.id, slug: r.slug, status: r.status, name: r.settings.name, businessType: r.settings.businessType, city: r.settings.city, createdAt: r.created_at, ownerId: r.owner_id, email: r.email, ownerName: r.owner_name, orders: r.orders, revenue: r.revenue, lastOrder: r.last_order, drivers: r.drivers, paid: r.paid, ...subState(r) })));
}));
app.put('/api/platform/shops/:id', PLATFORM, wrap(async (req, res) => {
  if (!['active', 'suspended'].includes(req.body?.status)) throw new HE(400, 'Statut invalide.');
  const r = (await q('update shops set status = $2 where id = $1 returning id, status', [req.params.id, req.body.status]))[0];
  if (!r) throw new HE(404, 'Introuvable.');
  res.json(r);
}));
app.post('/api/platform/shops/:id/payment', PLATFORM, wrap(async (req, res) => {
  const b = req.body || {}, plan = b.plan;
  if (!['monthly', 'yearly', 'custom'].includes(plan)) throw new HE(400, 'Formule invalide.');
  const months = plan === 'monthly' ? 1 : plan === 'yearly' ? 12 : Math.max(1, Math.min(36, parseInt(b.months, 10) || 0));
  const amount = plan === 'monthly' ? PLAN.monthly : plan === 'yearly' ? PLAN.yearly : Math.max(0, Math.min(100000000, parseInt(b.amount, 10) || 0));
  const out = await tx(async (c) => {
    const r = (await c.q('select id, sub_until from shops where id = $1 for update', [req.params.id]))[0];
    if (!r) throw new HE(404, 'Introuvable.');
    const now = Date.now(), until = PLAN.addMonths(Math.max(now, Number(r.sub_until) || 0), months);
    await c.q("update shops set sub_until = $2, sub_plan = $3, status = 'active', rev = rev + 1 where id = $1", [r.id, until, plan]);
    await c.q('insert into payments(id, shop_id, plan, amount, months, method, note, new_until, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uid(), r.id, plan, amount, months, str(b.method, 40), str(b.note, 200), until, now]);
    return { until };
  });
  res.json(out);
}));
app.post('/api/platform/shops/:id/subscription', PLATFORM, wrap(async (req, res) => {
  const days = parseInt(req.body?.days, 10);
  if (!Number.isFinite(days) || days < -3650 || days > 3650) throw new HE(400, 'Nombre de jours invalide.');
  const r = (await q('select sub_until from shops where id = $1', [req.params.id]))[0];
  if (!r) throw new HE(404, 'Introuvable.');
  const until = Math.max(Date.now(), Number(r.sub_until) || 0) + days * PLAN.DAY;
  await q('update shops set sub_until = $2, rev = rev + 1 where id = $1', [req.params.id, req.body?.fromNow ? Date.now() + days * PLAN.DAY : until]);
  res.json({ ok: true });
}));
app.delete('/api/platform/shops/:id', PLATFORM, wrap(async (req, res) => {
  const r = (await q('select owner_id from shops where id = $1', [req.params.id]))[0];
  if (!r) throw new HE(404, 'Introuvable.');
  await tx(async (c) => {
    await c.q('delete from sessions where shop_id = $1 or subject_id = $2', [req.params.id, r.owner_id]);
    await c.q('delete from owners where id = $1', [r.owner_id]); // supprime en cascade la boutique et toutes ses données
  });
  res.json({ ok: true });
}));
app.post('/api/platform/owners/:id/reset-password', PLATFORM, wrap(async (req, res) => {
  const temp = crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, 'x').slice(0, 12);
  const pw = hashPw(temp);
  const r = await q('update owners set pw_salt = $2, pw_hash = $3 where id = $1 returning id', [req.params.id, pw.salt, pw.hash]);
  if (!r.length) throw new HE(404, 'Introuvable.');
  await q("delete from sessions where role = 'owner' and subject_id = $1", [req.params.id]);
  res.json({ password: temp });
}));

/* ================= Fichiers statiques (en local seulement : Vercel sert /public lui-même) ================= */
if (!process.env.VERCEL) {
  const pub = path.join(__dirname, '..', 'public');
  app.get('/s/:slug', (req, res) => res.sendFile(path.join(pub, 'shop.html')));
  app.use(express.static(pub, { extensions: ['html'], setHeaders: (r) => r.setHeader('Cache-Control', 'no-cache') }));
}
app.use('/api', (req, res) => res.status(404).json({ error: 'Introuvable.' }));
const DB_DOWN = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', '28P01', '28000', '57P03', '53300', '3D000']);
app.use((err, req, res, next) => { // eslint-disable-line
  if (!(err instanceof HE)) console.error(err);
  if (err instanceof HE) return res.status(err.status).json({ error: err.message });
  if (DB_DOWN.has(err.code)) return res.status(503).json({ error: 'Base de données injoignable. Vérifiez DATABASE_URL (adresse « Transaction pooler » de Supabase).' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse.' });
  res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 ? 'Requête invalide.' : 'Erreur serveur.' });
});

module.exports = app;
