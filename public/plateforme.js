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
$('#search').oninput = render; $('#filter').onchange = render;
const PN = { trial: 'Essai gratuit', monthly: 'Mensuel', yearly: 'Annuel', custom: 'Personnalisé' };
const fmtDay = (t) => new Date(t).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
const subBadge = (s) => s.status !== 'active' ? '<span class="badge bad">Suspendue</span>' : s.expired ? '<span class="badge bad">Expirée</span>' : s.daysLeft <= 7 ? '<span class="badge warn">Expire bientôt</span>' : '<span class="badge ok">Active</span>';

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
    <div class="stat"><span class="muted small">En ligne</span><b>${SHOPS.filter((s) => s.status === 'active' && !s.expired).length}</b></div>
    <div class="stat"><span class="muted small">Expirées</span><b>${SHOPS.filter((s) => s.expired).length}</b></div>
    <div class="stat"><span class="muted small">Encaissé (abonnements)</span><b>${money(sum('paid'))}</b></div>
    <div class="stat"><span class="muted small">Commandes (total)</span><b>${sum('orders')}</b></div>
    <div class="stat"><span class="muted small">Volume livré</span><b>${money(sum('revenue'))}</b></div>`;
  const t = $('#search').value.trim().toLowerCase();
  const f = $('#filter').value;
  const ok = { '': () => true, trial: (s) => s.plan === 'trial' && !s.expired, paid: (s) => s.plan !== 'trial' && !s.expired, soon: (s) => !s.expired && s.daysLeft <= 7, expired: (s) => s.expired, suspended: (s) => s.status !== 'active' }[f];
  const rows = SHOPS.filter((s) => ok(s) && (!t || [s.name, s.slug, s.email, s.city].join(' ').toLowerCase().includes(t)));
  $('#list').innerHTML = rows.map((s) => `
    <div class="card" style="margin-bottom:10px" data-id="${s.id}" data-owner="${s.ownerId}">
      <div class="row between wrap-r"><div><b>${esc(s.name)}</b> ${subBadge(s)}
        <div class="small muted">${esc(s.businessType || '')}${s.city ? ' · ' + esc(s.city) : ''} · créée le ${fmtDate(s.createdAt)}</div></div>
        <a class="btn light sm" target="_blank" href="/s/${encodeURIComponent(s.slug)}">/s/${esc(s.slug)} ↗</a></div>
      <div class="small" style="margin:8px 0">👤 ${esc(s.email)}${s.ownerName ? ' (' + esc(s.ownerName) + ')' : ''}<br>
        📦 ${s.orders} commande(s) · 💰 ${money(s.revenue)} livrés · 🏍️ ${s.drivers} livreur(s)${s.lastOrder ? ' · dernière commande ' + fmtDate(s.lastOrder) : ''}</div>
      <div class="small" style="margin:0 0 8px;padding:8px 10px;border-radius:10px;background:var(--primary-l)">💳 <b>${PN[s.plan] || s.plan}</b> · ${s.expired ? 'expiré le' : 'valable jusqu\'au'} <b>${fmtDay(s.until)}</b>${s.expired ? '' : ` (${s.daysLeft} j)`} · déjà payé : ${money(s.paid)}</div>
      <div class="acts row wrap-r">
        <button class="btn sm" data-a="pay">💰 Enregistrer un paiement</button>
        <button class="btn light sm" data-a="days">➕ Ajouter des jours</button>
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
    } else if (a === 'pay') {
      return modal(`<h3>Paiement — ${esc(s.name)}</h3>
        <p class="muted small" style="margin-bottom:10px">L'abonnement est prolongé à partir de la date d'expiration (ou d'aujourd'hui si déjà expiré), et la boutique est réactivée.</p>
        <div class="field"><label>Formule</label><select id="pPlan"><option value="monthly">Mensuel — 10 000 FCFA (+1 mois)</option><option value="yearly">Annuel — 100 000 FCFA (+12 mois)</option><option value="custom">Autre montant / durée</option></select></div>
        <div id="pCustom" class="grid2 hidden"><div class="field"><label>Montant (FCFA)</label><input type="number" id="pAmount" min="0"></div><div class="field"><label>Durée (mois)</label><input type="number" id="pMonths" min="1" max="36" value="1"></div></div>
        <div class="field"><label>Moyen de paiement</label><select id="pMethod"><option>Wave</option><option>Orange Money</option><option>Espèces</option><option>Autre</option></select></div>
        <div class="field"><label>Note (facultatif)</label><input type="text" id="pNote" maxlength="200"></div>
        <button class="btn block" id="pOk">Valider le paiement</button>`, (m, close) => {
        $('#pPlan', m).onchange = () => $('#pCustom', m).classList.toggle('hidden', $('#pPlan', m).value !== 'custom');
        $('#pOk', m).onclick = async () => {
          try {
            const r = await call(`/api/platform/shops/${id}/payment`, 'POST', { plan: $('#pPlan', m).value, amount: $('#pAmount', m).value, months: $('#pMonths', m).value, method: $('#pMethod', m).value, note: $('#pNote', m).value });
            close(); await reload(); toast('Paiement enregistré ✔ — valable jusqu\'au ' + fmtDay(r.until), 'ok');
          } catch (err) { toast(err.message, 'err'); }
        };
      });
    } else if (a === 'days') {
      const v = prompt(`Ajouter combien de jours à « ${s.name} » ? (négatif pour en retirer)`, '30');
      if (v === null) return;
      await call(`/api/platform/shops/${id}/subscription`, 'POST', { days: parseInt(v, 10) });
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
