/* Espace livreur (moto-taxi) */
let TOKEN = localStorage.getItem('driverToken') || '';
let ST = null;              // { me, mine, available, shop }
let view = 'mine';
let watchId = null, wakeLock = null, lastPost = 0, poll = null;
let myPos = null;
const maps = {};            // orderId -> { map, markers }

const call = (url, method = 'GET', body) => api(url, { method, body, token: TOKEN });

/* ---------- connexion / inscription (chaque livreur appartient à une boutique) ---------- */
const urlShop = (new URLSearchParams(location.search).get('boutique') || '').toLowerCase();
let slugV = urlShop || localStorage.getItem('driverShop') || '';
$('#sSlug').value = slugV;
let nameTimer = null;
async function showShopName() {
  const v = $('#sSlug').value.trim().toLowerCase(), el = $('#sName');
  clearTimeout(nameTimer);
  if (!v) { el.textContent = 'Demandez le code ou le lien « livreur » à la boutique.'; return; }
  nameTimer = setTimeout(async () => {
    try { const r = await api('/api/s/' + encodeURIComponent(v) + '/public'); if ($('#sSlug').value.trim().toLowerCase() !== v) return; el.textContent = '🏪 ' + r.settings.name; el.style.color = 'var(--ok)'; applyTheme(r.settings); }
    catch { el.textContent = '❌ Boutique introuvable'; el.style.color = 'var(--bad)'; }
  }, 300);
}
$('#sSlug').oninput = showShopName; showShopName();
const shopCode = () => $('#sSlug').value.trim().toLowerCase();
$$('#auth .seg button').forEach((b) => b.onclick = () => {
  $$('#auth .seg button').forEach((x) => x.classList.toggle('on', x === b));
  $('#loginForm').classList.toggle('hidden', b.dataset.m !== 'login');
  $('#regForm').classList.toggle('hidden', b.dataset.m !== 'register');
});
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api('/api/driver/login', { method: 'POST', body: { slug: shopCode(), phone: $('#lPhone').value, pin: $('#lPin').value } }); TOKEN = r.token; localStorage.setItem('driverToken', TOKEN); localStorage.setItem('driverShop', shopCode()); start(); }
  catch (err) { toast(err.message, 'err'); }
};
$('#regForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/driver/register', { method: 'POST', body: { slug: shopCode(), name: $('#rName').value, phone: $('#rPhone').value, plate: $('#rPlate').value, pin: $('#rPin').value } });
    localStorage.setItem('driverShop', shopCode());
    toast('Demande envoyée ✔ Attendez la validation de la boutique.', 'ok'); e.target.reset(); $('#auth .seg button[data-m=login]').click();
  } catch (err) { toast(err.message, 'err'); }
};
$('#logout').onclick = async () => {
  if (ST?.me.online) { try { await call('/api/driver/online', 'POST', { online: false }); } catch (e) { return toast(e.message, 'err'); } }
  localStorage.removeItem('driverToken'); location.reload();
};

async function start() {
  try { await refresh(); }
  catch (e) { if (e.status === 401 || e.status === 403) localStorage.removeItem('driverToken'); $('#auth').classList.remove('hidden'); $('#app').classList.add('hidden'); if (TOKEN && e.status === 403) toast(e.message, 'err'); return; }
  applyTheme(ST.shop);
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  startPoll();
  if (ST.me.online) startGps();
  render();
}

async function refresh() { ST = await call('/api/driver/state'); }
async function reload() { try { await refresh(); render(); } catch (e) { if (e.status === 401 || e.status === 403) { localStorage.removeItem('driverToken'); location.reload(); } } }

const sig = () => JSON.stringify([ST.me.online, ST.mine.map((o) => [o.id, o.status]), ST.available.map((o) => o.id)]);
function startPoll() {
  if (poll) poll.stop();
  poll = poller(async () => {
    const prevAvail = ST ? ST.available.length : 0, prevSig = ST ? sig() : '';
    try { await refresh(); }
    catch (e) { if (e.status === 401 || e.status === 403) { localStorage.removeItem('driverToken'); location.reload(); } return; }
    if (sig() !== prevSig) {
      if (ST.me.online && ST.available.length > prevAvail) { beep(3); toast('🔔 Nouvelle livraison disponible !', 'ok'); }
      render();
    } else ST.mine.forEach(drawMap); // même liste : on ne déplace que les repères
  }, () => (ST && ST.mine.length ? 5000 : 8000)); // actualisation toutes les 5 à 8 s
}

