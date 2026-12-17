/* Tableau de bord administrateur */
let TOKEN = localStorage.getItem('adminToken') || '';
let S = null;               // état complet
let tab = 'orders';
let ofilter = 'new';
let bigMap = null, bigMarkers = {};
let trackCtx = null;        // suivi d'une commande dans une fenêtre

const call = (url, method = 'GET', body) => api(url, { method, body, token: TOKEN });
const TABS = [['orders', '📋 Commandes'], ['map', '🗺️ Carte'], ['menu', '🛍️ Produits'], ['reviews', '⭐ Avis'], ['drivers', '🏍️ Livreurs'], ['sub', '💳 Abonnement'], ['settings', '⚙️ Paramètres']];

/* ---------- connexion / création de boutique ---------- */
$$('#login .seg button').forEach((b) => b.onclick = () => {
  $$('#login .seg button').forEach((x) => x.classList.toggle('on', x === b));
  $('#loginForm').classList.toggle('hidden', b.dataset.m !== 'login');
  $('#regForm').classList.toggle('hidden', b.dataset.m !== 'register');
});
if (location.hash === '#creer') setTimeout(() => $('#login .seg button[data-m=register]').click(), 0);
$('#rBase').textContent = location.host + '/s/';
const slugify = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
let slugTouched = false, slugTimer = null;
$('#rShop').oninput = () => { if (!slugTouched) { $('#rSlug').value = slugify($('#rShop').value); checkSlug(); } };
$('#rSlug').oninput = () => { slugTouched = true; checkSlug(); };
function checkSlug() {
  clearTimeout(slugTimer);
  const slug = $('#rSlug').value.trim().toLowerCase(), msg = $('#rSlugMsg');
  if (!slug) { msg.textContent = ''; return; }
  slugTimer = setTimeout(async () => {
    try {
      const r = await api('/api/slug-check?slug=' + encodeURIComponent(slug));
      if ($('#rSlug').value.trim().toLowerCase() !== slug) return;
      msg.textContent = r.available ? '✅ Disponible : ' + location.host + '/s/' + slug : '❌ ' + r.reason;
      msg.style.color = r.available ? 'var(--ok)' : 'var(--bad)';
    } catch {}
  }, 350);
}
function loggedIn(r) { TOKEN = r.token; localStorage.setItem('adminToken', TOKEN); start(); }
$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try { loggedIn(await api('/api/auth/login', { method: 'POST', body: { email: $('#lEmail').value, password: $('#lPw').value } })); }
  catch (err) { toast(err.message, 'err'); }
};
$('#regForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/auth/register', { method: 'POST', body: {
      email: $('#rEmail').value, password: $('#rPw').value, shopName: $('#rShop').value, slug: $('#rSlug').value.trim().toLowerCase(),
      businessType: $('#rType').value, city: $('#rCity').value, phone: $('#rPhone').value } });
    welcome = true; loggedIn(r);
  } catch (err) { toast(err.message, 'err'); }
};
$('#logout').onclick = () => { localStorage.removeItem('adminToken'); location.href = '/admin'; };
let welcome = false;

async function start() {
  try { S = await call('/api/admin/state'); }
  catch (e) { if (e.status === 402) return showExpired(); if (e.status === 401) { localStorage.removeItem('adminToken'); } $('#login').classList.remove('hidden'); $('#app').classList.add('hidden'); return; }
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  applyTheme(S.settings);
  rev = S.rev || 0; startPolling(); renderAll();
  $('#viewShop').href = '/s/' + S.slug;
  loadSub();
  if (welcome) toast('🎉 Votre boutique est créée ! Ajoutez vos produits dans l\'onglet Produits.', 'ok');
}

/* ---------- Actualisation en direct (toutes les 8 s) ---------- */
let rev = 0, poll = null;
function applyLocs(locs, clocs) {
  for (const d of S.drivers) { const l = locs && locs[d.id]; if (l) { d.lat = l.lat; d.lng = l.lng; d.lastSeen = l.ts; } }
  for (const o of S.orders) {
    if (o.driver) { const l = locs && locs[o.driver.id]; if (l) { o.driver.lat = l.lat; o.driver.lng = l.lng; } }
    const c = clocs && clocs[o.id]; if (c) { o.lat = c.lat; o.lng = c.lng; }
  }
  if (tab === 'map') drawBigMap(false);
  if (trackCtx) { const o = S.orders.find((x) => x.id === trackCtx.id); if (o) updateTrack(o); }
}
async function pollOnce() {
  let r;
  try { r = await call('/api/admin/poll?rev=' + rev); }
  catch (e) { if (e.status === 401) { localStorage.removeItem('adminToken'); location.reload(); } if (e.status === 402) location.reload(); return; }
  if (r.state) {
    const prevPending = new Set(S.orders.filter((o) => o.status === 'pending').map((o) => o.id));
    const prevReviews = S.reviews.filter((x) => x.status === 'pending').length;
    S = r.state; rev = r.rev;
    const fresh = S.orders.filter((o) => o.status === 'pending' && !prevPending.has(o.id));
    if (fresh.length) { beep(3); toast(`🔔 Nouvelle commande de ${fresh[0].name} — ${money(fresh[0].total)}`, 'ok'); flashTitle(); }
    else if (S.reviews.filter((x) => x.status === 'pending').length > prevReviews) toast('💬 Nouvel avis à valider');
    soft();
  }
  applyLocs(r.locs, r.clocs);
}
function startPolling() { if (poll) poll.stop(); poll = poller(pollOnce, 8000); }
const pollNow = () => (poll ? poll.now() : pollOnce());
let _ft; function flashTitle() { clearInterval(_ft); let n = 0; _ft = setInterval(() => { document.title = n++ % 2 ? 'Administration' : '🔔 NOUVELLE COMMANDE'; if (n > 12) { clearInterval(_ft); document.title = 'Administration'; } }, 800); }
function soft() { renderTabs(); if (['orders', 'reviews', 'drivers'].includes(tab)) renderMain(); }

