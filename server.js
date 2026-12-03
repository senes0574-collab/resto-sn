'use strict';
/**
 * Serveur : API REST + Socket.IO (temps réel)
 * Stockage : fichier JSON (data/db.json) — simple à sauvegarder et à déplacer.
 */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* ================= Utilitaires ================= */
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

/* ================= Base de données ================= */
function seed() {
  const adminPw = process.env.ADMIN_PASSWORD || 'admin123';
  const cats = [
    { id: uid(), name: 'Plats', order: 1 },
    { id: uid(), name: 'Fast-food', order: 2 },
    { id: uid(), name: 'Boulangerie', order: 3 },
    { id: uid(), name: 'Boissons', order: 4 },
  ];
  const p = (ci, name, description, price) => ({ id: uid(), categoryId: cats[ci].id, name, description, price, image: '', available: true });
  return {
    settings: {
      name: 'Chez Kéwé',
      businessType: 'Restaurant',
      tagline: 'Savoureux, frais et livré chez vous',
      description: 'Commandez en ligne vos plats préférés. Nous préparons, un livreur moto vous apporte votre commande.',
      logo: '', heroImage: '',
      phone: '', whatsapp: '', address: 'Dakar, Sénégal', city: 'Dakar',
      openHours: 'Tous les jours, 8h - 23h',
      primaryColor: '#e85d04',
      currency: 'FCFA',
      deliveryFee: 1000, minOrder: 0,
      isOpen: true,
      lat: 14.7167, lng: -17.4677,
      footer: '', paymentInfo: '',
      facebook: '', instagram: '', tiktok: '',
      paymentMethods: [
        { name: 'Paiement à la livraison', cash: true },
        { name: 'Wave', cash: false },
        { name: 'Orange Money', cash: false },
      ],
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
    orders: [], reviews: [], drivers: [], sessions: {},
    admin: { ...hashPw(adminPw), mustChange: !process.env.ADMIN_PASSWORD },
  };
}

let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { db = null; }
if (!db) { db = seed(); writeDb(); }
function writeDb() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; try { writeDb(); } catch (e) { console.error('Sauvegarde impossible:', e.message); } }, 800);
}
function flush() { try { writeDb(); } catch {} }
process.on('SIGINT', () => { flush(); process.exit(0); });
process.on('SIGTERM', () => { flush(); process.exit(0); });

/* ================= Sessions & limites ================= */
function newSession(role, id) {
  const t = crypto.randomBytes(24).toString('hex');
  db.sessions[t] = { role, id, exp: Date.now() + 30 * 864e5 };
  save();
  return t;
}
function getSession(t) {
  const s = t && db.sessions[t];
  if (!s) return null;
  if (s.exp < Date.now()) { delete db.sessions[t]; return null; }
  return s;
}
const hits = new Map();
function limit(key, max, windowMs) {
  const now = Date.now();
  const h = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (h.length >= max) { hits.set(key, h); return false; }
  h.push(now); hits.set(key, h);
  return true;
}
setInterval(() => hits.clear(), 3600e3).unref();

/* ================= App ================= */
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 1e4 });
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self)');
  next();
});
app.use(express.json({ limit: '100kb' }));

const ACTIVE = ['pending', 'accepted', 'preparing', 'ready', 'delivering'];
const DRIVER_VISIBLE = ['accepted', 'preparing', 'ready', 'delivering'];
const MAX_ACTIVE_PER_DRIVER = 3;

const findOrderByCode = (c) => db.orders.find((o) => o.code === String(c || '').toUpperCase());
const findOrder = (id) => db.orders.find((o) => o.id === id);
const findDriver = (id) => db.drivers.find((d) => d.id === id);
const shopInfo = () => ({ name: db.settings.name, lat: db.settings.lat, lng: db.settings.lng, phone: db.settings.phone, address: db.settings.address });
const isCash = (o) => { const m = db.settings.paymentMethods.find((x) => x.name === o.payment); return m ? !!m.cash : /livraison|esp[eè]ces|cash/i.test(o.payment); };
const isDispatchable = (o) => o.type === 'delivery' && !o.driverId && ['accepted', 'preparing', 'ready'].includes(o.status);

