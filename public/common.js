/* Fonctions communes à toutes les pages */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let CUR = 'FCFA';
const money = (n) => Number(n || 0).toLocaleString('fr-FR') + ' ' + CUR;
const fmtTime = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (t) => new Date(t).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' }) + ' ' + fmtTime(t);

async function api(url, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  let r;
  try { r = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }); }
  catch { throw Object.assign(new Error('Connexion impossible. Vérifiez votre internet.'), { status: 0 }); }
  let j = {};
  try { j = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(j.error || 'Une erreur est survenue.'), { status: r.status });
  return j;
}

function toast(msg, type = '') {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + type; t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), 3800);
}

function modal(html, onMount) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog">${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  document.body.appendChild(bg);
  if (onMount) onMount($('.modal', bg), close);
  return close;
}

function applyTheme(s) {
  CUR = s.currency || 'FCFA';
  if (s.primaryColor) document.documentElement.style.setProperty('--primary', s.primaryColor);
  if (s.logo) {
    let l = $('link[rel=icon]');
    if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
    l.href = s.logo;
  }
}

function logoHtml(s, cls = '') {
  return s.logo
    ? `<img src="${esc(s.logo)}" alt="" class="${cls}">`
    : `<span class="logo-ph">${esc((s.name || '?').trim().charAt(0).toUpperCase())}</span>`;
}

/* Sons / vibrations (alerte nouvelle commande) */
let _ac;
function beep(times = 2) {
  try {
    _ac = _ac || new (window.AudioContext || window.webkitAudioContext)();
    for (let i = 0; i < times; i++) {
      const o = _ac.createOscillator(), g = _ac.createGain();
      o.connect(g); g.connect(_ac.destination);
      o.frequency.value = 880; g.gain.value = 0.15;
      o.start(_ac.currentTime + i * 0.3); o.stop(_ac.currentTime + i * 0.3 + 0.18);
    }
  } catch {}
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch {}
}
document.addEventListener('click', () => { try { _ac = _ac || new (window.AudioContext || window.webkitAudioContext)(); _ac.resume(); } catch {} }, { once: true });

/* Cartes (Leaflet / OpenStreetMap) */
const pinIcon = (emoji) => L.divIcon({ html: `<div class="pin">${emoji}</div>`, className: '', iconSize: [36, 36], iconAnchor: [18, 18] });
function newMap(el, lat = 14.7167, lng = -17.4677, zoom = 13) {
  const m = L.map(el, { zoomControl: true }).setView([lat, lng], zoom);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
  return m;
}
function setMarker(map, store, key, emoji, lat, lng, label) {
  if (lat == null || lng == null) { if (store[key]) { map.removeLayer(store[key]); delete store[key]; } return; }
  if (store[key]) store[key].setLatLng([lat, lng]);
  else store[key] = L.marker([lat, lng], { icon: pinIcon(emoji), title: label || '' }).addTo(map);
}
function fitMarkers(map, store) {
  const pts = Object.values(store).map((m) => m.getLatLng());
  if (!pts.length) return;
  if (pts.length === 1) map.setView(pts[0], 15);
  else map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
}
const navLink = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
const telLink = (p) => 'tel:' + String(p || '').replace(/[^\d+]/g, '');
const waLink = (p, text = '') => 'https://wa.me/' + String(p || '').replace(/\D/g, '') + (text ? '?text=' + encodeURIComponent(text) : '');

function getPosition(opts = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('La géolocalisation n\'est pas disponible sur cet appareil.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      (e) => reject(new Error(e.code === 1 ? 'Autorisez la localisation dans votre navigateur.' : 'Position introuvable. Réessayez.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000, ...opts }
    );
  });
}

const STATUS_LABEL = {
  pending: 'En attente de confirmation', accepted: 'Acceptée', preparing: 'En préparation', ready: 'Prête',
  delivering: 'En route', delivered: 'Livrée', rejected: 'Refusée', cancelled: 'Annulée',
};
const STATUS_BADGE = { pending: 'warn', accepted: '', preparing: '', ready: '', delivering: '', delivered: 'ok', rejected: 'bad', cancelled: 'bad' };

/* Actualisation régulière (remplace les WebSockets, qui n'existent pas sur Vercel).
   fn() est rappelée toutes les `ms` millisecondes (3x plus lentement si l'onglet est caché). */
function poller(fn, ms) {
  let stopped = false, timer = null;
  const every = () => (typeof ms === 'function' ? ms() : ms) * (document.hidden ? 3 : 1);
  const tick = async () => {
    if (stopped) return;
    try { await fn(); } catch {}
    if (!stopped) timer = setTimeout(tick, every());
  };
  timer = setTimeout(tick, every());
  return { stop() { stopped = true; clearTimeout(timer); }, now() { clearTimeout(timer); return tick(); } };
}

/* Réduit une image avant l'envoi (limite Vercel + base de données) → renvoie du base64 sans préfixe */
async function shrinkImage(file, maxSide = 1000) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Image illisible.')); i.src = url; });
    let scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    for (let attempt = 0; attempt < 5; attempt++) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      let out = c.toDataURL('image/webp', 0.82);
      if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', 0.82);
      const b64 = out.split(',')[1];
      if (b64.length < 800000) return b64;
      scale *= 0.7;
    }
    throw new Error('Image trop lourde, choisissez-en une plus petite.');
  } finally { URL.revokeObjectURL(url); }
}