/* ---------- rendu général ---------- */
function renderAll() { $('#appName').textContent = S.settings.name; setOpenBadge(); renderTabs(); renderMain(); }
function setOpenBadge() { const b = $('#openBadge'); b.textContent = S.settings.isOpen ? 'Ouvert' : 'Fermé'; b.className = 'badge ' + (S.settings.isOpen ? 'ok' : 'bad'); }
function renderTabs() {
  const n = { orders: S.orders.filter((o) => o.status === 'pending').length, reviews: S.reviews.filter((r) => r.status === 'pending').length, drivers: S.drivers.filter((d) => d.status === 'pending').length };
  $('#tabs').innerHTML = TABS.map(([k, l]) => `<button class="tab ${tab === k ? 'on' : ''}" data-tab="${k}">${l}${n[k] ? `<span class="n">${n[k]}</span>` : ''}</button>`).join('');
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; renderTabs(); renderMain(); } });
function renderMain() {
  if (bigMap && tab !== 'map') { bigMap.remove(); bigMap = null; bigMarkers = {}; }
  ({ orders: renderOrders, map: renderMapTab, menu: renderMenu, reviews: renderReviews, drivers: renderDrivers, sub: renderSub, settings: renderSettings })[tab]();
}

/* ---------- Commandes ---------- */
const ACTIVE_S = ['accepted', 'preparing', 'ready', 'delivering'];
function renderOrders() {
  const today = new Date().setHours(0, 0, 0, 0);
  const td = S.orders.filter((o) => o.createdAt >= today);
  const rev = td.filter((o) => o.status === 'delivered').reduce((n, o) => n + o.total, 0);
  const lists = { new: (o) => o.status === 'pending', active: (o) => ACTIVE_S.includes(o.status), done: (o) => ['delivered', 'rejected', 'cancelled'].includes(o.status), all: () => true };
  const counts = Object.fromEntries(Object.entries(lists).map(([k, f]) => [k, S.orders.filter(f).length]));
  const rows = S.orders.filter(lists[ofilter]).sort((a, b) => ofilter === 'new' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt);
  $('#main').innerHTML = `
    ${S.products.length ? '' : '<div class="card" style="margin-bottom:14px;border:2px dashed var(--primary)"><b>👋 Bienvenue !</b><p style="margin:6px 0">Pour recevoir des commandes : 1) ajoutez vos produits dans <b>Produits</b>, 2) complétez vos infos et votre logo dans <b>Paramètres</b>, 3) partagez le lien de votre boutique.</p><button class="btn sm" data-tab="menu">Ajouter mes produits</button></div>'}
    <div class="stats">
      <div class="stat"><span class="muted small">Commandes aujourd'hui</span><b>${td.length}</b></div>
      <div class="stat"><span class="muted small">Chiffre d'affaires livré (jour)</span><b>${money(rev)}</b></div>
      <div class="stat"><span class="muted small">À traiter</span><b>${counts.new}</b></div>
      <div class="stat"><span class="muted small">Livreurs en ligne</span><b>${S.drivers.filter((d) => d.online).length}</b></div>
    </div>
    <div class="toolbar">${[['new', 'Nouvelles'], ['active', 'En cours'], ['done', 'Terminées'], ['all', 'Toutes']].map(([k, l]) => `<button class="pill ${ofilter === k ? 'on' : ''}" data-f="${k}">${l} (${counts[k]})</button>`).join('')}</div>
    <div class="orders">${rows.length ? rows.map(orderCard).join('') : '<p class="muted">Aucune commande ici.</p>'}</div>`;
}
function orderCard(o) {
  const dr = o.driver;
  const canAssign = o.type === 'delivery' && ['accepted', 'preparing', 'ready'].includes(o.status);
  const acts = [];
  if (o.status === 'pending') acts.push(`<button class="btn ok sm" data-st="accepted">✔ Accepter</button>`, `<button class="btn bad sm" data-st="rejected">✕ Refuser</button>`);
  if (o.status === 'accepted') acts.push(`<button class="btn sm" data-st="preparing">👨‍🍳 En préparation</button>`, `<button class="btn sm" data-st="ready">✅ Prête</button>`);
  if (o.status === 'preparing') acts.push(`<button class="btn sm" data-st="ready">✅ Prête</button>`);
  if (o.status === 'ready' && o.type === 'pickup') acts.push(`<button class="btn ok sm" data-st="delivered">Remise au client</button>`);
  if (['ready', 'delivering'].includes(o.status) && o.type === 'delivery') acts.push(`<button class="btn ok sm" data-st="delivered">Marquer livrée</button>`);
  if (ACTIVE_S.includes(o.status)) acts.push(`<button class="btn light sm" data-st="cancelled">Annuler</button>`);
  if (o.type === 'delivery' && ACTIVE_S.includes(o.status) && (dr || o.lat != null)) acts.push(`<button class="btn ghost sm" data-track="1">🗺️ Suivre</button>`);
  return `<div class="order s-${o.status}" data-id="${o.id}">
    <div class="row between"><b style="letter-spacing:1px">${esc(o.code)}</b><span class="badge ${STATUS_BADGE[o.status] || ''}">${STATUS_LABEL[o.status]}</span></div>
    <div class="small muted">${fmtDate(o.createdAt)} · ${o.type === 'delivery' ? '🏍️ Livraison' : '🏪 À emporter'}</div>
    <div style="margin-top:6px"><b>${esc(o.name)}</b> · <a href="${telLink(o.phone)}">${esc(o.phone)}</a></div>
    ${o.type === 'delivery' ? `<div class="small">📍 ${esc(o.address)}${o.lat != null ? ` · <a href="${navLink(o.lat, o.lng)}" target="_blank" rel="noopener">position GPS</a>` : ''}</div>` : ''}
    <ul>${o.items.map((i) => `<li>${i.qty} × ${esc(i.name)}</li>`).join('')}</ul>
    ${o.note ? `<div class="small" style="background:#fff8e1;padding:6px 8px;border-radius:8px">📝 ${esc(o.note)}</div>` : ''}
    <div class="row between" style="margin-top:8px"><span class="small muted">${esc(o.payment)}</span><b>${money(o.total)}</b></div>
    ${o.rejectReason ? `<div class="small muted">Motif : ${esc(o.rejectReason)}</div>` : ''}
    ${dr ? `<div class="small" style="margin-top:6px">🏍️ ${esc(dr.name)} · <a href="${telLink(dr.phone)}">${esc(dr.phone)}</a></div>` : ''}
    ${canAssign ? `<div class="row" style="margin-top:8px"><select data-assign style="padding:6px"><option value="">${dr ? '— Retirer le livreur —' : 'Assigner un livreur…'}</option>${S.drivers.filter((d) => d.status === 'active').map((d) => `<option value="${d.id}" ${dr && dr.id === d.id ? 'selected' : ''}>${esc(d.name)}${d.online ? ' 🟢' : ''}</option>`).join('')}</select></div>` : ''}
    <div class="acts">${acts.join('')}</div></div>`;
}
$('#main').addEventListener('click', async (e) => {
  const gt = e.target.closest('[data-tab]'); if (gt) { tab = gt.dataset.tab; renderTabs(); return renderMain(); }
  const f = e.target.closest('[data-f]'); if (f) { ofilter = f.dataset.f; return renderOrders(); }
  const card = e.target.closest('.order'); if (!card) return;
  const id = card.dataset.id;
  const st = e.target.closest('[data-st]');
  if (st) {
    let reason;
    if (st.dataset.st === 'rejected') { reason = prompt('Motif du refus (visible par le client) :', 'Rupture de stock'); if (reason === null) return; }
    if (st.dataset.st === 'cancelled' && !confirm('Annuler cette commande ?')) return;
    try { await call(`/api/admin/orders/${id}/status`, 'POST', { status: st.dataset.st, reason }); await pollNow(); } catch (err) { toast(err.message, 'err'); }
  }
  if (e.target.closest('[data-track]')) openTrack(id);
});
$('#main').addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-assign]'); if (!sel) return;
  try { await call(`/api/admin/orders/${sel.closest('.order').dataset.id}/assign`, 'POST', { driverId: sel.value || null }); toast('Livreur mis à jour', 'ok'); await pollNow(); } catch (err) { toast(err.message, 'err'); }
});