/* ---------- Vues (ce que voit chaque rôle) ---------- */
function pubDriver(d) {
  return { id: d.id, name: d.name, phone: d.phone, plate: d.plate, status: d.status, online: !!d.online, lat: d.lat ?? null, lng: d.lng ?? null, lastSeen: d.lastSeen || null, createdAt: d.createdAt };
}
function adminOrder(o) {
  const d = o.driverId ? findDriver(o.driverId) : null;
  return { ...o, driver: d ? pubDriver(d) : null };
}
function pubOrder(o) {
  const d = o.driverId ? findDriver(o.driverId) : null;
  const showDriver = d && DRIVER_VISIBLE.includes(o.status);
  return {
    code: o.code, type: o.type, status: o.status, items: o.items, subtotal: o.subtotal, fee: o.fee, total: o.total,
    payment: o.payment, address: o.address, createdAt: o.createdAt, history: o.history, rejectReason: o.rejectReason || '',
    driver: showDriver ? { name: d.name, phone: d.phone, plate: d.plate, lat: d.lat ?? null, lng: d.lng ?? null, lastSeen: d.lastSeen || null } : null,
    customer: validLat(o.lat) && validLng(o.lng) ? { lat: o.lat, lng: o.lng } : null,
    shop: shopInfo(),
  };
}
function drvOrder(o) { // commande acceptée par ce livreur : infos complètes
  return {
    id: o.id, code: o.code, status: o.status, name: o.name, phone: o.phone, address: o.address, note: o.note,
    items: o.items, total: o.total, fee: o.fee, payment: o.payment, cash: isCash(o), createdAt: o.createdAt,
    lat: validLat(o.lat) ? o.lat : null, lng: validLng(o.lng) ? o.lng : null,
  };
}
function drvAvail(o) { // commande disponible : infos limitées (pas de nom ni de téléphone)
  const s = db.settings;
  const hasPos = validLat(o.lat) && validLng(o.lng);
  return {
    id: o.id, code: o.code, status: o.status, address: o.address, itemCount: o.items.reduce((n, i) => n + i.qty, 0),
    total: o.total, fee: o.fee, payment: o.payment, cash: isCash(o), createdAt: o.createdAt,
    distKm: hasPos ? Math.round(distKm(s.lat, s.lng, o.lat, o.lng) * 10) / 10 : null,
  };
}
function broadcast(o) {
  io.to('admin').emit('order:update', adminOrder(o));
  io.to('order:' + o.id).emit('order:update', pubOrder(o));
  if (o.driverId) io.to('driver:' + o.driverId).emit('order:update', drvOrder(o));
  io.to('drivers').emit('drivers:refresh');
}
function setStatus(o, status, note) {
  o.status = status;
  o.history.push({ s: status, at: Date.now(), note: note || '' });
  save();
  broadcast(o);
}

/* ---------- Authentification ---------- */
const auth = (role) => (req, res, next) => {
  const h = req.headers.authorization || '';
  const s = getSession(h.startsWith('Bearer ') ? h.slice(7) : '');
  if (!s || s.role !== role) return res.status(401).json({ error: 'Session expirée. Reconnectez-vous.' });
  req.session = s;
  if (role === 'driver') {
    const d = findDriver(s.id);
    if (!d || d.status !== 'active') return res.status(403).json({ error: "Compte non actif. Contactez l'administrateur." });
    req.driver = d;
  }
  next();
};
const A = auth('admin');
const D = auth('driver');

