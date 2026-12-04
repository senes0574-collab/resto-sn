'use strict';
/**
 * Application Express (API). Fonctionne sur Vercel (fonction serverless) et en local (server.js).
 * Pas de WebSocket : le suivi en direct se fait par requêtes régulières (polling) des pages.
 */
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const S = require('./store');

/* ================= Utilitaires ================= */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => crypto.randomBytes(6).toString('hex');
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
const URL_RE = /^(\/uploads\/[\w.-]+|https?:\/\/[^\s"'<>]+)$/;

class HE extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function hashPw(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pw), salt, 32).toString('hex') };
}
function checkPw(pw, rec) {
  if (!rec) return false;
  const h = crypto.scryptSync(String(pw), rec.salt, 32);
  const b = Buffer.from(rec.hash, 'hex');
  return b.length === h.length && crypto.timingSafeEqual(h, b);
}
function distKm(a, b, c, d) {
  const R = 6371, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(c - a), dLng = rad(d - b);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
async function limit(key, max, sec) {
  const k = 'rl:' + key;
  const n = await S.incr(k);
  if (n === 1) await S.expire(k, sec);
  return n <= max;
}
const bump = () => S.incr('rev'); // « quelque chose a changé » : les pages d'admin s'actualisent

/* ================= Données initiales ================= */
function seedData() {
  const adminPw = process.env.ADMIN_PASSWORD || 'admin123';
  const cats = [
    { id: uid(), name: 'Plats', order: 1 },
    { id: uid(), name: 'Fast-food', order: 2 },
    { id: uid(), name: 'Boulangerie', order: 3 },
    { id: uid(), name: 'Boissons', order: 4 },
  ];
  let pos = Date.now();
  const p = (ci, name, description, price) => ({ id: uid(), pos: pos++, categoryId: cats[ci].id, name, description, price, image: '', available: true });
  return {
    settings: {
      name: 'Chez Kéwé', businessType: 'Restaurant', tagline: 'Savoureux, frais et livré chez vous',
      description: 'Commandez en ligne vos plats préférés. Nous préparons, un livreur moto vous apporte votre commande.',
      logo: '', heroImage: '', phone: '', whatsapp: '', address: 'Dakar, Sénégal', city: 'Dakar',
      openHours: 'Tous les jours, 8h - 23h', primaryColor: '#e85d04', currency: 'FCFA',
      deliveryFee: 1000, minOrder: 0, isOpen: true, lat: 14.7167, lng: -17.4677,
      footer: '', paymentInfo: '', facebook: '', instagram: '', tiktok: '',
      paymentMethods: [{ name: 'Paiement à la livraison', cash: true }, { name: 'Wave', cash: false }, { name: 'Orange Money', cash: false }],
    },
    categories: cats,
    products: [
      p(0, 'Thiéboudienne', 'Riz au poisson, légumes frais', 2500),
      p(0, 'Yassa poulet', 'Poulet mariné aux oignons et citron', 2500),
      p(1, 'Burger maison', 'Steak, fromage, crudités, frites', 3000),
      p(1, 'Sandwich poulet', 'Poulet grillé, salade, sauce maison', 1500),
      p(2, 'Baguette', 'Pain frais du jour', 150),
      p(2, 'Pain au chocolat', 'Viennoiserie pur beurre', 400),
      p(3, 'Jus de bissap', 'Fait maison, bien frais', 500),
      p(3, 'Eau minérale 1,5 L', '', 500),
    ],
    admin: { ...hashPw(adminPw), mustChange: !process.env.ADMIN_PASSWORD },
  };
}
let seeded = null;
function ensureSeed() {
  if (!seeded) {
    seeded = (async () => {
      if (await S.get('init')) return;
      if (!(await S.setnx('init:lock', 1, 30))) { for (let i = 0; i < 25 && !(await S.get('init')); i++) await sleep(300); return; }
      const d = seedData();
      await S.set('settings', d.settings);
      await Promise.all(d.categories.map((c) => S.hset('categories', c.id, c)));
      await Promise.all(d.products.map((p) => S.hset('products', p.id, p)));
      await S.set('admin', d.admin);
      await S.set('init', 1);
    })().catch((e) => { seeded = null; throw e; });
  }
  return seeded;
}

/* ================= Accès aux données ================= */
const list = async (h) => Object.values(await S.hall(h));
const getSettings = () => S.get('settings');
const sortedCats = (a) => a.sort((x, y) => x.order - y.order);
const sortedProds = (a) => a.sort((x, y) => (x.pos || 0) - (y.pos || 0));
const TERMINAL = ['delivered', 'rejected', 'cancelled'];
const ACTIVE = ['pending', 'accepted', 'preparing', 'ready', 'delivering'];
const DRIVER_VISIBLE = ['accepted', 'preparing', 'ready', 'delivering'];
const MAX_ACTIVE_PER_DRIVER = 3;

async function getOrder(id) { return (await S.hget('orders', id)) || (await S.hget('archive', id)); }
async function getOrderByCode(code) {
  const id = await S.hget('codes', String(code || '').toUpperCase());
  return id ? getOrder(id) : null;
}
async function saveOrder(o) {
  if (TERMINAL.includes(o.status)) { await S.hset('archive', o.id, o); await S.hdel('orders', o.id); }
  else await S.hset('orders', o.id, o);
  await bump();
}
/** Modifie une commande sous verrou. fn(o) peut lever une HE. */
function mutateOrder(id, fn) {
  return S.withLock('o:' + id, async () => {
    const o = await getOrder(id);
    if (!o) throw new HE(404, 'Commande introuvable.');
    const out = await fn(o);
    await saveOrder(o);
    return out === undefined ? o : out;
  });
}
function pushStatus(o, status, note) { o.status = status; o.history.push({ s: status, at: Date.now(), note: note || '' }); }

const isCash = (s, o) => { const m = s.paymentMethods.find((x) => x.name === o.payment); return m ? !!m.cash : /livraison|esp[eè]ces|cash/i.test(o.payment); };
const shopInfo = (s) => ({ name: s.name, lat: s.lat, lng: s.lng, phone: s.phone, address: s.address });
const custPos = (o, cloc) => { const c = cloc && cloc[o.id]; if (c) return { lat: c.lat, lng: c.lng }; return validLat(o.lat) && validLng(o.lng) ? { lat: o.lat, lng: o.lng } : null; };

/* ---------- Vues (ce que voit chaque rôle) ---------- */
function pubDriver(d, loc) {
  const l = loc && loc[d.id];
  return { id: d.id, name: d.name, phone: d.phone, plate: d.plate, status: d.status, online: !!d.online, lat: l ? l.lat : null, lng: l ? l.lng : null, lastSeen: l ? l.ts : null, createdAt: d.createdAt };
}
function adminOrder(o, drivers, loc, cloc) {
  const d = o.driverId ? drivers[o.driverId] : null;
  const cp = custPos(o, cloc);
  return { ...o, lat: cp ? cp.lat : null, lng: cp ? cp.lng : null, driver: d ? pubDriver(d, loc) : null };
}
function pubOrder(o, s, driver, loc, cloc) {
  const showDriver = driver && DRIVER_VISIBLE.includes(o.status);
  const l = driver && loc && loc[driver.id];
  const cp = custPos(o, cloc);
  return {
    code: o.code, type: o.type, status: o.status, items: o.items, subtotal: o.subtotal, fee: o.fee, total: o.total,
    payment: o.payment, address: o.address, createdAt: o.createdAt, history: o.history, rejectReason: o.rejectReason || '',
    driver: showDriver ? { name: driver.name, phone: driver.phone, plate: driver.plate, lat: l ? l.lat : null, lng: l ? l.lng : null, lastSeen: l ? l.ts : null } : null,
    customer: cp, shop: shopInfo(s),
  };
}
function drvOrder(o, s, cloc) {
  const cp = custPos(o, cloc);
  return {
    id: o.id, code: o.code, status: o.status, name: o.name, phone: o.phone, address: o.address, note: o.note,
    items: o.items, total: o.total, fee: o.fee, payment: o.payment, cash: isCash(s, o), createdAt: o.createdAt,
    lat: cp ? cp.lat : null, lng: cp ? cp.lng : null,
  };
}
function drvAvail(o, s) { // commande disponible : pas de nom ni de téléphone
  const hasPos = validLat(o.lat) && validLng(o.lng);
  return {
    id: o.id, code: o.code, status: o.status, address: o.address, itemCount: o.items.reduce((n, i) => n + i.qty, 0),
    total: o.total, fee: o.fee, payment: o.payment, cash: isCash(s, o), createdAt: o.createdAt,
    distKm: hasPos ? Math.round(distKm(s.lat, s.lng, o.lat, o.lng) * 10) / 10 : null,
  };
}
const isDispatchable = (o) => o.type === 'delivery' && !o.driverId && ['accepted', 'preparing', 'ready'].includes(o.status);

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

/* Les réponses de l'API ne doivent jamais être mises en cache (sauf /api/public, voir plus bas) */
app.use('/api', wrap(async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (S.needsRedis) throw new HE(503, "Base de données non connectée. Ajoutez Upstash Redis au projet Vercel (voir README).");
  await ensureSeed();
  next();
}));

