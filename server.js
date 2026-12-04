'use strict';
// Lancement en local : npm start  →  http://localhost:3000
// (sur Vercel, c'est api/index.js qui est utilisé)
const app = require('./lib/app');
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`\n  ✅ Serveur démarré sur http://localhost:${PORT}`);
  console.log(`     Site client : http://localhost:${PORT}/`);
  console.log(`     Admin       : http://localhost:${PORT}/admin`);
  console.log(`     Livreurs    : http://localhost:${PORT}/livreur`);
  if (!process.env.ADMIN_PASSWORD) console.log('\n  ⚠️  Mot de passe admin par défaut : admin123 — changez-le dès la première connexion.\n');
});