/* Suivi en direct d'une commande */
function openTrack(id) {
  const o = S.orders.find((x) => x.id === id); if (!o) return;
  const close = modal(`<div class="row between"><h3>Suivi ${esc(o.code)}</h3><span class="live">en direct</span></div><div id="tmap" class="map tall"></div><p id="tinfo" class="small muted" style="margin-top:8px"></p><button class="btn light block" style="margin-top:10px" id="tclose">Fermer</button>`, (m) => {
    const map = newMap($('#tmap', m), S.settings.lat, S.settings.lng, 14);
    trackCtx = { id, map, markers: {} };
    setTimeout(() => { map.invalidateSize(); updateTrack(o, true); }, 120);
    $('#tclose', m).onclick = () => { trackCtx = null; map.remove(); close(); };
  });
}
function updateTrack(o, fit) {
  if (!trackCtx) return;
  const { map, markers } = trackCtx;
  setMarker(map, markers, 'shop', '🏪', S.settings.lat, S.settings.lng, 'Ma boutique');
  setMarker(map, markers, 'cust', '📍', o.lat, o.lng, o.name);
  setMarker(map, markers, 'drv', '🏍️', o.driver?.lat, o.driver?.lng, o.driver?.name);
  if (fit) fitMarkers(map, markers);
  $('#tinfo').textContent = `${STATUS_LABEL[o.status]} · ${o.driver ? 'Livreur : ' + o.driver.name : 'Pas encore de livreur'}${o.lat == null ? ' · position du client inconnue' : ''}`;
}

/* ---------- Carte globale ---------- */
function renderMapTab() {
  $('#main').innerHTML = `<div class="row between" style="margin-bottom:10px"><h3>Livreurs en ligne</h3><span class="live">en direct</span></div><div id="bigmap" class="map tall"></div><div id="driverLegend" style="margin-top:12px"></div>`;
  bigMap = newMap($('#bigmap'), S.settings.lat, S.settings.lng, 13);
  bigMarkers = {};
  setTimeout(() => { bigMap.invalidateSize(); drawBigMap(true); }, 100);
}
function drawBigMap(fit) {
  if (!bigMap) return;
  setMarker(bigMap, bigMarkers, 'shop', '🏪', S.settings.lat, S.settings.lng, S.settings.name);
  const live = S.drivers.filter((d) => d.status === 'active' && d.online && d.lat != null);
  for (const k of Object.keys(bigMarkers)) if (k.startsWith('d:') && !live.some((d) => 'd:' + d.id === k)) { bigMap.removeLayer(bigMarkers[k]); delete bigMarkers[k]; }
  live.forEach((d) => setMarker(bigMap, bigMarkers, 'd:' + d.id, '🏍️', d.lat, d.lng, d.name));
  if (fit) fitMarkers(bigMap, bigMarkers);
  const el = $('#driverLegend');
  if (el) el.innerHTML = S.drivers.filter((d) => d.status === 'active').map((d) => `<div class="list-item"><span class="ph">🏍️</span><div class="grow"><b>${esc(d.name)}</b><div class="small muted">${d.online ? '🟢 En ligne' : '⚪ Hors ligne'}${d.lastSeen ? ' · vu à ' + fmtTime(d.lastSeen) : ''}</div></div><a class="btn light sm" href="${telLink(d.phone)}">📞</a></div>`).join('') || '<p class="muted">Aucun livreur actif.</p>';
}