/* ================= API publique ================= */
app.get('/api/public', (req, res) => {
  const approved = db.reviews.filter((r) => r.status === 'approved');
  const avg = approved.length ? approved.reduce((n, r) => n + r.rating, 0) / approved.length : 0;
  res.json({
    settings: db.settings,
    categories: [...db.categories].sort((a, b) => a.order - b.order),
    products: db.products,
    reviews: approved.slice(-30).reverse().map((r) => ({ name: r.name, rating: r.rating, comment: r.comment, createdAt: r.createdAt, verified: !!r.verified })),
    rating: { avg: Math.round(avg * 10) / 10, count: approved.length },
  });
});

app.post('/api/orders', (req, res) => {
  if (!limit('order:' + req.ip, 10, 3600e3)) return res.status(429).json({ error: 'Trop de commandes. Réessayez plus tard.' });
  const s = db.settings;
  if (!s.isOpen) return res.status(400).json({ error: 'Nous sommes fermés pour le moment.' });
  const b = req.body || {};
  const type = b.type === 'pickup' ? 'pickup' : 'delivery';
  const name = str(b.name, 60), phone = str(b.phone, 20), address = str(b.address, 200), note = str(b.note, 300);
  if (!name) return res.status(400).json({ error: 'Votre nom est obligatoire.' });
  if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Numéro de téléphone invalide.' });
  if (type === 'delivery' && address.length < 3) return res.status(400).json({ error: "L'adresse de livraison est obligatoire." });
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40) return res.status(400).json({ error: 'Votre panier est vide.' });

  const items = [];
  for (const it of b.items) {
    const p = db.products.find((x) => x.id === it.id);
    const qty = Math.floor(Number(it.qty));
    if (!p || !p.available) return res.status(400).json({ error: 'Un article du panier n\'est plus disponible.' });
    if (!(qty >= 1 && qty <= 50)) return res.status(400).json({ error: 'Quantité invalide.' });
    const ex = items.find((x) => x.id === p.id);
    if (ex) ex.qty = Math.min(50, ex.qty + qty); else items.push({ id: p.id, name: p.name, price: p.price, qty });
  }
  const subtotal = items.reduce((n, i) => n + i.price * i.qty, 0);
  if (subtotal < s.minOrder) return res.status(400).json({ error: `Commande minimum : ${s.minOrder} ${s.currency}.` });
  const fee = type === 'delivery' ? s.deliveryFee : 0;
  const payment = s.paymentMethods.find((m) => m.name === b.payment)?.name || s.paymentMethods[0]?.name || 'Paiement à la livraison';
  const o = {
    id: uid(), code: newCode(), createdAt: Date.now(), type, name, phone, address, note, payment,
    items, subtotal, fee, total: subtotal + fee,
    lat: type === 'delivery' && validLat(b.lat) && validLng(b.lng) ? b.lat : null,
    lng: type === 'delivery' && validLat(b.lat) && validLng(b.lng) ? b.lng : null,
    status: 'pending', driverId: null, rejectReason: '',
    history: [{ s: 'pending', at: Date.now(), note: '' }],
  };
  db.orders.push(o);
  save();
  io.to('admin').emit('order:new', adminOrder(o));
  res.json({ code: o.code });
});

app.get('/api/orders/:code', (req, res) => {
  if (!limit('track:' + req.ip, 120, 600e3)) return res.status(429).json({ error: 'Trop de requêtes.' });
  const o = findOrderByCode(req.params.code);
  if (!o) return res.status(404).json({ error: 'Commande introuvable. Vérifiez votre code.' });
  res.json(pubOrder(o));
});

app.post('/api/orders/:code/cancel', (req, res) => {
  const o = findOrderByCode(req.params.code);
  if (!o) return res.status(404).json({ error: 'Commande introuvable.' });
  if (o.status !== 'pending') return res.status(400).json({ error: 'Cette commande est déjà en cours de traitement. Appelez-nous pour l\'annuler.' });
  setStatus(o, 'cancelled', 'Annulée par le client');
  res.json({ ok: true });
});

