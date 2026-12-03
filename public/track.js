/* Page de suivi client (temps réel) */
let code = (new URLSearchParams(location.search).get('code') || localStorage.getItem('lastOrder') || '').toUpperCase().trim();
let O = null, socket = null, map = null, markers = {}, watchId = null, shopS = null;

$('#codeForm').onsubmit = (e) => { e.preventDefault(); location.href = '/suivi?code=' + encodeURIComponent($('#codeIn').value.trim()); };

async function boot() {
  try { shopS = (await api('/api/public')).settings; applyTheme(shopS); $('#brand').innerHTML = logoHtml(shopS) + `<span>${esc(shopS.name)}</span>`; } catch {}
  if (!code) { $('#codeBox').classList.remove('hidden'); return; }
  try { O = await api('/api/orders/' + encodeURIComponent(code)); }
  catch (e) { $('#codeBox').classList.remove('hidden'); toast(e.message, 'err'); return; }
  localStorage.setItem('lastOrder', O.code);
  $('#view').classList.remove('hidden');
  render();
  connect();
  setInterval(refresh, 20000); // filet de sécurité si le temps réel est coupé
}

async function refresh() {
  try { O = await api('/api/orders/' + encodeURIComponent(code)); render(); } catch {}
}

function connect() {
  socket = io({ auth: { code } });
  socket.on('order:update', (o) => { O = o; render(); });
  socket.on('driver:moved', (p) => {
    if (!O || !O.driver) return;
    O.driver.lat = p.lat; O.driver.lng = p.lng; O.driver.lastSeen = p.ts;
    drawMap(false);
  });
  socket.on('connect', () => $('#liveTag').style.opacity = 1);
  socket.on('disconnect', () => $('#liveTag').style.opacity = .3);
}

const STEPS = [['pending', 'Commande envoyée'], ['accepted', 'Commande acceptée'], ['preparing', 'En préparation'], ['ready', 'Prête'], ['delivering', 'En route vers vous'], ['delivered', 'Livrée']];
const MSG = {
  pending: 'Nous avons bien reçu votre commande. Le restaurant va la confirmer dans un instant.',
  accepted: 'Votre commande est acceptée !', preparing: 'Votre commande est en cours de préparation.',
  ready: 'Votre commande est prête.', delivering: 'Votre livreur est en route. Gardez votre téléphone près de vous !',
  delivered: 'Commande livrée. Bon appétit ! 😋', rejected: 'Désolé, le restaurant n\'a pas pu accepter votre commande.', cancelled: 'Cette commande a été annulée.',
};

function render() {
  const o = O, pickup = o.type === 'pickup';
  $('#oCode').textContent = o.code;
  const b = $('#oBadge'); b.textContent = STATUS_LABEL[o.status]; b.className = 'badge ' + (STATUS_BADGE[o.status] || '');
  let msg = MSG[o.status];
  if (pickup && o.status === 'ready') msg = 'Votre commande est prête. Venez la récupérer !';
  if (o.status === 'rejected' && o.rejectReason) msg += ' Motif : ' + o.rejectReason;
  if (o.status === 'delivering' && !o.driver) msg = 'Votre commande est en route.';
  if (!pickup && ['accepted', 'preparing', 'ready'].includes(o.status) && !o.driver) msg += ' Nous cherchons un livreur…';
  $('#oMsg').textContent = msg;

  // chronologie
  const steps = STEPS.filter(([s]) => !(pickup && s === 'delivering'));
  const failed = ['rejected', 'cancelled'].includes(o.status);
  const idx = steps.findIndex(([s]) => s === o.status);
  $('#timeline').innerHTML = failed
    ? `<li class="done"><span class="b">✓</span>Commande envoyée</li><li class="cur"><span class="b" style="background:var(--bad);border-color:var(--bad)">✕</span>${STATUS_LABEL[o.status]}</li>`
    : steps.map(([s, l], i) => `<li class="${i < idx || o.status === 'delivered' ? 'done' : i === idx ? 'cur' : ''}"><span class="b">${i < idx || o.status === 'delivered' ? '✓' : ''}</span>${l}</li>`).join('');

  // livreur
  const showDriver = !!o.driver;
  $('#driverCard').classList.toggle('hidden', !showDriver);
  if (showDriver) {
    $('#dName').textContent = o.driver.name;
    $('#dPlate').textContent = o.driver.plate ? 'Moto : ' + o.driver.plate : 'Livreur moto';
    $('#dCall').href = telLink(o.driver.phone);
  }

  // carte
  const showMap = !pickup && ['accepted', 'preparing', 'ready', 'delivering'].includes(o.status);
  $('#mapCard').classList.toggle('hidden', !showMap);
  if (showMap) {
    if (!map) { map = newMap($('#map'), o.shop.lat, o.shop.lng, 14); setTimeout(() => map.invalidateSize(), 100); }
    drawMap(true);
  }
  $('#shareLoc').classList.toggle('hidden', !showMap || watchId !== null);
  $('#shareHint').textContent = showMap ? (watchId !== null ? '✓ Votre position est partagée avec le livreur' : (o.customer ? 'Votre position de commande est enregistrée.' : 'Aidez le livreur à vous trouver.')) : '';

  // détails
  $('#details').innerHTML = `
    <ul style="padding-left:18px;margin-bottom:10px">${o.items.map((i) => `<li>${i.qty} × ${esc(i.name)} <span class="muted">— ${money(i.price * i.qty)}</span></li>`).join('')}</ul>
    <div class="sum-line"><span>Sous-total</span><span>${money(o.subtotal)}</span></div>
    ${o.fee ? `<div class="sum-line"><span>Livraison</span><span>${money(o.fee)}</span></div>` : ''}
    <div class="sum-line total"><span>Total</span><span>${money(o.total)}</span></div>
    <p class="small muted" style="margin-top:8px">Paiement : ${esc(o.payment)}${o.address ? ` · Adresse : ${esc(o.address)}` : ''}</p>`;

  $('#cancelCard').classList.toggle('hidden', o.status !== 'pending');
  const s = shopS || o.shop;
  const cc = $('#contactCard');
  cc.classList.toggle('hidden', !(s && s.phone));
  if (s && s.phone) cc.innerHTML = `<div class="row between"><span class="muted">Un souci avec votre commande ?</span><a class="btn light sm" href="${telLink(s.phone)}">📞 Appeler ${esc(s.name)}</a></div>`;

  maybeReviewPrompt();
}