/* ---------- Menu ---------- */
function renderMenu() {
  $('#main').innerHTML = `
    <div class="toolbar"><button class="btn" id="addProd">+ Ajouter un produit</button><button class="btn light" id="addCat">+ Ajouter une catégorie</button></div>
    ${S.categories.map((c) => `
      <div class="row between" style="margin:20px 0 10px"><h3>${esc(c.name)}</h3>
        <div class="row"><button class="btn light sm" data-catren="${c.id}">Renommer</button><button class="btn light sm" data-catdel="${c.id}">Supprimer</button></div></div>
      ${S.products.filter((p) => p.categoryId === c.id).map((p) => `
        <div class="list-item">${p.image ? `<img src="${esc(p.image)}" alt="">` : '<span class="ph">🏪</span>'}
          <div class="grow"><b>${esc(p.name)}</b><div class="small muted">${money(p.price)}${p.description ? ' · ' + esc(p.description) : ''}</div></div>
          <label class="switch" title="Disponible"><input type="checkbox" data-avail="${p.id}" ${p.available ? 'checked' : ''}><i></i></label>
          <button class="btn light sm" data-edit="${p.id}">Modifier</button></div>`).join('') || '<p class="muted small">Aucun produit.</p>'}`).join('') || '<p class="muted">Créez d\'abord une catégorie.</p>'}`;
}
async function refreshCatalog() { const st = await call('/api/admin/state'); S.categories = st.categories; S.products = st.products; renderMain(); }
async function uploadImage(file) {
  const data = await shrinkImage(file); // réduit l'image avant l'envoi
  return (await call('/api/admin/upload', 'POST', { data })).url;
}
function imageField(id, value, label) {
  return `<div class="field"><label>${label}</label><div class="row"><img class="img-prev ${value ? '' : 'hidden'}" id="${id}Prev" src="${esc(value || '')}" alt="">
    <div class="grow"><input type="file" id="${id}File" accept="image/jpeg,image/png,image/webp"><input type="hidden" id="${id}Val" value="${esc(value || '')}">
    <button type="button" class="btn light sm hidden" id="${id}Rm" style="margin-top:6px">Retirer l'image</button></div></div></div>`;
}
function bindImage(m, id) {
  const val = $(`#${id}Val`, m), prev = $(`#${id}Prev`, m), rm = $(`#${id}Rm`, m);
  const sync = () => { prev.src = val.value; prev.classList.toggle('hidden', !val.value); rm.classList.toggle('hidden', !val.value); }; sync();
  $(`#${id}File`, m).onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { toast('Envoi de l\'image…'); val.value = await uploadImage(f); sync(); toast('Image envoyée', 'ok'); } catch (err) { toast(err.message, 'err'); }
  };
  rm.onclick = () => { val.value = ''; sync(); };
}
function productModal(p) {
  if (!S.categories.length) return toast('Créez d\'abord une catégorie.', 'err');
  modal(`<h3>${p ? 'Modifier le produit' : 'Nouveau produit'}</h3>
    <form id="pf">
      <div class="field"><label>Nom *</label><input type="text" id="pName" value="${esc(p?.name || '')}" maxlength="80" required></div>
      <div class="grid2"><div class="field"><label>Prix (${esc(CUR)}) *</label><input type="number" id="pPrice" value="${p?.price ?? ''}" min="0" step="50" required></div>
      <div class="field"><label>Catégorie *</label><select id="pCat">${S.categories.map((c) => `<option value="${c.id}" ${p?.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div></div>
      <div class="field"><label>Description</label><textarea id="pDesc" maxlength="300">${esc(p?.description || '')}</textarea></div>
      ${imageField('pImg', p?.image, 'Photo')}
      <div class="row"><label class="switch" style="margin:0"><input type="checkbox" id="pAv" ${p?.available !== false ? 'checked' : ''}><i></i></label><span>Disponible à la commande</span></div>
      <div class="row" style="margin-top:16px"><button class="btn grow">Enregistrer</button>${p ? '<button type="button" class="btn bad" id="pDel">Supprimer</button>' : ''}</div>
    </form>`, (m, close) => {
    bindImage(m, 'pImg');
    $('#pf', m).onsubmit = async (e) => {
      e.preventDefault();
      const body = { name: $('#pName', m).value, price: $('#pPrice', m).value, categoryId: $('#pCat', m).value, description: $('#pDesc', m).value, image: $('#pImgVal', m).value, available: $('#pAv', m).checked };
      try { await (p ? call('/api/admin/products/' + p.id, 'PUT', body) : call('/api/admin/products', 'POST', body)); close(); await refreshCatalog(); toast('Enregistré', 'ok'); } catch (err) { toast(err.message, 'err'); }
    };
    if (p) $('#pDel', m).onclick = async () => { if (!confirm('Supprimer ce produit ?')) return; try { await call('/api/admin/products/' + p.id, 'DELETE'); close(); await refreshCatalog(); } catch (err) { toast(err.message, 'err'); } };
  });
}
$('#main').addEventListener('click', async (e) => {
  if (tab !== 'menu') return;
  const t = e.target;
  if (t.id === 'addProd') return productModal();
  if (t.id === 'addCat') { const n = prompt('Nom de la catégorie (ex : Pizzas, Viennoiseries) :'); if (n) try { await call('/api/admin/categories', 'POST', { name: n }); await refreshCatalog(); } catch (err) { toast(err.message, 'err'); } return; }
  if (t.dataset.edit) return productModal(S.products.find((p) => p.id === t.dataset.edit));
  if (t.dataset.catren) { const c = S.categories.find((x) => x.id === t.dataset.catren); const n = prompt('Nouveau nom :', c.name); if (n) try { await call('/api/admin/categories/' + c.id, 'PUT', { name: n }); await refreshCatalog(); } catch (err) { toast(err.message, 'err'); } return; }
  if (t.dataset.catdel) { if (!confirm('Supprimer cette catégorie ?')) return; try { await call('/api/admin/categories/' + t.dataset.catdel, 'DELETE'); await refreshCatalog(); } catch (err) { toast(err.message, 'err'); } }
});
$('#main').addEventListener('change', async (e) => {
  const id = e.target.dataset?.avail; if (!id) return;
  try { await call('/api/admin/products/' + id, 'PUT', { available: e.target.checked }); S.products.find((p) => p.id === id).available = e.target.checked; toast(e.target.checked ? 'Produit disponible' : 'Produit masqué', 'ok'); } catch (err) { toast(err.message, 'err'); e.target.checked = !e.target.checked; }
});

/* ---------- Avis ---------- */
function reviewRow(r) {
  const badge = { pending: '<span class="badge warn">À valider</span>', approved: '<span class="badge ok">Publié</span>', rejected: '<span class="badge bad">Refusé</span>' }[r.status];
  return `<div class="card" style="margin-bottom:10px" data-rv="${r.id}"><div class="row between"><div><span class="stars">${'★'.repeat(r.rating)}</span><span style="color:#ddd">${'★'.repeat(5 - r.rating)}</span> <b>${esc(r.name)}</b>${r.verified ? ' <span class="small">✅ client vérifié</span>' : ''}</div>${badge}</div>
    <p style="margin:8px 0">${esc(r.comment)}</p><div class="small muted">${fmtDate(r.createdAt)}</div>
    <div class="acts row" style="margin-top:8px;flex-wrap:wrap">${r.status !== 'approved' ? '<button class="btn ok sm" data-rs="approved">Publier</button>' : '<button class="btn light sm" data-rs="rejected">Retirer du site</button>'}${r.status === 'pending' ? '<button class="btn bad sm" data-rs="rejected">Refuser</button>' : ''}<button class="btn light sm" data-rdel="1">Supprimer</button></div></div>`;
}
function renderReviews() {
  const by = (s) => S.reviews.filter((r) => r.status === s);
  $('#main').innerHTML = `<h3 style="margin-bottom:10px">À valider (${by('pending').length})</h3>${by('pending').map(reviewRow).join('') || '<p class="muted">Aucun avis en attente.</p>'}
    <h3 style="margin:24px 0 10px">Publiés (${by('approved').length})</h3>${by('approved').map(reviewRow).join('') || '<p class="muted">Aucun.</p>'}
    <h3 style="margin:24px 0 10px">Refusés (${by('rejected').length})</h3>${by('rejected').map(reviewRow).join('') || '<p class="muted">Aucun.</p>'}`;
}
$('#main').addEventListener('click', async (e) => {
  if (tab !== 'reviews') return;
  const card = e.target.closest('[data-rv]'); if (!card) return;
  const id = card.dataset.rv, r = S.reviews.find((x) => x.id === id);
  try {
    if (e.target.dataset.rs) { await call('/api/admin/reviews/' + id, 'PUT', { status: e.target.dataset.rs }); r.status = e.target.dataset.rs; }
    else if (e.target.dataset.rdel) { if (!confirm('Supprimer définitivement cet avis ?')) return; await call('/api/admin/reviews/' + id, 'DELETE'); S.reviews = S.reviews.filter((x) => x.id !== id); }
    else return;
    soft();
  } catch (err) { toast(err.message, 'err'); }
});

/* ---------- Livreurs ---------- */
function driverRow(d) {
  const b = { pending: '<span class="badge warn">En attente</span>', active: `<span class="badge ${d.online ? 'ok' : 'gray'}">${d.online ? 'En ligne' : 'Hors ligne'}</span>`, blocked: '<span class="badge bad">Suspendu</span>' }[d.status];
  const acts = d.status === 'pending' ? `<button class="btn ok sm" data-ds="active">Valider</button><button class="btn bad sm" data-ds="blocked">Refuser</button>`
    : d.status === 'active' ? `<button class="btn light sm" data-ds="blocked">Suspendre</button>` : `<button class="btn ok sm" data-ds="active">Réactiver</button>`;
  return `<div class="list-item" data-dr="${d.id}"><span class="ph">🏍️</span><div class="grow"><b>${esc(d.name)}</b> ${b}<div class="small muted"><a href="${telLink(d.phone)}">${esc(d.phone)}</a>${d.plate ? ' · ' + esc(d.plate) : ''}</div></div><div class="row wrap-r">${acts}<button class="btn light sm" data-ddel="1">🗑</button></div></div>`;
}
function renderDrivers() {
  const by = (s) => S.drivers.filter((d) => d.status === s);
  $('#main').innerHTML = `<div class="toolbar"><button class="btn" id="addDrv">+ Ajouter un livreur</button></div>
    <p class="muted small" style="margin-bottom:12px">Les livreurs s'inscrivent eux-mêmes sur <b>${esc(location.origin)}/livreur?boutique=${esc(S.slug)}</b> puis vous validez leur compte ici.</p>
    ${by('pending').length ? `<h3 style="margin-bottom:10px">Demandes en attente</h3>${by('pending').map(driverRow).join('')}` : ''}
    <h3 style="margin:16px 0 10px">Livreurs actifs (${by('active').length})</h3>${by('active').map(driverRow).join('') || '<p class="muted">Aucun livreur actif.</p>'}
    ${by('blocked').length ? `<h3 style="margin:20px 0 10px">Suspendus</h3>${by('blocked').map(driverRow).join('')}` : ''}`;
}
$('#main').addEventListener('click', async (e) => {
  if (tab !== 'drivers') return;
  if (e.target.id === 'addDrv') {
    return modal(`<h3>Nouveau livreur</h3><form id="df"><div class="field"><label>Nom *</label><input type="text" id="dn" required maxlength="60"></div>
      <div class="grid2"><div class="field"><label>Téléphone *</label><input type="tel" id="dp" required></div><div class="field"><label>Code PIN (4-6 chiffres) *</label><input type="text" id="dpin" inputmode="numeric" pattern="[0-9]{4,6}" required></div></div>
      <div class="field"><label>Plaque de la moto</label><input type="text" id="dpl" maxlength="20"></div><button class="btn block">Créer</button></form>`, (m, close) => {
      $('#df', m).onsubmit = async (ev) => { ev.preventDefault(); try { const d = await call('/api/admin/drivers', 'POST', { name: $('#dn', m).value, phone: $('#dp', m).value, pin: $('#dpin', m).value, plate: $('#dpl', m).value }); S.drivers.push(d); close(); renderDrivers(); renderTabs(); toast('Livreur créé', 'ok'); } catch (err) { toast(err.message, 'err'); } };
    });
  }
  const row = e.target.closest('[data-dr]'); if (!row) return;
  const id = row.dataset.dr, d = S.drivers.find((x) => x.id === id);
  try {
    if (e.target.dataset.ds) { const u = await call('/api/admin/drivers/' + id, 'PUT', { status: e.target.dataset.ds }); Object.assign(d, u); }
    else if (e.target.dataset.ddel) { if (!confirm('Supprimer ce livreur ?')) return; await call('/api/admin/drivers/' + id, 'DELETE'); S.drivers = S.drivers.filter((x) => x.id !== id); }
    else return;
    soft();
  } catch (err) { toast(err.message, 'err'); }
});

/* ---------- Paramètres ---------- */
function renderSettings() {
  const s = S.settings;
  const f = (id, label, val, extra = '') => `<div class="field"><label>${label}</label><input type="text" id="s_${id}" value="${esc(val ?? '')}" ${extra}></div>`;
  $('#main').innerHTML = `<form id="sf" class="stack" style="max-width:720px">
    <div class="card"><h3 style="margin-bottom:8px">🔗 Lien de ma boutique</h3>
      <p class="muted small" style="margin-bottom:8px">Partagez ce lien à vos clients (WhatsApp, Facebook, TikTok…).</p>
      <div class="row wrap-r"><input type="text" id="shopLink" value="${esc(location.origin + '/s/' + S.slug)}" readonly class="grow" onclick="this.select()">
        <button type="button" class="btn light sm" id="copyLink">Copier</button>
        <a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent('Commandez chez ' + s.name + ' : ' + location.origin + '/s/' + S.slug)}">WhatsApp</a></div></div>
    <div class="card"><h3 style="margin-bottom:12px">État de la boutique</h3>
      <div class="row" style="margin-bottom:10px"><label class="switch" style="margin:0"><input type="checkbox" id="s_listed" ${s.listed !== false ? 'checked' : ''}><i></i></label><span><b>Afficher ma boutique dans l'annuaire</b> <span class="muted small">(page d'accueil de la plateforme)</span></span></div>
      <div class="row"><label class="switch" style="margin:0"><input type="checkbox" id="s_isOpen" ${s.isOpen ? 'checked' : ''}><i></i></label><span><b>Accepter les commandes</b> <span class="muted small">(désactivez pour fermer la prise de commande)</span></span></div></div>
    <div class="card"><h3 style="margin-bottom:12px">Identité</h3>
      ${f('name', 'Nom de l\'établissement', s.name, 'maxlength="80"')}${f('businessType', 'Type de commerce (Restaurant, Boutique, Pharmacie…)', s.businessType, 'maxlength="40"')}
      ${f('tagline', 'Slogan', s.tagline, 'maxlength="160"')}
      <div class="field"><label>Description</label><textarea id="s_description" maxlength="600">${esc(s.description)}</textarea></div>
      ${imageField('logo', s.logo, 'Logo')}${imageField('hero', s.heroImage, 'Image de fond de la page d\'accueil')}
      <div class="field"><label>Couleur principale</label><div class="row"><input type="color" id="s_primaryColor" value="${esc(s.primaryColor)}"><span class="muted small">Boutons, en-têtes, accents</span></div></div></div>
    <div class="card"><h3 style="margin-bottom:12px">Contact & horaires</h3>
      <div class="grid2">${f('phone', 'Téléphone', s.phone, 'maxlength="30"')}${f('whatsapp', 'WhatsApp (avec indicatif, ex : 221770000000)', s.whatsapp, 'maxlength="30"')}</div>
      ${f('address', 'Adresse', s.address, 'maxlength="200"')}${f('openHours', 'Horaires', s.openHours, 'maxlength="160"')}
      <div class="grid2">${f('facebook', 'Lien Facebook', s.facebook)}${f('instagram', 'Lien Instagram', s.instagram)}</div>${f('tiktok', 'Lien TikTok', s.tiktok)}${f('footer', 'Texte du pied de page', s.footer, 'maxlength="200"')}</div>
    <div class="card"><h3 style="margin-bottom:12px">Livraison & paiement</h3>
      <div class="grid2"><div class="field"><label>Frais de livraison</label><input type="number" id="s_deliveryFee" value="${s.deliveryFee}" min="0" step="50"></div><div class="field"><label>Commande minimum</label><input type="number" id="s_minOrder" value="${s.minOrder}" min="0" step="100"></div></div>
      ${f('currency', 'Devise', s.currency, 'maxlength="10"')}
      <label>Moyens de paiement</label><div id="pmList"></div><button type="button" class="btn light sm" id="pmAdd">+ Ajouter un moyen de paiement</button>
      <div class="field" style="margin-top:12px"><label>Instructions de paiement (ex : numéro Wave/Orange Money)</label><textarea id="s_paymentInfo" maxlength="300">${esc(s.paymentInfo)}</textarea></div></div>
    <div class="card"><h3 style="margin-bottom:4px">Position de l'établissement</h3><p class="muted small" style="margin-bottom:10px">Sert à calculer les distances et afficher la carte. Cliquez sur la carte pour placer le repère.</p>
      <div id="setMap" class="map" style="margin-bottom:10px"></div><div class="row"><button type="button" class="btn light sm" id="useGps">📍 Utiliser ma position actuelle</button><span class="small muted" id="coords"></span></div></div>
    <button class="btn block" style="padding:14px">💾 Enregistrer les paramètres</button>
  </form>
  <form id="pwf" class="card stack" style="max-width:720px;margin-top:20px"><h3>Changer le mot de passe</h3>
    <div class="field"><label>Mot de passe actuel</label><input type="password" id="pw0" autocomplete="current-password" required></div>
    <div class="field"><label>Nouveau mot de passe (8 caractères min.)</label><input type="password" id="pw1" autocomplete="new-password" minlength="8" required></div><button class="btn">Changer</button></form>`;

  const m = $('#main');
  let pms = s.paymentMethods.map((x) => ({ ...x }));
  const drawPm = () => { $('#pmList', m).innerHTML = pms.map((p, i) => `<div class="row" style="margin-bottom:8px"><input type="text" value="${esc(p.name)}" data-pn="${i}" maxlength="40" class="grow"><label class="small row" style="margin:0;white-space:nowrap"><input type="checkbox" data-pc="${i}" ${p.cash ? 'checked' : ''}> encaissé par le livreur</label><button type="button" class="btn light sm" data-pd="${i}">✕</button></div>`).join(''); };
  drawPm();
  $('#pmList', m).addEventListener('input', (e) => { if (e.target.dataset.pn != null) pms[e.target.dataset.pn].name = e.target.value; if (e.target.dataset.pc != null) pms[e.target.dataset.pc].cash = e.target.checked; });
  $('#pmList', m).addEventListener('click', (e) => { if (e.target.dataset.pd != null) { pms.splice(+e.target.dataset.pd, 1); drawPm(); } });
  $('#pmAdd', m).onclick = () => { pms.push({ name: '', cash: false }); drawPm(); };
  bindImage(m, 'logo'); bindImage(m, 'hero');
  $('#copyLink', m).onclick = async () => { try { await navigator.clipboard.writeText($('#shopLink', m).value); toast('Lien copié ✔', 'ok'); } catch { $('#shopLink', m).select(); } };

  let pos = { lat: s.lat, lng: s.lng };
  const sm = newMap($('#setMap', m), pos.lat, pos.lng, 15); let mk = L.marker([pos.lat, pos.lng], { icon: pinIcon('🏪') }).addTo(sm);
  const showC = () => $('#coords', m).textContent = `${pos.lat.toFixed(5)}, ${pos.lng.toFixed(5)}`; showC();
  const move = (lat, lng) => { pos = { lat, lng }; mk.setLatLng([lat, lng]); showC(); };
  sm.on('click', (e) => move(e.latlng.lat, e.latlng.lng));
  $('#useGps', m).onclick = async () => { try { const p = await getPosition(); move(p.lat, p.lng); sm.setView([p.lat, p.lng], 16); } catch (err) { toast(err.message, 'err'); } };
  setTimeout(() => sm.invalidateSize(), 100);

  $('#sf', m).onsubmit = async (e) => {
    e.preventDefault();
    const g = (id) => $('#s_' + id, m).value;
    const body = { name: g('name'), businessType: g('businessType'), tagline: g('tagline'), description: g('description'), logo: $('#logoVal', m).value, heroImage: $('#heroVal', m).value, primaryColor: g('primaryColor'),
      phone: g('phone'), whatsapp: g('whatsapp'), address: g('address'), openHours: g('openHours'), facebook: g('facebook'), instagram: g('instagram'), tiktok: g('tiktok'), footer: g('footer'),
      deliveryFee: Number(g('deliveryFee')), minOrder: Number(g('minOrder')), currency: g('currency'), paymentInfo: g('paymentInfo'), paymentMethods: pms.filter((p) => p.name.trim()), isOpen: $('#s_isOpen', m).checked, listed: $('#s_listed', m).checked, lat: pos.lat, lng: pos.lng };
    try { S.settings = await call('/api/admin/settings', 'PUT', body); applyTheme(S.settings); $('#appName').textContent = S.settings.name; setOpenBadge(); toast('Paramètres enregistrés ✔', 'ok'); } catch (err) { toast(err.message, 'err'); }
  };
  $('#pwf', m).onsubmit = async (e) => {
    e.preventDefault();
    try { await call('/api/admin/password', 'POST', { current: $('#pw0', m).value, next: $('#pw1', m).value }); toast('Mot de passe modifié ✔', 'ok'); renderSettings(); } catch (err) { toast(err.message, 'err'); }
  };
}

start();


/* ---------- Abonnement ---------- */
let SUB = null;
const fmtDay = (t) => new Date(t).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
const PLAN_NAME = { trial: 'Essai gratuit', monthly: 'Mensuel', yearly: 'Annuel', custom: 'Personnalisé' };
function subPlans(u) {
  const c = u.contact, wa = 'https://wa.me/' + c.whatsapp + '?text=' + encodeURIComponent(`Bonjour, je souhaite renouveler l'abonnement de ma boutique « ${u.shopName || ''} ».`);
  return `<div class="plans">
      <div class="plan"><span class="muted small">Mensuel</span><b>${Number(u.monthly).toLocaleString('fr-FR')} ${u.currency}</b><span class="muted small">par mois</span></div>
      <div class="plan best"><span class="small">Annuel · le plus avantageux</span><b>${Number(u.yearly).toLocaleString('fr-FR')} ${u.currency}</b><span class="small">par an (2 mois offerts)</span></div></div>
    <div class="card" style="margin-top:12px"><b>Pour payer ou renouveler, contactez-nous :</b>
      <div class="row wrap-r" style="margin-top:10px">
        <a class="btn ok sm" target="_blank" rel="noopener" href="${wa}">💬 WhatsApp</a>
        <a class="btn light sm" href="tel:+${c.whatsapp}">📞 ${esc(c.phone)}</a>
        <a class="btn light sm" href="mailto:${esc(c.email)}?subject=${encodeURIComponent('Abonnement ' + (u.shopName || ''))}">✉️ ${esc(c.email)}</a></div>
      <p class="small muted" style="margin-top:8px">Après votre paiement (Wave, Orange Money…), votre boutique est prolongée immédiatement.</p></div>`;
}
function subHistory(u) {
  return u.payments.length ? `<h3 style="margin:18px 0 8px">Paiements</h3>` + u.payments.map((p) => `<div class="card" style="margin-bottom:8px"><div class="row between wrap-r"><b>${PLAN_NAME[p.plan] || p.plan}</b><span>${money(p.amount)}</span></div><div class="small muted">Payé le ${fmtDay(p.at)} · valable jusqu'au ${fmtDay(p.until)}</div></div>`).join('') : '';
}
async function loadSub() {
  try { SUB = await call('/api/admin/subscription'); } catch { return; }
  const el = $('#subBanner');
  if (SUB.daysLeft <= 14 || SUB.plan === 'trial') {
    const urgent = SUB.daysLeft <= 7;
    el.innerHTML = `<div class="sub-banner ${urgent ? 'urgent' : ''}">${SUB.plan === 'trial' ? '🎁 Essai gratuit' : '⏳ Abonnement'} : <b>${SUB.daysLeft} jour(s) restant(s)</b> (jusqu'au ${fmtDay(SUB.until)}). <a href="#" id="goSub">Voir les tarifs</a></div>`;
    $('#goSub').onclick = (e) => { e.preventDefault(); tab = 'sub'; renderTabs(); renderMain(); };
  } else el.innerHTML = '';
}
async function renderSub() {
  $('#main').innerHTML = '<p class="muted">Chargement…</p>';
  try { SUB = await call('/api/admin/subscription'); } catch (e) { return toast(e.message, 'err'); }
  const u = SUB;
  $('#main').innerHTML = `<div class="card"><div class="row between wrap-r"><div><span class="muted small">Votre formule</span><h3>${PLAN_NAME[u.plan] || u.plan}</h3></div>
      <span class="badge ${u.daysLeft > 7 ? 'ok' : 'warn'}">${u.daysLeft} jour(s) restant(s)</span></div>
      <p style="margin-top:8px">Votre boutique est active jusqu'au <b>${fmtDay(u.until)}</b>.${u.plan === 'trial' ? ` Les ${u.trialDays} premiers jours sont gratuits.` : ''}</p></div>
    <h3 style="margin:18px 0 8px">Tarifs</h3>${subPlans(u)}${subHistory(u)}`;
}
async function showExpired() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden'); $('#tabs').closest('nav').classList.add('hidden');
  let u = null; try { u = await call('/api/admin/subscription'); } catch (e) { if (e.status === 401) { localStorage.removeItem('adminToken'); location.reload(); return; } }
  if (!u) return;
  $('#appName').textContent = u.shopName; $('#openBadge').className = 'badge bad'; $('#openBadge').textContent = 'Hors ligne'; $('#viewShop').classList.add('hidden');
  $('#main').innerHTML = `<div class="card" style="border:2px solid var(--bad);margin-bottom:14px"><h2>⏰ Votre abonnement a expiré</h2>
      <p style="margin-top:6px">Depuis le ${fmtDay(u.until)}, votre boutique est <b>hors ligne</b> : vos clients ne peuvent plus commander. <b>Toutes vos données sont conservées</b> : dès le renouvellement, tout reprend.</p></div>
    ${subPlans(u)}${subHistory(u)}`;
}