app.post('/api/reviews', (req, res) => {
  if (!limit('review:' + req.ip, 5, 3600e3)) return res.status(429).json({ error: 'Trop d\'avis envoyés. Réessayez plus tard.' });
  const b = req.body || {};
  const name = str(b.name, 40), comment = str(b.comment, 500), rating = Math.round(Number(b.rating));
  if (!name || !comment) return res.status(400).json({ error: 'Nom et commentaire obligatoires.' });
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Note invalide.' });
  const o = b.code ? findOrderByCode(b.code) : null;
  const r = { id: uid(), name, comment, rating, status: 'pending', createdAt: Date.now(), verified: !!(o && o.status === 'delivered') };
  db.reviews.push(r);
  save();
  io.to('admin').emit('review:new', r);
  res.json({ ok: true });
});

/* ================= API admin ================= */
app.post('/api/admin/login', (req, res) => {
  if (!limit('alogin:' + req.ip, 8, 15 * 60e3)) return res.status(429).json({ error: 'Trop de tentatives. Patientez 15 minutes.' });
  if (!checkPw(req.body?.password, db.admin)) return res.status(401).json({ error: 'Mot de passe incorrect.' });
  res.json({ token: newSession('admin', 'admin'), mustChange: !!db.admin.mustChange });
});

app.get('/api/admin/state', A, (req, res) => {
  res.json({
    settings: db.settings,
    categories: [...db.categories].sort((a, b) => a.order - b.order),
    products: db.products,
    orders: db.orders.slice(-400).reverse().map(adminOrder),
    reviews: [...db.reviews].reverse(),
    drivers: db.drivers.map(pubDriver),
    mustChange: !!db.admin.mustChange,
  });
});

app.post('/api/admin/password', A, (req, res) => {
  const { current, next } = req.body || {};
  if (!checkPw(current, db.admin)) return res.status(400).json({ error: 'Mot de passe actuel incorrect.' });
  if (String(next || '').length < 8) return res.status(400).json({ error: 'Le nouveau mot de passe doit faire au moins 8 caractères.' });
  db.admin = { ...hashPw(next), mustChange: false };
  save();
  res.json({ ok: true });
});

const S_STR = { name: 80, businessType: 40, tagline: 160, description: 600, phone: 30, whatsapp: 30, address: 200, city: 60, openHours: 160, footer: 200, paymentInfo: 300, currency: 10 };
const S_URL = ['logo', 'heroImage', 'facebook', 'instagram', 'tiktok'];
const S_NUM = { deliveryFee: [0, 100000], minOrder: [0, 1000000], lat: [-90, 90], lng: [-180, 180] };
app.put('/api/admin/settings', A, (req, res) => {
  const b = req.body || {}, s = db.settings;
  for (const [k, max] of Object.entries(S_STR)) if (k in b) s[k] = str(b[k], max);
  if (!s.name) s.name = 'Mon restaurant';
  if (!s.currency) s.currency = 'FCFA';
  for (const k of S_URL) if (k in b) { const v = str(b[k], 300); if (v && !URL_RE.test(v)) return res.status(400).json({ error: `Lien invalide pour « ${k} ».` }); s[k] = v; }
  for (const [k, [lo, hi]] of Object.entries(S_NUM)) if (k in b) { const n = Number(b[k]); if (!Number.isFinite(n) || n < lo || n > hi) return res.status(400).json({ error: `Valeur invalide pour « ${k} ».` }); s[k] = n; }
  if ('primaryColor' in b) { if (!/^#[0-9a-fA-F]{6}$/.test(b.primaryColor)) return res.status(400).json({ error: 'Couleur invalide.' }); s.primaryColor = b.primaryColor; }
  if ('isOpen' in b) s.isOpen = !!b.isOpen;
  if ('paymentMethods' in b) {
    if (!Array.isArray(b.paymentMethods)) return res.status(400).json({ error: 'Moyens de paiement invalides.' });
    const pm = b.paymentMethods.slice(0, 8).map((m) => ({ name: str(m?.name, 40), cash: !!m?.cash })).filter((m) => m.name);
    if (!pm.length) return res.status(400).json({ error: 'Il faut au moins un moyen de paiement.' });
    s.paymentMethods = pm;
  }
  save();
  io.emit('settings:update');
  res.json(s);
});

/* ---- Upload d'images ---- */
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } });
function imageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
app.post('/api/admin/upload', A, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Image trop lourde (3 Mo max).' : 'Envoi impossible.' });
    const ext = req.file && imageExt(req.file.buffer);
    if (!ext) return res.status(400).json({ error: 'Format non supporté (JPG, PNG ou WebP).' });
    const name = crypto.randomBytes(10).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), req.file.buffer);
    res.json({ url: '/uploads/' + name });
  });
});

