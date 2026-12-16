'use strict';
// Lancement en local : DATABASE_URL=postgres://... npm start  →  http://localhost:3000
// (sur Vercel, c'est api/index.js qui est utilisé)
const app = require('./lib/app');
const db = require('./lib/db');
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`\n  ✅ Serveur démarré sur http://localhost:${PORT}`);
  console.log(`     Plateforme : http://localhost:${PORT}/`);
  console.log(`     Connexion / création de boutique : http://localhost:${PORT}/admin`);
  console.log(`     Propriétaire de la plateforme    : http://localhost:${PORT}/plateforme`);
  if (!db.configured) console.log('\n  ⚠️  DATABASE_URL non définie : ajoutez l\'adresse Postgres (Supabase) pour utiliser le site.\n');
  if (!process.env.PLATFORM_ADMIN_PASSWORD) console.log('  ⚠️  PLATFORM_ADMIN_PASSWORD non défini : le panneau /plateforme est désactivé.\n');
});