/* ---------- Authentification ---------- */
async function newSession(role, id) {
  const t = crypto.randomBytes(24).toString('hex');
  await S.set('sess:' + t, { role, id }, 30 * 86400);
  return t;
}
const auth = (role) => wrap(async (req, res, next) => {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const s = /^[a-f0-9]{48}$/.test(t) ? await S.get('sess:' + t) : null;
  if (!s || s.role !== role) throw new HE(401, 'Session expirée. Reconnectez-vous.');
  if (role === 'driver') {
    const d = await S.hget('drivers', s.id);
    if (!d || d.status !== 'active') throw new HE(403, "Compte non actif. Contactez l'administrateur.");
    req.driver = d;
  }
  next();
});
const A = auth('admin');
const D = auth('driver');

/* ================= API publique ================= */
app.get('/api/public', wrap(async (req, res) => {
  const [settings, cats, prods, revs] = await Promise.all([getSettings(), list('categories'), list('products'), list('reviews')]);
  const approved = revs.filter((r) => r.status === 'approved').sort((a, b) => b.createdAt - a.createdAt);
  const avg = approved.length ? approved.reduce((n, r) => n + r.rating, 0) / approved.length : 0;
  res.setHeader('Cache-Control', 'public, s-maxage=10, stale-while-revalidate=30');
  res.json({
    settings, categories: sortedCats(cats), products: sortedProds(prods),
    reviews: approved.slice(0, 30).map((r) => ({ name: r.name, rating: r.rating, comment: r.comment, createdAt: r.createdAt, verified: !!r.verified })),
    rating: { avg: Math.round(avg * 10) / 10, count: approved.length },
  });
}));