/* ---- Catégories & produits ---- */
app.post('/api/admin/categories', A, (req, res) => {
  const name = str(req.body?.name, 40);
  if (!name) return res.status(400).json({ error: 'Nom obligatoire.' });
  const c = { id: uid(), name, order: Math.max(0, ...db.categories.map((x) => x.order)) + 1 };
  db.categories.push(c); save(); res.json(c);
});
app.put('/api/admin/categories/:id', A, (req, res) => {
  const c = db.categories.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Introuvable.' });
  if ('name' in req.body) { const n = str(req.body.name, 40); if (!n) return res.status(400).json({ error: 'Nom obligatoire.' }); c.name = n; }
  if ('order' in req.body && Number.isFinite(Number(req.body.order))) c.order = Number(req.body.order);
  save(); res.json(c);
});
app.delete('/api/admin/categories/:id', A, (req, res) => {
  if (db.products.some((p) => p.categoryId === req.params.id)) return res.status(400).json({ error: 'Cette catégorie contient encore des produits. Déplacez-les ou supprimez-les d\'abord.' });
  db.categories = db.categories.filter((c) => c.id !== req.params.id); save(); res.json({ ok: true });
});

function readProduct(b, p) {
  const out = p || { id: uid() };
  const cat = db.categories.find((c) => c.id === b.categoryId);
  if (!cat) return { error: 'Choisissez une catégorie.' };
  const name = str(b.name, 80); if (!name) return { error: 'Nom obligatoire.' };
  const price = Math.round(Number(b.price)); if (!(price >= 0 && price <= 10000000)) return { error: 'Prix invalide.' };
  const image = str(b.image, 300); if (image && !URL_RE.test(image)) return { error: 'Image invalide.' };
  Object.assign(out, { categoryId: cat.id, name, description: str(b.description, 300), price, image, available: b.available !== false });
  return { p: out };
}
app.post('/api/admin/products', A, (req, res) => {
  const r = readProduct(req.body || {}); if (r.error) return res.status(400).json({ error: r.error });
  db.products.push(r.p); save(); res.json(r.p);
});
app.put('/api/admin/products/:id', A, (req, res) => {
  const p = db.products.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Introuvable.' });
  const r = readProduct({ ...p, ...req.body }, p); if (r.error) return res.status(400).json({ error: r.error });
  save(); res.json(p);
});
app.delete('/api/admin/products/:id', A, (req, res) => {
  db.products = db.products.filter((p) => p.id !== req.params.id); save(); res.json({ ok: true });
});

