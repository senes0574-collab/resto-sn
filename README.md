# Site de commande en ligne — Restaurant / Boulangerie / Fast-food (Sénégal)

Site complet avec **espace admin**, **espace livreur moto-taxi** et **suivi de livraison en temps réel** sur carte.
Tout est modifiable depuis l'admin : nom, logo, couleurs, menu, prix, photos, horaires, contacts, frais de livraison, moyens de paiement (Wave, Orange Money, cash…).

## Démarrage

```bash
npm install
npm start
```

- Site client : http://localhost:3000/
- Admin : http://localhost:3000/admin  (mot de passe par défaut : `admin123` — **à changer dès la 1re connexion**)
- Livreurs : http://localhost:3000/livreur
- Suivi client : http://localhost:3000/suivi

Variables d'environnement (optionnelles) :

| Variable | Rôle |
|---|---|
| `PORT` | Port du serveur (défaut 3000) |
| `ADMIN_PASSWORD` | Mot de passe admin initial (évite le mot de passe par défaut) |
| `DATA_DIR` | Dossier des données et images (défaut `./data`) — **à sauvegarder régulièrement** |

## Comment ça marche

1. **Le client** choisit ses plats, renseigne nom, téléphone, adresse (et partage sa position GPS), puis envoie la commande. Il reçoit un **code de suivi** (ex. `K7P2M9XA`).
2. **L'admin** voit la commande apparaître instantanément dans son tableau de bord (alerte sonore). Il **accepte ou refuse**, puis fait avancer : *En préparation → Prête*.
3. Dès qu'une commande est acceptée, elle apparaît chez les **livreurs en ligne**. Le premier qui clique **Accepter** la prend. (L'admin peut aussi assigner un livreur manuellement.)
4. Le livreur voit alors le nom, le téléphone et la **position du client** sur la carte, avec un bouton d'itinéraire. Il confirme « J'ai récupéré » puis « Livrée ».
5. Pendant ce temps, **le client et l'admin voient le livreur bouger en direct** sur la carte. Le client peut aussi partager sa position en continu avec le livreur.
6. **Avis** : les clients laissent un avis, qui reste **invisible tant que l'admin ne l'a pas publié** (onglet Avis).

### Livreurs
Les livreurs s'inscrivent sur `/livreur` (nom, téléphone, plaque, code PIN). L'admin **valide** chaque compte dans l'onglet *Livreurs* (il peut aussi en créer directement). Un livreur ne voit le nom et le numéro du client qu'**après** avoir accepté la livraison.

## Mise en ligne (important)

- **HTTPS obligatoire** : les navigateurs bloquent le GPS sur les sites non sécurisés (sauf `localhost`). Hébergez sur un VPS avec Nginx + Let's Encrypt, ou sur Render / Railway / Fly.io (HTTPS inclus).
- Il faut un hébergeur qui garde un **processus Node actif** et un **disque persistant** (pour `DATA_DIR`). Vercel/Netlify (serverless) ne conviennent pas à ce projet.
- Le suivi GPS fonctionne tant que la page livreur reste ouverte et l'écran allumé (limite des navigateurs mobiles : le GPS est suspendu quand l'écran se verrouille). Pour un usage intensif, prévoir plus tard une vraie application mobile.
- Les cartes utilisent OpenStreetMap (gratuit, sans clé API).

## Sécurité intégrée
Mots de passe et PIN hachés (scrypt), prix recalculés côté serveur, limitation des tentatives de connexion et de commandes, envoi d'images vérifié (JPG/PNG/WebP, 3 Mo max), contenu échappé contre les injections, sockets authentifiés.

## Structure
```
server.js          API + temps réel (Express + Socket.IO), stockage JSON
public/index.html  site client        public/shop.js
public/suivi.html  suivi commande     public/track.js
public/admin.html  tableau de bord    public/admin.js
public/livreur.html espace livreur    public/driver.js
public/style.css, common.js           styles et fonctions partagées
data/db.json       créé au 1er lancement (+ data/uploads/ pour les images)
```

## Pistes d'évolution
Paiement mobile automatisé (Wave/Orange Money API), notifications WhatsApp/SMS, plusieurs restaurants (marketplace), base PostgreSQL, application mobile livreur.
