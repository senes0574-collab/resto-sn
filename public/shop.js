/* Site client : menu, panier, commande, avis */
const SLUG = (location.pathname.match(/^\/s\/([^/]+)/) || [])[1] || '';
const API = '/api/s/' + encodeURIComponent(SLUG);
let D = null;             // données publiques
const cart = {};          // { productId: qty } — un panier par boutique
try { Object.assign(cart, JSON.parse(localStorage.getItem('cart:' + SLUG) || '{}')); } catch {}
let orderType = 'delivery';
let myPos = null;

const saveCart = () => { try { localStorage.setItem('cart:' + SLUG, JSON.stringify(cart)); } catch {} };
const prodById = (id) => D.products.find((p) => p.id === id);
const cartItems = () => Object.entries(cart).map(([id, qty]) => ({ p: prodById(id), qty })).filter((x) => x.p && x.p.available && x.qty > 0);
const subtotal = () => cartItems().reduce((n, x) => n + x.p.price * x.qty, 0);
const cartCount = () => cartItems().reduce((n, x) => n + x.qty, 0);

async function load() {
  D = await api(API + '/public');
  const s = D.settings;
  applyTheme(s);
  document.title = `${s.name} — Commander en ligne`;
  $('meta[name=description]').content = s.tagline || s.name;
  $('#brand').href = '/s/' + SLUG;
  $('#brand').innerHTML = logoHtml(s) + `<span>${esc(s.name)}</span>`;
  const hero = $('#hero');
  if (s.heroImage) { hero.classList.add('has-img'); hero.style.backgroundImage = `url("${s.heroImage}")`; } else { hero.classList.remove('has-img'); hero.style.backgroundImage = ''; }
  $('#openPill').innerHTML = `<span class="dot ${s.isOpen ? '' : 'off'}"></span>${s.isOpen ? 'Ouvert' : 'Fermé pour le moment'}`;
  $('#heroName').textContent = s.name;
  $('#heroTag').textContent = [s.tagline, s.description].filter(Boolean).join(' — ');
  $('#heroMeta').innerHTML = [
    s.businessType && `🍴 ${esc(s.businessType)}`, s.openHours && `🕒 ${esc(s.openHours)}`, s.address && `📍 ${esc(s.address)}`,
    s.deliveryFee != null && `🏍️ Livraison ${s.deliveryFee ? money(s.deliveryFee) : 'gratuite'}`,
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join('');
  $('#heroActions').innerHTML = [
    s.phone && `<a class="btn" href="${telLink(s.phone)}">📞 Appeler</a>`,
    s.whatsapp && `<a class="btn ghost" href="${waLink(s.whatsapp, 'Bonjour ' + s.name)}" target="_blank" rel="noopener">WhatsApp</a>`,
  ].filter(Boolean).join('');
  renderMenu(); renderReviews(); renderFooter(); renderCartUi(); checkActiveOrder();
}

function renderMenu() {
  const cats = D.categories.filter((c) => D.products.some((p) => p.categoryId === c.id));
  $('#chips').innerHTML = cats.map((c) => `<a href="#cat-${c.id}">${esc(c.name)}</a>`).join('');
  $('.chips').classList.toggle('hidden', !cats.length);
  $('#menu').innerHTML = cats.length ? cats.map((c) => `
    <h2 class="section-t" id="cat-${c.id}">${esc(c.name)}</h2>
    <div class="products">${D.products.filter((p) => p.categoryId === c.id).map(prodCard).join('')}</div>`).join('')
    : '<p class="muted center" style="padding:40px 0">Les produits arrivent bientôt.</p>';
}
function prodCard(p) {
  const q = cart[p.id] || 0;
  const img = p.image ? `<img class="ph" src="${esc(p.image)}" alt="" loading="lazy">` : `<div class="ph">🏪</div>`;
  return `<div class="prod ${p.available ? '' : 'off'}" data-id="${p.id}">${img}
    <div class="info"><h4>${esc(p.name)}</h4>${p.description ? `<p>${esc(p.description)}</p>` : ''}
    <div class="bottom"><span class="price">${money(p.price)}</span>
    ${!p.available ? '<span class="badge gray">Indisponible</span>' : q ? `<span class="qty"><button data-a="-" aria-label="Retirer">−</button><span>${q}</span><button data-a="+" aria-label="Ajouter">+</button></span>` : '<button class="btn sm" data-a="+">Ajouter</button>'}
    </div></div></div>`;
}
function renderReviews() {
  const r = D.rating;
  $('#ratingSum').textContent = r.count ? `${r.avg}/5 · ${r.count} avis` : '';
  $('#reviews').innerHTML = D.reviews.length ? D.reviews.map((v) => `
    <div class="review"><div class="stars">${'★'.repeat(v.rating)}<span style="color:#ddd">${'★'.repeat(5 - v.rating)}</span></div>
    <p style="margin:6px 0">${esc(v.comment)}</p><div class="small muted"><b>${esc(v.name)}</b>${v.verified ? ' · ✅ client vérifié' : ''} · ${fmtDate(v.createdAt)}</div></div>`).join('')
    : '<p class="muted">Soyez le premier à laisser un avis !</p>';
}
function renderFooter() {
  const s = D.settings;
  const soc = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['tiktok', 'TikTok']].filter(([k]) => s[k]).map(([k, n]) => `<a href="${esc(s[k])}" target="_blank" rel="noopener">${n}</a>`).join(' · ');
  $('#footer').innerHTML = `<div class="foot-cta"><a href="/livreur?boutique=${encodeURIComponent(SLUG)}"><span class="i">🏍️</span><span>Espace livreur<small>Livrer pour cette boutique</small></span></a><a href="/admin"><span class="i">🏪</span><span>Espace commerçant<small>Gérer ma boutique</small></span></a></div><b>${esc(s.name)}</b><br>${esc(s.address || '')}${s.phone ? ` · <a href="${telLink(s.phone)}">${esc(s.phone)}</a>` : ''}<br>${esc(s.openHours || '')}
    ${soc ? `<br>${soc}` : ''}${s.footer ? `<br><span class="muted">${esc(s.footer)}</span>` : ''}`;
}

