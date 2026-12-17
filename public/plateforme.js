/* Panneau du propriétaire de la plateforme : superviser, suspendre, supprimer les boutiques */
let TOKEN = localStorage.getItem('platformToken') || '';
let SHOPS = [];
const call = (url, method = 'GET', body) => api(url, { method, body, token: TOKEN });

$('#loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try { const r = await api('/api/platform/login', { method: 'POST', body: { password: $('#pw').value } }); TOKEN = r.token; localStorage.setItem('platformToken', TOKEN); start(); }
  catch (err) { toast(err.message, 'err'); }
};
$('#logout').onclick = () => { localStorage.removeItem('platformToken'); location.reload(); };
$('#search').oninput = render;

async function start() {
  try { SHOPS = await call('/api/platform/shops'); }
  catch (e) { if (e.status === 401) localStorage.removeItem('platformToken'); $('#login').classList.remove('hidden'); $('#app').classList.add('hidden'); if (TOKEN && e.status !== 401) toast(e.message, 'err'); return; }
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  render();
}
async function reload() { SHOPS = await call('/api/platform/shops'); render(); }

function render() {
  const sum = (k) => SHOPS.reduce((n, s) => n + s[k], 0);
  $('#stats').innerHTML = `
    <div class="stat"><span class="muted small">Boutiques</span><b>${SHOPS.length}</b></div>
    <div class="stat"><span class="muted small">Actives</span><b>${SHOPS.filter((s) => s.status === 'active').length}</b></div>
    <div class="stat"><span class="muted small">Commandes (total)</span><b>${sum('orders')}</b></div>
    <div class="stat"><span class="muted small">Volume livré</span><b>${money(sum('revenue'))}</b></div>`;
  const t = $('#search').value.trim().toLowerCase();
  const rows = SHOPS.filter((s) => !t || [s.name, s.slug, s.email, s.city].join(' ').toLowerCase().includes(t));
  $('#list').innerHTML = rows.map((s) => `
    <div class="card" style="margin-bottom:10px" data-id="${s.id}" data-owner="${s.ownerId}">
      <div class="row between wrap-r"><div><b>${esc(s.name)}</b> <span class="badge ${s.status === 'active' ? 'ok' : 'bad'}">${s.status === 'active' ? 'Active' : 'Suspendue'}</span>
        <div class="small muted">${esc(s.businessType || '')}${s.city ? ' · ' + esc(s.city) : ''} · créée le ${fmtDate(s.createdAt)}</div></div>
        <a class="btn light sm" target="_blank" href="/s/${encodeURIComponent(s.slug)}">/s/${esc(s.slug)} ↗</a></div>
      <div class="small" style="margin:8px 0">👤 ${esc(s.email)}${s.ownerName ? ' (' + esc(s.ownerName) + ')' : ''}<br>
        📦 ${s.orders} commande(s) · 💰 ${money(s.revenue)} livrés · 🏍️ ${s.drivers} livreur(s)${s.lastOrder ? ' · dernière commande ' + fmtDate(s.lastOrder) : ''}</div>
      <div class="acts row wrap-r">
        ${s.status === 'active' ? '<button class="btn light sm" data-a="suspended">Suspendre</button>' : '<button class="btn ok sm" data-a="active">Réactiver</button>'}
        <button class="btn light sm" data-a="reset">Réinitialiser le mot de passe</button>
        <button class="btn bad sm" data-a="delete">Supprimer</button></div>
    </div>`).join('') || '<p class="muted">Aucune boutique.</p>';
}

$('#list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const card = b.closest('[data-id]'), id = card.dataset.id, s = SHOPS.find((x) => x.id === id), a = b.dataset.a;
  try {
    if (a === 'suspended' || a === 'active') {
      if (a === 'suspended' && !confirm(`Suspendre « ${s.name} » ? Sa boutique sera hors ligne.`)) return;
      await call('/api/platform/shops/' + id, 'PUT', { status: a });
    } else if (a === 'reset') {
      if (!confirm(`Générer un mot de passe temporaire pour ${s.email} ?`)) return;
      const r = await call(`/api/platform/owners/${card.dataset.owner}/reset-password`, 'POST', {});
      return modal(`<h3>Mot de passe temporaire</h3><p class="muted small" style="margin-bottom:10px">Transmettez-le à ${esc(s.email)}. Il pourra le changer dans Paramètres. Ce mot de passe ne sera plus affiché.</p><input type="text" value="${esc(r.password)}" readonly onclick="this.select()" style="font-size:1.2rem;text-align:center"><button class="btn block" style="margin-top:12px" id="ok">Fermer</button>`, (m, close) => { $('#ok', m).onclick = close; });
    } else if (a === 'delete') {
      if (prompt(`Supprimer DÉFINITIVEMENT « ${s.name} » et toutes ses données (commandes, produits, livreurs, avis) ?\nTapez le lien de la boutique pour confirmer : ${s.slug}`) !== s.slug) return;
      await call('/api/platform/shops/' + id, 'DELETE');
    }
    await reload(); toast('Fait ✔', 'ok');
  } catch (err) { toast(err.message, 'err'); }
});

start();