app.post('/api/orders', wrap(async (req, res) => {
  if (!(await limit('order:' + req.ip, 10, 3600))) throw new HE(429, 'Trop de commandes. Réessayez plus tard.');
  const [s, prods] = await Promise.all([getSettings(), S.hall('products')]);
  if (!s.isOpen) throw new HE(400, 'Nous sommes fermés pour le moment.');
  const b = req.body || {};
  const type = b.type === 'pickup' ? 'pickup' : 'delivery';
  const name = str(b.name, 60), phone = str(b.phone, 20), address = str(b.address, 200), note = str(b.note, 300);
  if (!name) throw new HE(400, 'Votre nom est obligatoire.');
  if (!PHONE_RE.test(phone)) throw new HE(400, 'Numéro de téléphone invalide.');
  if (type === 'delivery' && address.length < 3) throw new HE(400, "L'adresse de livraison est obligatoire.");
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40) throw new HE(400, 'Votre panier est vide.');
  const items = [];
  for (const it of b.items) {
    const p = prods[it?.id];
    const qty = Math.floor(Number(it?.qty));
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
  let code = newCode();
  for (let i = 0; i < 5 && (await S.hget('codes', code)); i++) code = newCode();
  const o = {
    id: uid(), code, createdAt: Date.now(), type, name, phone, address, note, payment,
    items, subtotal, fee, total: subtotal + fee, lat: hasPos ? b.lat : null, lng: hasPos ? b.lng : null,
    status: 'pending', driverId: null, rejectReason: '', history: [{ s: 'pending', at: Date.now(), note: '' }],
  };
  await S.hset('codes', code, o.id);
  await saveOrder(o);
  res.json({ code });
}));