/* ----- panier ----- */
function renderCartUi() {
  const n = cartCount();
  $('#cartCount').textContent = n;
  const fab = $('#cartFab');
  fab.classList.toggle('hidden', !n);
  fab.innerHTML = `<span class="row between" style="width:100%"><span>🛒 Voir mon panier (${n})</span><b>${money(subtotal())}</b></span>`;
  $$('.prod').forEach((el) => { const p = prodById(el.dataset.id); if (p) el.outerHTML = prodCard(p); });
}
function changeQty(id, d) {
  const q = Math.max(0, Math.min(50, (cart[id] || 0) + d));
  if (q) cart[id] = q; else delete cart[id];
  saveCart(); renderCartUi();
}
$('#menu').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  changeQty(b.closest('.prod').dataset.id, b.dataset.a === '+' ? 1 : -1);
});
$('#cartFab').onclick = $('#cartTop').onclick = openCart;

function openCart() {
  const s = D.settings;
  const bg = document.createElement('div');
  bg.className = 'drawer-bg';
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  const render = () => {
    const items = cartItems();
    if (!items.length) { bg.innerHTML = `<div class="drawer"><div class="row between"><h3>Mon panier</h3><button class="btn light sm" id="x">✕</button></div><p class="muted center" style="margin:40px 0">Votre panier est vide.</p></div>`; $('#x', bg).onclick = close; return; }
    const sub = subtotal(), fee = orderType === 'delivery' ? s.deliveryFee : 0;
    const saved = JSON.parse(localStorage.getItem('cust') || '{}');
    bg.innerHTML = `<div class="drawer">
      <div class="row between"><h3>Mon panier</h3><button class="btn light sm" id="x">✕</button></div>
      ${items.map(({ p, qty }) => `<div class="cart-line" data-id="${p.id}"><div class="grow"><b>${esc(p.name)}</b><div class="small muted">${money(p.price)}</div></div>
        <span class="qty"><button data-a="-">−</button><span>${qty}</span><button data-a="+">+</button></span><b style="min-width:80px;text-align:right">${money(p.price * qty)}</b></div>`).join('')}
      <div class="seg" style="margin:16px 0"><button data-t="delivery" class="${orderType === 'delivery' ? 'on' : ''}">🏍️ Livraison</button><button data-t="pickup" class="${orderType === 'pickup' ? 'on' : ''}">🏪 Sur place / à emporter</button></div>
      <form id="ordForm">
        <div class="grid2"><div class="field"><label>Nom *</label><input type="text" id="oName" value="${esc(saved.name || '')}" maxlength="60" required></div>
        <div class="field"><label>Téléphone *</label><input type="tel" id="oPhone" value="${esc(saved.phone || '')}" placeholder="77 000 00 00" maxlength="20" required></div></div>
        ${orderType === 'delivery' ? `<div class="field"><label>Adresse de livraison *</label><input type="text" id="oAddr" value="${esc(saved.address || '')}" placeholder="Quartier, rue, repère connu…" maxlength="200" required>
          <button type="button" class="btn light sm" id="gps" style="margin-top:8px">📍 ${myPos ? 'Position enregistrée ✓' : 'Utiliser ma position (recommandé)'}</button>
          <div class="small muted" style="margin-top:4px">Le livreur verra votre position pour vous trouver plus facilement.</div></div>` : ''}
        <div class="field"><label>Note (optionnel)</label><input type="text" id="oNote" maxlength="300" placeholder="Sans piment, sonner 2 fois…"></div>
        <div class="field"><label>Paiement</label><select id="oPay">${s.paymentMethods.map((m) => `<option>${esc(m.name)}</option>`).join('')}</select>
          ${s.paymentInfo ? `<div class="small muted" style="margin-top:4px">${esc(s.paymentInfo)}</div>` : ''}</div>
        <div style="margin:14px 0">
          <div class="sum-line"><span>Sous-total</span><span>${money(sub)}</span></div>
          ${orderType === 'delivery' ? `<div class="sum-line"><span>Livraison</span><span>${fee ? money(fee) : 'Gratuite'}</span></div>` : ''}
          <div class="sum-line total"><span>Total</span><span>${money(sub + fee)}</span></div></div>
        ${s.minOrder && sub < s.minOrder ? `<p class="small" style="color:var(--bad)">Commande minimum : ${money(s.minOrder)}</p>` : ''}
        ${!s.isOpen ? '<p class="small" style="color:var(--bad)">Nous sommes fermés pour le moment.</p>' : ''}
        <button class="btn block" id="send" ${!s.isOpen || sub < s.minOrder ? 'disabled' : ''}>Envoyer ma commande</button>
      </form></div>`;
    $('#x', bg).onclick = close;
    $$('.cart-line button', bg).forEach((b) => b.onclick = () => { changeQty(b.closest('.cart-line').dataset.id, b.dataset.a === '+' ? 1 : -1); render(); });
    $$('.seg button', bg).forEach((b) => b.onclick = () => { keepForm(); orderType = b.dataset.t; render(); });
    const gps = $('#gps', bg);
    if (gps) gps.onclick = async () => {
      gps.disabled = true; gps.textContent = 'Localisation…';
      try { myPos = await getPosition(); gps.textContent = 'Position enregistrée ✓'; toast('Position enregistrée', 'ok'); }
      catch (e) { gps.textContent = '📍 Utiliser ma position'; toast(e.message, 'err'); }
      gps.disabled = false;
    };
    $('#ordForm', bg).onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('#send', bg); btn.disabled = true; btn.textContent = 'Envoi…';
      const body = {
        type: orderType, name: $('#oName', bg).value, phone: $('#oPhone', bg).value, note: $('#oNote', bg).value, payment: $('#oPay', bg).value,
        address: orderType === 'delivery' ? $('#oAddr', bg).value : '', items: Object.entries(cart).map(([id, qty]) => ({ id, qty })),
        lat: orderType === 'delivery' && myPos ? myPos.lat : undefined, lng: orderType === 'delivery' && myPos ? myPos.lng : undefined,
      };
      try {
        const r = await api(API + '/orders', { method: 'POST', body });
        localStorage.setItem('cust', JSON.stringify({ name: body.name, phone: body.phone, address: body.address || saved.address || '' }));
        localStorage.setItem('lastOrder', r.code);
        for (const k of Object.keys(cart)) delete cart[k]; saveCart();
        location.href = '/suivi?code=' + r.code;
      } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = 'Envoyer ma commande'; }
    };
  };
  const keepForm = () => {
    const g = (id) => $(id, bg)?.value;
    try { localStorage.setItem('cust', JSON.stringify({ name: g('#oName') || '', phone: g('#oPhone') || '', address: g('#oAddr') || JSON.parse(localStorage.getItem('cust') || '{}').address || '' })); } catch {}
  };
  render();
}

