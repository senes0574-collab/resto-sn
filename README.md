# Site de commande en ligne — Restaurant / Boulangerie / Fast-food (Sénégal)

Site complet avec **espace admin**, **espace livreur moto-taxi** et **suivi de livraison sur carte**.
Tout est modifiable depuis l'admin : nom, logo, couleurs, menu, prix, photos, horaires, contacts, frais de livraison, moyens de paiement (Wave, Orange Money, cash…).

## Pages
| Page | Adresse | Rôle |
|---|---|---|
| Site client | `/` | Menu, panier, commande, avis |
| Suivi | `/suivi` | Le client suit sa commande et son livreur sur la carte |
| Admin | `/admin` | Commandes, carte, menu, avis, livreurs, paramètres |
| Livreur | `/livreur` | Inscription, acceptation des livraisons, GPS |

## Comment ça marche
1. Le client commande (nom, téléphone, adresse + position GPS) et reçoit un **code de suivi**.
2. L'admin voit la commande arriver sur son tableau de bord (alerte sonore) et **accepte ou refuse**, puis fait avancer : *En préparation → Prête*.
3. Une fois acceptée, la commande apparaît chez les **livreurs en ligne** ; le premier qui clique **Accepter** la prend (l'admin peut aussi assigner un livreur).
4. Le livreur voit le nom, le téléphone et la **position du client** (après acceptation seulement), avec un bouton d'itinéraire. Il confirme « J'ai récupéré » puis « Livrée ».
5. Le client et l'admin voient le livreur bouger sur la carte ; le client peut partager sa position avec le livreur.
6. Les **avis** restent invisibles tant que l'admin ne les a pas publiés.

Le suivi « en direct » fonctionne par actualisation automatique (client : 6 s, livreur : 5–8 s, admin : 8 s), ce qui convient à Vercel.

## Déploiement sur Vercel
1. Importez le dépôt GitHub dans Vercel (aucun réglage de build : `vercel.json` suffit).
2. **Ajoutez une base Redis** : Vercel → votre projet → onglet *Storage* → *Create / Connect* → **Upstash Redis** (offre gratuite). Cela ajoute automatiquement les variables `KV_REST_API_URL` et `KV_REST_API_TOKEN`.
3. Variable `ADMIN_PASSWORD` : mot de passe initial de l'admin (à définir **avant la première visite** ; sinon `admin123` est utilisé). Vous pourrez le changer ensuite dans *Admin → Paramètres*.
4. Redéployez, puis ouvrez `/admin`.

> Sans base Redis connectée, l'API répond « Base de données non connectée » : rien n'est perdu, il suffit d'ajouter Upstash et de redéployer.

## En local
```bash
npm install
npm start          # http://localhost:3000
```
Sans Redis, les données sont gardées dans `data/db.json` (créé automatiquement). Avec `KV_REST_API_URL` et `KV_REST_API_TOKEN` définies, c'est Redis qui est utilisé, comme sur Vercel.

## Bon à savoir
- **HTTPS** requis pour le GPS (Vercel le fournit).
- Le GPS du livreur s'arrête quand l'écran du téléphone se verrouille : la page doit rester ouverte. Pour un usage intensif, prévoir plus tard une application mobile.
- **Coût Redis** : chaque page ouverte (admin, livreur en ligne, client qui suit) fait quelques requêtes toutes les 5–8 s. L'offre gratuite d'Upstash suffit pour tester ; en production, comptez quelques dollars par mois.
- Les photos sont réduites automatiquement avant l'envoi et stockées dans la base.
- Cartes : OpenStreetMap (gratuit, sans clé).

## Sécurité
Mots de passe et PIN hachés (scrypt), prix recalculés côté serveur, limitation des tentatives de connexion et de commande, images vérifiées (JPG/PNG/WebP), contenu échappé, accès séparés admin / livreur, un livreur suspendu perd l'accès immédiatement.

## Structure
```
api/index.js       point d'entrée Vercel
lib/app.js         API (Express)
lib/store.js       stockage : Redis (Upstash) ou fichier local
server.js          lancement en local
public/            pages et scripts (index, suivi, admin, livreur)
vercel.json        configuration Vercel
```