/* ---- Commandes ---- */
const ADMIN_NEXT = {
  pending: ['accepted', 'rejected'],
  accepted: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['delivered', 'cancelled'],
  delivering: ['delivered', 'cancelled'],
};
app.post('/api/admin/orders/:id/status', A, (req, res) => {
  const o = findOrder(req.params.id);
  if (!o) return res.status(404).json({ error: 'Commande introuvable.' });
  const status = req.body?.status;
  if (!(ADMIN_NEXT[o.status] || []).includes(status)) return res.status(400).json({ error: 'Changement de statut impossible.' });
  if (status === 'rejected') o.rejectReason = str(req.body?.reason, 200);
  setStatus(o, status, status === 'rejected' ? o.rejectReason : '');
  res.json(adminOrder(o));
});
app.post('/api/admin/orders/:id/assign', A, (req, res) => {
  const o = findOrder(req.params.id);
  if (!o || o.type !== 'delivery' || !['accepted', 'preparing', 'ready'].includes(o.status)) return res.status(400).json({ error: 'Assignation impossible pour cette commande.' });
  const d = req.body?.driverId ? findDriver(req.body.driverId) : null;
  if (req.body?.driverId && (!d || d.status !== 'active')) return res.status(400).json({ error: 'Livreur invalide.' });
  const prev = o.driverId;
  o.driverId = d ? d.id : null;
  o.history.push({ s: o.status, at: Date.now(), note: d ? `Livreur assigné : ${d.name}` : 'Livreur retiré' });
  if (prev && prev !== o.driverId) io.to('driver:' + prev).emit('drivers:refresh');
  save(); broadcast(o);
  res.json(adminOrder(o));
});

/* ---- Avis ---- */
app.put('/api/admin/reviews/:id', A, (req, res) => {
  const r = db.reviews.find((x) => x.id === req.params.id);
  if (!r) return res.status(404).json({ error: 'Introuvable.' });
  if (!['approved', 'rejected', 'pending'].includes(req.body?.status)) return res.status(400).json({ error: 'Statut invalide.' });
  r.status = req.body.status; save(); res.json(r);
});
app.delete('/api/admin/reviews/:id', A, (req, res) => {
  db.reviews = db.reviews.filter((r) => r.id !== req.params.id); save(); res.json({ ok: true });
});

/* ---- Livreurs ---- */
app.post('/api/admin/drivers', A, (req, res) => {
  const r = readNewDriver(req.body || {}, 'active'); if (r.error) return res.status(400).json({ error: r.error });
  db.drivers.push(r.d); save(); res.json(pubDriver(r.d));
});
app.put('/api/admin/drivers/:id', A, (req, res) => {
  const d = findDriver(req.params.id);
  if (!d) return res.status(404).json({ error: 'Introuvable.' });
  if (!['active', 'blocked', 'pending'].includes(req.body?.status)) return res.status(400).json({ error: 'Statut invalide.' });
  d.status = req.body.status;
  if (d.status !== 'active') {
    d.online = false;
    for (const [t, s] of Object.entries(db.sessions)) if (s.role === 'driver' && s.id === d.id) delete db.sessions[t];
  }
  save(); io.to('admin').emit('drivers:changed'); res.json(pubDriver(d));
});
app.delete('/api/admin/drivers/:id', A, (req, res) => {
  if (db.orders.some((o) => o.driverId === req.params.id && ACTIVE.includes(o.status))) return res.status(400).json({ error: 'Ce livreur a une livraison en cours.' });
  db.drivers = db.drivers.filter((d) => d.id !== req.params.id); save(); res.json({ ok: true });
});