/* ---------- GPS ---------- */
function startGps() {
  if (watchId !== null) return;
  if (!navigator.geolocation) { $('#gpsInfo').textContent = '⚠️ GPS indisponible sur cet appareil.'; return; }
  watchId = navigator.geolocation.watchPosition((p) => {
    myPos = { lat: p.coords.latitude, lng: p.coords.longitude };
    if (Date.now() - lastPost > 4000) { lastPost = Date.now(); call('/api/driver/location', 'POST', myPos).catch(() => {}); }
    $('#gpsInfo').textContent = '🟢 Votre position est partagée en direct · ' + fmtTime(Date.now());
    ST?.mine.forEach(drawMap);
  }, (e) => { $('#gpsInfo').textContent = e.code === 1 ? '⚠️ Autorisez la localisation pour être suivi par le client.' : '⚠️ Position introuvable…'; }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
  try { navigator.wakeLock?.request('screen').then((l) => { wakeLock = l; }).catch(() => {}); } catch {}
}
function stopGps() {
  if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  try { wakeLock?.release(); } catch {} wakeLock = null;
  $('#gpsInfo').textContent = '';
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && ST?.me.online) { try { navigator.wakeLock?.request('screen').then((l) => { wakeLock = l; }).catch(() => {}); } catch {} reload(); } });

$('#onlineBtn').onclick = async () => {
  const go = !ST.me.online;
  if (go) { try { await getPosition(); } catch (e) { return toast(e.message, 'err'); } }
  try { await call('/api/driver/online', 'POST', { online: go }); await refresh(); go ? startGps() : stopGps(); render(); } catch (e) { toast(e.message, 'err'); }
};
$$('.toolbar .pill').forEach((b) => b.onclick = () => { view = b.dataset.t; render(); });

/* ---------- rendu ---------- */
function render() {
  $('#who').textContent = ST.me.name + ' · ' + ST.shop.name;
  const on = ST.me.online;
  const btn = $('#onlineBtn');
  btn.className = 'big-toggle' + (on ? ' on' : '');
  btn.textContent = on ? '🟢 En ligne — appuyez pour vous déconnecter' : 'Hors ligne — appuyez pour vous mettre en ligne';
  $('#nMine').textContent = ST.mine.length ? `(${ST.mine.length})` : '';
  $('#nAvail').textContent = ST.available.length ? `(${ST.available.length})` : '';
  $$('.toolbar .pill').forEach((b) => b.classList.toggle('on', b.dataset.t === view));
  Object.values(maps).forEach((m) => m.map.remove()); for (const k of Object.keys(maps)) delete maps[k];

  const list = $('#list');
  if (view === 'avail') {
    list.innerHTML = ST.available.length ? ST.available.map(availCard).join('') : '<p class="muted center" style="padding:30px 0">Aucune livraison disponible pour le moment.</p>';
  } else {
    list.innerHTML = ST.mine.length ? ST.mine.map(mineCard).join('') : `<p class="muted center" style="padding:30px 0">Vous n'avez aucune livraison en cours.<br>Consultez l'onglet « Disponibles ».</p>`;
    ST.mine.forEach((o) => { initMap(o); });
  }
}
const LBL = { accepted: 'Acceptée — en préparation', preparing: 'En préparation', ready: 'Prête à récupérer', delivering: 'En route vers le client' };