async function trackView(o) {
  const [s, driver, loc, cloc] = await Promise.all([
    getSettings(), o.driverId ? S.hget('drivers', o.driverId) : null, o.driverId ? S.hget('loc', o.driverId) : null, S.hget('cloc', o.id),
  ]);
  return pubOrder(o, s, driver, driver ? { [driver.id]: loc } : null, cloc ? { [o.id]: cloc } : null);
}
app.get('/api/orders/:code', wrap(async (req, res) => {
  const o = await getOrderByCode(req.params.code);
  if (!o) throw new HE(404, 'Commande introuvable. Vérifiez votre code.');
  res.json(await trackView(o));
}));
app.post('/api/orders/:code/cancel', wrap(async (req, res) => {
  const o0 = await getOrderByCode(req.params.code);
  if (!o0) throw new HE(404, 'Commande introuvable.');
  await mutateOrder(o0.id, (o) => {
    if (o.status !== 'pending') throw new HE(400, "Cette commande est déjà en cours de traitement. Appelez-nous pour l'annuler.");
    pushStatus(o, 'cancelled', 'Annulée par le client');
  });
  res.json({ ok: true });
}));
app.post('/api/orders/:code/location', wrap(async (req, res) => {
  const o = await getOrderByCode(req.params.code);
  const { lat, lng } = req.body || {};
  if (!o || o.type !== 'delivery' || !ACTIVE.includes(o.status)) throw new HE(400, 'Partage de position impossible.');
  if (!validLat(lat) || !validLng(lng)) throw new HE(400, 'Position invalide.');
  await S.hset('cloc', o.id, { lat, lng, ts: Date.now() });
  res.json({ ok: true });
}));

app.post('/api/reviews', wrap(async (req, res) => {
  if (!(await limit('review:' + req.ip, 5, 3600))) throw new HE(429, "Trop d'avis envoyés. Réessayez plus tard.");
  const b = req.body || {};
  const name = str(b.name, 40), comment = str(b.comment, 500), rating = Math.round(Number(b.rating));
  if (!name || !comment) throw new HE(400, 'Nom et commentaire obligatoires.');
  if (!(rating >= 1 && rating <= 5)) throw new HE(400, 'Note invalide.');
  const o = b.code ? await getOrderByCode(b.code) : null;
  const r = { id: uid(), name, comment, rating, status: 'pending', createdAt: Date.now(), verified: !!(o && o.status === 'delivered') };
  await S.hset('reviews', r.id, r);
  await bump();
  res.json({ ok: true });
}));

/* ================= API admin ================= */
app.post('/api/admin/login', wrap(async (req, res) => {
  if (!(await limit('alogin:' + req.ip, 8, 900))) throw new HE(429, 'Trop de tentatives. Patientez 15 minutes.');
  const admin = await S.get('admin');
  if (!checkPw(req.body?.password, admin)) throw new HE(401, 'Mot de passe incorrect.');
  res.json({ token: await newSession('admin', 'admin'), mustChange: !!admin.mustChange });
}));