/* ----- avis ----- */
let rating = 0;
$('#stars').addEventListener('click', (e) => {
  const v = Number(e.target.dataset.v); if (!v) return;
  rating = v; $$('#stars span').forEach((s) => s.classList.toggle('on', Number(s.dataset.v) <= v));
});
$('#reviewForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!rating) return toast('Choisissez une note (étoiles).', 'err');
  try {
    await api(API + '/reviews', { method: 'POST', body: { name: $('#rvName').value, comment: $('#rvText').value, rating, code: localStorage.getItem('lastOrder') || undefined } });
    toast('Merci ! Votre avis sera publié après validation.', 'ok');
    e.target.reset(); rating = 0; $$('#stars span').forEach((s) => s.classList.remove('on'));
  } catch (err) { toast(err.message, 'err'); }
};

/* ----- bandeau « suivre ma commande » ----- */
async function checkActiveOrder() {
  const code = localStorage.getItem('lastOrder');
  if (!code) return;
  try {
    const o = await api('/api/orders/' + encodeURIComponent(code));
    if (['delivered', 'rejected', 'cancelled'].includes(o.status) || o.shop.slug !== SLUG) return;
    $('#trackTxt').textContent = `Commande ${o.code} : ${STATUS_LABEL[o.status]}`;
    $('#trackLink').href = '/suivi?code=' + o.code;
    $('#trackBanner').classList.remove('hidden');
  } catch {}
}

load().catch((e) => {
  document.body.innerHTML = `<div class="login-box"><div class="card center stack"><h2>Boutique introuvable</h2><p class="muted">${esc(e.status === 404 ? "Cette boutique n'existe pas ou n'est plus disponible." : e.message)}</p><a class="btn" href="/">Voir les boutiques</a></div></div>`;
});