function availCard(o) {
  return `<div class="card" data-id="${o.id}">
    <div class="row between"><b>${esc(o.code)}</b><span class="badge ${o.status === 'ready' ? 'ok' : ''}">${o.status === 'ready' ? 'Prête' : 'En préparation'}</span></div>
    <p style="margin:6px 0">📍 ${esc(o.address)}</p>
    <div class="small muted">${o.distKm != null ? `≈ ${o.distKm} km du restaurant · ` : ''}${o.itemCount} article(s) · ${esc(o.payment)}</div>
    <div class="row between" style="margin-top:10px"><div><div class="small muted">Votre gain (livraison)</div><b class="price" style="font-size:1.2rem">${money(o.fee)}</b></div>
    <button class="btn" data-a="accept">Accepter</button></div></div>`;
}
function mineCard(o) {
  const next = o.status === 'ready' ? `<button class="btn ok block" data-a="pickup">📦 J'ai récupéré la commande</button>`
    : o.status === 'delivering' ? `<button class="btn ok block" data-a="deliver">✅ Commande livrée</button>`
    : `<button class="btn block" disabled>⏳ En attente que la commande soit prête</button>`;
  const target = o.status === 'delivering' ? (o.lat != null ? navLink(o.lat, o.lng) : '') : navLink(ST.shop.lat, ST.shop.lng);
  return `<div class="card" data-id="${o.id}">
    <div class="row between"><b>${esc(o.code)}</b><span class="badge">${LBL[o.status]}</span></div>
    <div class="row between" style="margin:10px 0"><div><b>${esc(o.name)}</b><div class="small">📍 ${esc(o.address)}</div></div><a class="btn sm" href="${telLink(o.phone)}">📞 Appeler</a></div>
    ${o.note ? `<div class="small" style="background:#fff8e1;padding:6px 8px;border-radius:8px;margin-bottom:8px">📝 ${esc(o.note)}</div>` : ''}
    <ul class="small" style="padding-left:18px;margin-bottom:8px">${o.items.map((i) => `<li>${i.qty} × ${esc(i.name)}</li>`).join('')}</ul>
    ${o.cash ? `<div class="warnbox" style="margin-bottom:10px">💵 <b>À encaisser : ${money(o.total)}</b> (paiement à la livraison)</div>` : `<div class="small muted" style="margin-bottom:10px">Déjà réglé via ${esc(o.payment)} · Votre gain : ${money(o.fee)}</div>`}
    <div id="map-${o.id}" class="map" style="height:240px;margin-bottom:10px"></div>
    ${o.lat == null && o.status === 'delivering' ? '<p class="small muted">Position GPS du client non partagée : utilisez l\'adresse et appelez-le.</p>' : ''}
    <div class="row wrap-r" style="margin-bottom:10px">${target ? `<a class="btn light sm" target="_blank" rel="noopener" href="${target}">🧭 Itinéraire ${o.status === 'delivering' ? 'vers le client' : 'vers le restaurant'}</a>` : ''}
    ${['accepted', 'preparing', 'ready'].includes(o.status) ? '<button class="btn light sm" data-a="release">Me désister</button>' : ''}</div>
    ${next}</div>`;
}
function initMap(o) {
  const el = $('#map-' + o.id); if (!el) return;
  const map = newMap(el, ST.shop.lat, ST.shop.lng, 14);
  maps[o.id] = { map, markers: {}, fitted: false };
  setTimeout(() => { map.invalidateSize(); drawMap(o); }, 80);
}
function drawMap(o) {
  const m = maps[o.id]; if (!m) return;
  setMarker(m.map, m.markers, 'shop', '🍽️', ST.shop.lat, ST.shop.lng, ST.shop.name);
  setMarker(m.map, m.markers, 'cust', '📍', o.lat, o.lng, o.name);
  setMarker(m.map, m.markers, 'me', '🏍️', myPos?.lat, myPos?.lng, 'Moi');
  if (!m.fitted) { fitMarkers(m.map, m.markers); m.fitted = true; }
}

$('#list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id, a = b.dataset.a;
  if (a === 'release' && !confirm('Vous désister de cette livraison ?')) return;
  b.disabled = true;
  try {
    await call(`/api/driver/orders/${id}/${a}`, 'POST');
    if (a === 'accept') { view = 'mine'; toast('Livraison acceptée ✔', 'ok'); }
    if (a === 'deliver') toast('Bravo, livraison terminée ! 🎉', 'ok');
    await refresh(); render();
  } catch (err) { toast(err.message, 'err'); await reload(); }
});

start();