async function adminState() {
  const [settings, cats, prods, active, arch, revs, drivers, loc, cloc, rev, admin] = await Promise.all([
    getSettings(), list('categories'), list('products'), S.hall('orders'), S.hall('archive'), list('reviews'), S.hall('drivers'), S.hall('loc'), S.hall('cloc'), S.get('rev'), S.get('admin'),
  ]);
  const orders = [...Object.values(active), ...Object.values(arch)].sort((a, b) => b.createdAt - a.createdAt).slice(0, 400).map((o) => adminOrder(o, drivers, loc, cloc));
  return {
    rev: rev || 0, settings, categories: sortedCats(cats), products: sortedProds(prods), orders,
    reviews: revs.sort((a, b) => b.createdAt - a.createdAt), drivers: Object.values(drivers).map((d) => pubDriver(d, loc)),
    mustChange: !!admin.mustChange,
  };
}
app.get('/api/admin/state', A, wrap(async (req, res) => res.json(await adminState())));
/* Actualisation légère : ne renvoie l'état complet que si quelque chose a changé */
app.get('/api/admin/poll', A, wrap(async (req, res) => {
  const [rev, loc, cloc] = await Promise.all([S.get('rev'), S.hall('loc'), S.hall('cloc')]);
  const same = String(rev || 0) === String(req.query.rev);
  res.json({ rev: rev || 0, locs: loc, clocs: cloc, state: same ? null : await adminState() });
}));

app.post('/api/admin/password', A, wrap(async (req, res) => {
  const { current, next } = req.body || {};
  const admin = await S.get('admin');
  if (!checkPw(current, admin)) throw new HE(400, 'Mot de passe actuel incorrect.');
  if (String(next || '').length < 8) throw new HE(400, 'Le nouveau mot de passe doit faire au moins 8 caractères.');
  await S.set('admin', { ...hashPw(next), mustChange: false });
  res.json({ ok: true });
}));