/* ================= API livreur ================= */
function readNewDriver(b, status) {
  const name = str(b.name, 60), phone = str(b.phone, 20).replace(/\s+/g, ''), plate = str(b.plate, 20), pin = String(b.pin || '');
  if (!name) return { error: 'Le nom est obligatoire.' };
  if (!PHONE_RE.test(phone)) return { error: 'Numéro de téléphone invalide.' };
  if (!/^[0-9]{4,6}$/.test(pin)) return { error: 'Le code PIN doit contenir 4 à 6 chiffres.' };
  if (db.drivers.some((d) => d.phone === phone)) return { error: 'Ce numéro est déjà enregistré.' };
  return { d: { id: uid(), name, phone, plate, pin: hashPw(pin), status, online: false, lat: null, lng: null, lastSeen: null, createdAt: Date.now() } };
}
app.post('/api/driver/register', (req, res) => {
  if (!limit('dreg:' + req.ip, 5, 3600e3)) return res.status(429).json({ error: 'Trop de demandes. Réessayez plus tard.' });
  const r = readNewDriver(req.body || {}, 'pending'); if (r.error) return res.status(400).json({ error: r.error });
  db.drivers.push(r.d); save();
  io.to('admin').emit('drivers:changed');
  res.json({ ok: true });
});
app.post('/api/driver/login', (req, res) => {
  const phone = str(req.body?.phone, 20).replace(/\s+/g, '');
  if (!limit('dlogin:' + req.ip + phone, 8, 15 * 60e3)) return res.status(429).json({ error: 'Trop de tentatives. Patientez 15 minutes.' });
  const d = db.drivers.find((x) => x.phone === phone);
  if (!d || !checkPw(req.body?.pin, d.pin)) return res.status(401).json({ error: 'Téléphone ou code PIN incorrect.' });
  if (d.status === 'pending') return res.status(403).json({ error: "Votre compte est en attente de validation par l'administrateur." });
  if (d.status === 'blocked') return res.status(403).json({ error: 'Votre compte est suspendu.' });
  res.json({ token: newSession('driver', d.id) });
});
app.get('/api/driver/state', D, (req, res) => {
  const d = req.driver;
  res.json({
    me: pubDriver(d),
    mine: db.orders.filter((o) => o.driverId === d.id && ACTIVE.includes(o.status)).map(drvOrder),
    available: db.orders.filter(isDispatchable).map(drvAvail),
    shop: shopInfo(),
  });
});
app.post('/api/driver/online', D, (req, res) => {
  const d = req.driver, on = !!req.body?.online;
  if (!on && db.orders.some((o) => o.driverId === d.id && ACTIVE.includes(o.status))) return res.status(400).json({ error: 'Terminez vos livraisons en cours avant de vous mettre hors ligne.' });
  d.online = on; save();
  io.to('admin').emit('drivers:changed');
  res.json({ online: d.online });
});
function driverOrder(req, res, from, to, note) {
  const o = findOrder(req.params.id);
  if (!o || o.driverId !== req.driver.id) { res.status(404).json({ error: 'Commande introuvable.' }); return null; }
  if (!from.includes(o.status)) { res.status(400).json({ error: 'Action impossible pour le moment.' }); return null; }
  if (to) setStatus(o, to, note);
  return o;
}
app.post('/api/driver/orders/:id/accept', D, (req, res) => {
  const d = req.driver;
  if (!d.online) return res.status(400).json({ error: 'Mettez-vous en ligne pour accepter une livraison.' });
  const o = findOrder(req.params.id);
  if (!o || !isDispatchable(o)) return res.status(409).json({ error: 'Cette livraison n\'est plus disponible.' });
  if (db.orders.filter((x) => x.driverId === d.id && ACTIVE.includes(x.status)).length >= MAX_ACTIVE_PER_DRIVER) return res.status(400).json({ error: `Maximum ${MAX_ACTIVE_PER_DRIVER} livraisons en même temps.` });
  o.driverId = d.id;
  o.history.push({ s: o.status, at: Date.now(), note: `Livreur : ${d.name}` });
  save(); broadcast(o);
  res.json(drvOrder(o));
});
app.post('/api/driver/orders/:id/release', D, (req, res) => {
  const o = driverOrder(req, res, ['accepted', 'preparing', 'ready']); if (!o) return;
  o.driverId = null;
  o.history.push({ s: o.status, at: Date.now(), note: 'Le livreur s\'est désisté' });
  save(); broadcast(o);
  io.to('driver:' + req.driver.id).emit('drivers:refresh');
  res.json({ ok: true });
});
app.post('/api/driver/orders/:id/pickup', D, (req, res) => {
  const o = driverOrder(req, res, ['ready'], 'delivering', 'Commande récupérée, en route'); if (!o) return;
  res.json(drvOrder(o));
});
app.post('/api/driver/orders/:id/deliver', D, (req, res) => {
  const o = driverOrder(req, res, ['delivering'], 'delivered', 'Livrée'); if (!o) return;
  res.json({ ok: true });
});

