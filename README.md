# Plateforme de boutiques en ligne — pour tous les commerçants (Sénégal)

N'importe quel commerçant peut **créer son compte et sa propre boutique en ligne**, l'administrer seul, recevoir des commandes et les faire livrer par **ses propres livreurs moto**, suivis sur carte.
Chaque boutique est totalement indépendante : nom, logo, couleurs, produits, prix, photos, horaires, contacts, frais de livraison, moyens de paiement (Wave, Orange Money, cash…), livreurs, avis, commandes.

## Pages
| Page | Adresse | Pour qui |
|---|---|---|
| Accueil / annuaire | `/` | Clients : liste des boutiques ; commerçants : « Créer ma boutique » |
| Boutique | `/s/<lien-de-la-boutique>` | Clients : catalogue, panier, commande, avis |
| Suivi | `/suivi?code=XXXX` | Client : suit sa commande et son livreur sur la carte |
| Espace commerçant | `/admin` | Créer son compte / se connecter ; commandes, carte, produits, avis, livreurs, paramètres |
| Espace livreur | `/livreur?boutique=<lien>` | Livreurs d'une boutique : inscription, courses, GPS |
| Propriétaire | `/plateforme` | Le propriétaire de la plateforme : voir, suspendre, supprimer les boutiques, réinitialiser un mot de passe |

## Comment ça marche
1. Un commerçant crée son compte sur `/admin` (e-mail, mot de passe, nom et lien de sa boutique), ajoute ses produits et partage le lien `/s/…`.
2. Le client commande (nom, téléphone, adresse + position GPS) et reçoit un **code de suivi**.
3. Le commerçant voit la commande arriver (alerte sonore), **accepte ou refuse**, puis fait avancer : *En préparation → Prête*.
4. Les **livreurs de cette boutique** (inscrits via `/livreur?boutique=…`, validés par le commerçant) voient la course ; le premier qui clique **Accepter** la prend. Il voit alors le nom, le téléphone et la position du client.
5. Le client et le commerçant voient le livreur bouger sur la carte (actualisation automatique toutes les 5 à 8 s).
6. Les **avis** restent invisibles tant que le commerçant ne les a pas publiés.

**Isolation** : toutes les données portent l'identifiant de leur boutique et chaque requête est filtrée dessus. Un commerçant ne peut ni voir, ni modifier, ni supprimer les données d'une autre boutique (vérifié par des tests automatiques).

## Mise en route (Supabase + Vercel)
Les tables sont **créées automatiquement** au premier démarrage : rien à exécuter dans Supabase.

1. **Supabase** → votre projet → bouton **Connect** → onglet *Connection string* → **Transaction pooler** (port 6543). Copiez l'adresse et remplacez `[YOUR-PASSWORD]` par le mot de passe de la base.
2. **Vercel** → projet → *Settings* → *Environment Variables*, ajoutez :
   - `DATABASE_URL` : l'adresse copiée à l'étape 1 ;
   - `PLATFORM_ADMIN_PASSWORD` : le mot de passe du panneau `/plateforme` (propriétaire).
3. **Redéployez** (Deployments → ⋯ → Redeploy). Ouvrez le site, créez une boutique de test sur `/admin`.

> Astuce : choisissez pour Supabase une région proche de celle des fonctions Vercel (par défaut `iad1`, Washington) pour des réponses plus rapides.

## En local
```bash
npm install
DATABASE_URL=postgres://... PLATFORM_ADMIN_PASSWORD=... npm start   # http://localhost:3000
```
(`DATABASE_URL` peut être votre projet Supabase ou un Postgres local.)

## Bon à savoir
- **HTTPS** requis pour le GPS (Vercel le fournit).
- Le GPS du livreur s'arrête quand l'écran du téléphone se verrouille : la page doit rester ouverte.
- Pas d'e-mail de confirmation ni de « mot de passe oublié » automatique : le propriétaire de la plateforme peut générer un mot de passe temporaire depuis `/plateforme`.
- Les photos sont réduites avant l'envoi et stockées dans la base (200 images max par boutique).
- Cartes : OpenStreetMap (gratuit, sans clé).
- Le lien d'une boutique ne peut pas être modifié après la création (pour que les liens partagés restent valides).

## Sécurité
Mots de passe et PIN hachés (scrypt), jetons de session stockés hachés, prix recalculés côté serveur, limitation des tentatives (connexion, inscription, commandes), images vérifiées, contenu échappé, accès séparés commerçant / livreur / propriétaire, boutique suspendue = accès coupé immédiatement. Les tables Supabase ont la sécurité RLS activée : la clé publique de Supabase ne donne accès à aucune donnée.

## Structure
```
api/index.js      point d'entrée Vercel
lib/app.js        API (Express)
lib/db.js         connexion PostgreSQL + création automatique des tables
lib/schema.js     schéma (copie lisible : supabase/schema.sql)
server.js         lancement en local
public/           pages (index, shop, suivi, admin, livreur, plateforme)
vercel.json       configuration Vercel
```


## Abonnements

- Chaque nouvelle boutique a **3 mois gratuits**, puis **10 000 FCFA/mois** ou **100 000 FCFA/an** (réglable dans `lib/plan.js`, avec les contacts affichés sur le site).
- À l'expiration, la boutique passe **hors ligne** automatiquement (clients, livreurs) ; le commerçant peut encore se connecter pour voir les tarifs et vous contacter. Ses données sont conservées.
- Dans `/plateforme` : enregistrer un paiement (prolonge l'abonnement), ajouter/retirer des jours, suspendre, supprimer, filtrer (essai, payantes, expire sous 7 jours, expirées).
- Les tables nécessaires sont ajoutées automatiquement à la base existante au prochain démarrage.