const S_STR = { name: 80, businessType: 40, tagline: 160, description: 600, phone: 30, whatsapp: 30, address: 200, city: 60, openHours: 160, footer: 200, paymentInfo: 300, currency: 10 };
const S_URL = ['logo', 'heroImage', 'facebook', 'instagram', 'tiktok'];
const S_NUM = { deliveryFee: [0, 100000], minOrder: [0, 1000000], lat: [-90, 90], lng: [-180, 180] };
app.put('/api/admin/settings', A, wrap(async (req, res) => {
  const b = req.body || {}, s = await getSettings();
  for (const [k, max] of Object.entries(S_STR)) if (k in b) s[k] = str(b[k], max);
  if (!s.name) s.name = 'Mon restaurant';
  if (!s.currency) s.currency = 'FCFA';
  for (const k of S_URL) if (k in b) { const v = str(b[k], 300); if (v && !URL_RE.test(v)) throw new HE(400, `Lien invalide pour « ${k} ».`); s[k] = v; }
  for (const [k, [lo, hi]] of Object.entries(S_NUM)) if (k in b) { const n = Number(b[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw new HE(400, `Valeur invalide pour « ${k} ».`); s[k] = n; }
  if ('primaryColor' in b) { if (!/^#[0-9a-fA-F]{6}$/.test(b.primaryColor)) throw new HE(400, 'Couleur invalide.'); s.primaryColor = b.primaryColor; }
  if ('isOpen' in b) s.isOpen = !!b.isOpen;
  if ('paymentMethods' in b) {
    if (!Array.isArray(b.paymentMethods)) throw new HE(400, 'Moyens de paiement invalides.');
    const pm = b.paymentMethods.slice(0, 8).map((m) => ({ name: str(m?.name, 40), cash: !!m?.cash })).filter((m) => m.name);
    if (!pm.length) throw new HE(400, 'Il faut au moins un moyen de paiement.');
    s.paymentMethods = pm;
  }
  await S.set('settings', s);
  res.json(s);
}));

/* ---- Images : stockées dans la base (le client les réduit avant envoi) ---- */
function imageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
app.post('/api/admin/upload', A, express.json({ limit: '1.2mb' }), wrap(async (req, res) => {
  const data = String(req.body?.data || '');
  if (!data || data.length > 900000 || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HE(400, 'Image invalide ou trop lourde.');
  const buf = Buffer.from(data, 'base64');
  const ext = imageExt(buf);
  if (!ext) throw new HE(400, 'Format non supporté (JPG, PNG ou WebP).');
  const name = crypto.randomBytes(10).toString('hex') + '.' + ext;
  await S.hset('images', name, { t: ext, d: data });
  res.json({ url: '/uploads/' + name });
}));
app.get('/uploads/:name', wrap(async (req, res) => {
  if (S.needsRedis) throw new HE(503, 'Base de données non connectée.');
  const name = req.params.name;
  if (!/^[a-f0-9]{20}\.(jpg|png|webp)$/.test(name)) throw new HE(404, 'Introuvable.');
  const img = await S.hget('images', name);
  if (!img) throw new HE(404, 'Introuvable.');
  res.setHeader('Content-Type', MIME[img.t]);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Content-Security-Policy', "default-src 'none'");
  res.end(Buffer.from(img.d, 'base64'));
}));

/* ---- Catégories & produits ---- */
app.post('/api/admin/categories', A, wrap(async (req, res) => {
  const name = str(req.body?.name, 40);
  if (!name) throw new HE(400, 'Nom obligatoire.');
  const cats = await list('categories');
  const c = { id: uid(), name, order: Math.max(0, ...cats.map((x) => x.order)) + 1 };
  await S.hset('categories', c.id, c);
  res.json(c);
}));
app.put('/api/admin/categories/:id', A, wrap(async (req, res) => {
  const c = await S.hget('categories', req.params.id);
  if (!c) throw new HE(404, 'Introuvable.');
  if ('name' in req.body) { const n = str(req.body.name, 40); if (!n) throw new HE(400, 'Nom obligatoire.'); c.name = n; }
  if ('order' in req.body && Number.isFinite(Number(req.body.order))) c.order = Number(req.body.order);
  await S.hset('categories', c.id, c);
  res.json(c);
}));
app.delete('/api/admin/categories/:id', A, wrap(async (req, res) => {
  if ((await list('products')).some((p) => p.categoryId === req.params.id)) throw new HE(400, "Cette catégorie contient encore des produits. Déplacez-les ou supprimez-les d'abord.");
  await S.hdel('categories', req.params.id);
  res.json({ ok: true });
}));

async function readProduct(b, p) {
  const out = p || { id: uid(), pos: Date.now() };
  const cat = await S.hget('categories', b.categoryId);
  if (!cat) throw new HE(400, 'Choisissez une catégorie.');
  const name = str(b.name, 80); if (!name) throw new HE(400, 'Nom obligatoire.');
  const price = Math.round(Number(b.price)); if (!(price >= 0 && price <= 10000000)) throw new HE(400, 'Prix invalide.');
  const image = str(b.image, 300); if (image && !URL_RE.test(image)) throw new HE(400, 'Image invalide.');
  Object.assign(out, { categoryId: cat.id, name, description: str(b.description, 300), price, image, available: b.available !== false });
  return out;
}
app.post('/api/admin/products', A, wrap(async (req, res) => {
  const p = await readProduct(req.body || {});
  await S.hset('products', p.id, p);
  res.json(p);
}));
app.put('/api/admin/products/:id', A, wrap(async (req, res) => {
  const p = await S.hget('products', req.params.id);
  if (!p) throw new HE(404, 'Introuvable.');
  await readProduct({ ...p, ...req.body }, p);
  await S.hset('products', p.id, p);
  res.json(p);
}));
app.delete('/api/admin/products/:id', A, wrap(async (req, res) => {
  await S.hdel('products', req.params.id);
  res.json({ ok: true });
}));

/* ---- Commandes ---- */
const ADMIN_NEXT = {
  pending: ['accepted', 'rejected'], accepted: ['preparing', 'ready', 'cancelled'], preparing: ['ready', 'cancelled'],
  ready: ['delivered', 'cancelled'], delivering: ['delivered', 'cancelled'],
};
app.post('/api/admin/orders/:id/status', A, wrap(async (req, res) => {
  const status = req.body?.status;
  await mutateOrder(req.params.id, (o) => {
    if (!(ADMIN_NEXT[o.status] || []).includes(status)) throw new HE(400, 'Changement de statut impossible.');
    if (status === 'rejected') o.rejectReason = str(req.body?.reason, 200);
    pushStatus(o, status, status === 'rejected' ? o.rejectReason : '');
  });
  res.json({ ok: true });
}));
app.post('/api/admin/orders/:id/assign', A, wrap(async (req, res) => {
  const d = req.body?.driverId ? await S.hget('drivers', req.body.driverId) : null;
  if (req.body?.driverId && (!d || d.status !== 'active')) throw new HE(400, 'Livreur invalide.');
  await mutateOrder(req.params.id, (o) => {
    if (o.type !== 'delivery' || !['accepted', 'preparing', 'ready'].includes(o.status)) throw new HE(400, 'Assignation impossible pour cette commande.');
    o.driverId = d ? d.id : null;
    o.history.push({ s: o.status, at: Date.now(), note: d ? `Livreur assigné : ${d.name}` : 'Livreur retiré' });
  });
  res.json({ ok: true });
}));

/* ---- Avis ---- */
app.put('/api/admin/reviews/:id', A, wrap(async (req, res) => {
  const r = await S.hget('reviews', req.params.id);
  if (!r) throw new HE(404, 'Introuvable.');
  if (!['approved', 'rejected', 'pending'].includes(req.body?.status)) throw new HE(400, 'Statut invalide.');
  r.status = req.body.status;
  await S.hset('reviews', r.id, r); await bump();
  res.json(r);
}));
app.delete('/api/admin/reviews/:id', A, wrap(async (req, res) => {
  await S.hdel('reviews', req.params.id); await bump();
  res.json({ ok: true });
}));

/* ---- Livreurs ---- */
async function readNewDriver(b, status) {
  const name = str(b.name, 60), phone = str(b.phone, 20).replace(/\s+/g, ''), plate = str(b.plate, 20), pin = String(b.pin || '');
  if (!name) throw new HE(400, 'Le nom est obligatoire.');
  if (!PHONE_RE.test(phone)) throw new HE(400, 'Numéro de téléphone invalide.');
  if (!/^[0-9]{4,6}$/.test(pin)) throw new HE(400, 'Le code PIN doit contenir 4 à 6 chiffres.');
  if ((await list('drivers')).some((d) => d.phone === phone)) throw new HE(400, 'Ce numéro est déjà enregistré.');
  return { id: uid(), name, phone, plate, pin: hashPw(pin), status, online: false, createdAt: Date.now() };
}
app.post('/api/admin/drivers', A, wrap(async (req, res) => {
  const d = await readNewDriver(req.body || {}, 'active');
  await S.hset('drivers', d.id, d); await bump();
  res.json(pubDriver(d));
}));
app.put('/api/admin/drivers/:id', A, wrap(async (req, res) => {
  const d = await S.hget('drivers', req.params.id);
  if (!d) throw new HE(404, 'Introuvable.');
  if (!['active', 'blocked', 'pending'].includes(req.body?.status)) throw new HE(400, 'Statut invalide.');
  d.status = req.body.status;
  if (d.status !== 'active') d.online = false;
  await S.hset('drivers', d.id, d); await bump();
  res.json(pubDriver(d));
}));
app.delete('/api/admin/drivers/:id', A, wrap(async (req, res) => {
  if (Object.values(await S.hall('orders')).some((o) => o.driverId === req.params.id)) throw new HE(400, 'Ce livreur a une livraison en cours.');
  await S.hdel('drivers', req.params.id); await S.hdel('loc', req.params.id); await bump();
  res.json({ ok: true });
}));

/* ================= API livreur ================= */
app.post('/api/driver/register', wrap(async (req, res) => {
  if (!(await limit('dreg:' + req.ip, 5, 3600))) throw new HE(429, 'Trop de demandes. Réessayez plus tard.');
  const d = await readNewDriver(req.body || {}, 'pending');
  await S.hset('drivers', d.id, d); await bump();
  res.json({ ok: true });
}));
app.post('/api/driver/login', wrap(async (req, res) => {
  const phone = str(req.body?.phone, 20).replace(/\s+/g, '');
  if (!(await limit('dlogin:' + req.ip + phone, 8, 900))) throw new HE(429, 'Trop de tentatives. Patientez 15 minutes.');
  const d = (await list('drivers')).find((x) => x.phone === phone);
  if (!d || !checkPw(req.body?.pin, d.pin)) throw new HE(401, 'Téléphone ou code PIN incorrect.');
  if (d.status === 'pending') throw new HE(403, "Votre compte est en attente de validation par l'administrateur.");
  if (d.status === 'blocked') throw new HE(403, 'Votre compte est suspendu.');
  res.json({ token: await newSession('driver', d.id) });
}));
app.get('/api/driver/state', D, wrap(async (req, res) => {
  const d = req.driver;
  const [s, active, cloc] = await Promise.all([getSettings(), S.hall('orders'), S.hall('cloc')]);
  const all = Object.values(active).sort((a, b) => a.createdAt - b.createdAt);
  res.json({
    me: pubDriver(d),
    mine: all.filter((o) => o.driverId === d.id).map((o) => drvOrder(o, s, cloc)),
    available: all.filter(isDispatchable).map((o) => drvAvail(o, s)),
    shop: shopInfo(s),
  });
}));
app.post('/api/driver/online', D, wrap(async (req, res) => {
  const d = req.driver, on = !!req.body?.online;
  if (!on && Object.values(await S.hall('orders')).some((o) => o.driverId === d.id)) throw new HE(400, 'Terminez vos livraisons en cours avant de vous mettre hors ligne.');
  d.online = on;
  await S.hset('drivers', d.id, d); await bump();
  res.json({ online: d.online });
}));
app.post('/api/driver/location', D, wrap(async (req, res) => {
  const { lat, lng } = req.body || {};
  if (!validLat(lat) || !validLng(lng)) throw new HE(400, 'Position invalide.');
  await S.hset('loc', req.driver.id, { lat, lng, ts: Date.now() });
  res.json({ ok: true });
}));
app.post('/api/driver/orders/:id/accept', D, wrap(async (req, res) => {
  const d = req.driver;
  if (!d.online) throw new HE(400, 'Mettez-vous en ligne pour accepter une livraison.');
  const [s, active] = await Promise.all([getSettings(), S.hall('orders')]);
  if (Object.values(active).filter((x) => x.driverId === d.id).length >= MAX_ACTIVE_PER_DRIVER) throw new HE(400, `Maximum ${MAX_ACTIVE_PER_DRIVER} livraisons en même temps.`);
  const o = await mutateOrder(req.params.id, (o) => {
    if (!isDispatchable(o)) throw new HE(409, "Cette livraison n'est plus disponible.");
    o.driverId = d.id;
    o.history.push({ s: o.status, at: Date.now(), note: `Livreur : ${d.name}` });
  });
  res.json(drvOrder(o, s, null));
}));
function driverAction(from, to, note) {
  return wrap(async (req, res) => {
    await mutateOrder(req.params.id, (o) => {
      if (o.driverId !== req.driver.id) throw new HE(404, 'Commande introuvable.');
      if (!from.includes(o.status)) throw new HE(400, 'Action impossible pour le moment.');
      if (to) pushStatus(o, to, note);
      else { o.driverId = null; o.history.push({ s: o.status, at: Date.now(), note: "Le livreur s'est désisté" }); }
    });
    res.json({ ok: true });
  });
}
app.post('/api/driver/orders/:id/release', D, driverAction(['accepted', 'preparing', 'ready'], null));
app.post('/api/driver/orders/:id/pickup', D, driverAction(['ready'], 'delivering', 'Commande récupérée, en route'));
app.post('/api/driver/orders/:id/deliver', D, driverAction(['delivering'], 'delivered', 'Livrée'));

/* ================= Fichiers statiques (en local seulement : Vercel sert /public lui-même) ================= */
if (!process.env.VERCEL) {
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], setHeaders: (r) => r.setHeader('Cache-Control', 'no-cache') }));
}
app.use('/api', (req, res) => res.status(404).json({ error: 'Introuvable.' }));
app.use((err, req, res, next) => { // eslint-disable-line
  if (!(err instanceof HE)) console.error(err);
  const status = err.status || 500;
  res.status(status).json({ error: err instanceof HE || status === 503 ? err.message : status === 400 ? 'Requête invalide.' : 'Erreur serveur.' });
});

module.exports = app;
