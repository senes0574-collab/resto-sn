'use strict';
/** Offre commerciale de la plateforme (modifiable ici). */
const DAY = 86400000;
module.exports = {
  trialDays: 90,
  monthly: 10000,
  yearly: 100000,
  currency: 'FCFA',
  contact: { email: 'senes0574@gmail.com', phone: '77 123 38 42', whatsapp: '221771233842' },
  DAY,
  /** Ajoute n mois calendaires à une date (ms). */
  addMonths(ms, n) { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); },
};