function drawMap(fit) {
  if (!map || !O) return;
  const o = O;
  setMarker(map, markers, 'shop', '🍽️', o.shop.lat, o.shop.lng, o.shop.name);
  setMarker(map, markers, 'me', '📍', o.customer?.lat, o.customer?.lng, 'Vous');
  setMarker(map, markers, 'drv', '🏍️', o.driver?.lat, o.driver?.lng, 'Livreur');
  if (fit || !map._fitted) { fitMarkers(map, markers); map._fitted = true; }
  const tag = $('#liveTag');
  tag.classList.toggle('hidden', !o.driver);
}

/* Partage de la position du client avec le livreur */
$('#shareLoc').onclick = async () => {
  try { await getPosition(); } catch (e) { return toast(e.message, 'err'); }
  watchId = navigator.geolocation.watchPosition((p) => {
    const pos = { lat: p.coords.latitude, lng: p.coords.longitude };
    if (O) O.customer = pos;
    socket && socket.emit('customer:location', pos);
    drawMap(false);
  }, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
  toast('Position partagée avec le livreur', 'ok');
  render();
};

/* Annulation */
$('#cancelBtn').onclick = async () => {
  if (!confirm('Annuler cette commande ?')) return;
  try { await api(`/api/orders/${code}/cancel`, { method: 'POST' }); await refresh(); } catch (e) { toast(e.message, 'err'); }
};

/* Avis après livraison */
function maybeReviewPrompt() {
  if (O.status !== 'delivered' || $('#rvCard') || localStorage.getItem('reviewed_' + code)) return;
  const el = document.createElement('div');
  el.className = 'card'; el.id = 'rvCard';
  el.innerHTML = `<h3 style="margin-bottom:8px">Comment était votre commande ?</h3>
    <div class="star-input" id="rvStars" style="margin-bottom:10px"><span data-v="1">★</span><span data-v="2">★</span><span data-v="3">★</span><span data-v="4">★</span><span data-v="5">★</span></div>
    <div class="field"><input type="text" id="rvName" placeholder="Votre prénom" maxlength="40" value="${esc((JSON.parse(localStorage.getItem('cust') || '{}').name || '').split(' ')[0])}"></div>
    <div class="field"><textarea id="rvText" placeholder="Votre commentaire" maxlength="500"></textarea></div>
    <button class="btn" id="rvSend">Envoyer mon avis</button>`;
  $('#view').appendChild(el);
  let rating = 0;
  $('#rvStars').onclick = (e) => { const v = Number(e.target.dataset.v); if (!v) return; rating = v; $$('#rvStars span').forEach((s) => s.classList.toggle('on', Number(s.dataset.v) <= v)); };
  $('#rvSend').onclick = async () => {
    if (!rating) return toast('Choisissez une note.', 'err');
    try {
      await api('/api/reviews', { method: 'POST', body: { name: $('#rvName').value, comment: $('#rvText').value, rating, code } });
      localStorage.setItem('reviewed_' + code, '1'); el.innerHTML = '<p class="center">Merci pour votre avis ! Il sera publié après validation. 🙏</p>';
    } catch (e) { toast(e.message, 'err'); }
  };
}

boot();