/* ================= Fichiers statiques ================= */
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', immutable: true, setHeaders: (r) => r.setHeader('Content-Security-Policy', "default-src 'none'") }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], setHeaders: (r) => r.setHeader('Cache-Control', 'no-cache') }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Introuvable.' }));
app.use((err, req, res, next) => { // eslint-disable-line
  console.error(err);
  res.status(err.status || 500).json({ error: err.status === 400 ? 'Requête invalide.' : 'Erreur serveur.' });
});

/* ================= Temps réel (Socket.IO) ================= */
io.use((socket, next) => {
  const { token, code } = socket.handshake.auth || {};
  if (token) {
    const s = getSession(token);
    if (!s) return next(new Error('auth'));
    if (s.role === 'driver') { const d = findDriver(s.id); if (!d || d.status !== 'active') return next(new Error('auth')); }
    socket.data = { role: s.role, id: s.id };
    return next();
  }
  if (code) {
    const o = findOrderByCode(code);
    if (!o) return next(new Error('code'));
    socket.data = { role: 'customer', orderId: o.id };
    return next();
  }
  next(new Error('auth'));
});

io.on('connection', (socket) => {
  const { role, id, orderId } = socket.data;
  if (role === 'admin') socket.join('admin');
  if (role === 'driver') { socket.join('drivers'); socket.join('driver:' + id); }
  if (role === 'customer') socket.join('order:' + orderId);

  let lastLoc = 0;
  socket.on('driver:location', (p) => {
    if (role !== 'driver' || !p || !validLat(p.lat) || !validLng(p.lng)) return;
    const now = Date.now();
    if (now - lastLoc < 1500) return;
    lastLoc = now;
    const d = findDriver(id);
    if (!d || d.status !== 'active') return;
    d.lat = p.lat; d.lng = p.lng; d.lastSeen = now;
    save();
    const payload = { driverId: d.id, lat: p.lat, lng: p.lng, ts: now };
    io.to('admin').emit('driver:moved', payload);
    for (const o of db.orders) {
      if (o.driverId === d.id && DRIVER_VISIBLE.includes(o.status)) io.to('order:' + o.id).emit('driver:moved', payload);
    }
  });

  socket.on('customer:location', (p) => {
    if (role !== 'customer' || !p || !validLat(p.lat) || !validLng(p.lng)) return;
    const now = Date.now();
    if (now - lastLoc < 1500) return;
    lastLoc = now;
    const o = findOrder(orderId);
    if (!o || o.type !== 'delivery' || !ACTIVE.includes(o.status)) return;
    o.lat = p.lat; o.lng = p.lng;
    save();
    const payload = { orderId: o.id, lat: p.lat, lng: p.lng, ts: now };
    io.to('admin').emit('customer:moved', payload);
    if (o.driverId) io.to('driver:' + o.driverId).emit('customer:moved', payload);
  });
});

server.listen(PORT, () => {
  console.log(`\n  ✅ ${db.settings.name} — serveur démarré sur http://localhost:${PORT}`);
  console.log(`     Site client : http://localhost:${PORT}/`);
  console.log(`     Admin       : http://localhost:${PORT}/admin`);
  console.log(`     Livreurs    : http://localhost:${PORT}/livreur`);
  if (db.admin.mustChange) console.log('\n  ⚠️  Mot de passe admin par défaut : admin123 — changez-le dès la première connexion (ou définissez ADMIN_PASSWORD).\n');
});
