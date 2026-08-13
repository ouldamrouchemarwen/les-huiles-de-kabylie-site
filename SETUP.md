# Dashboard Les Huiles de Kabylie — Guide de mise en service

Ce document explique comment finaliser la mise en service : créer le projet
Supabase, brancher les clés, créer votre compte admin, configurer Meta
Conversions API (CAPI) et déployer sur Netlify.

Fichiers ajoutés/modifiés dans ce projet :

```
supabase/schema.sql          → schéma de base de données à exécuter dans Supabase
netlify/functions/capi-event.js → fonction serverless qui parle à Meta CAPI
netlify.toml                 → config Netlify (functions + no-index sur /admin)
js/supabaseClient.js         → clés Supabase (à compléter), partagé landing + admin
js/main.js                   → formulaire relié à Supabase + Meta CAPI (modifié)
index.html                   → ajout des scripts Supabase (modifié)
admin/index.html              → page de connexion du dashboard
admin/dashboard.html          → dashboard (commandes, stock, paniers abandonnés)
admin/css/admin.css
admin/js/auth.js
admin/js/dashboard.js
```

---

## 1. Créer le projet Supabase

1. Allez sur [supabase.com](https://supabase.com) → **New project** (le plan gratuit suffit largement pour ce volume).
2. Notez le mot de passe de la base (pas nécessaire pour la suite, mais gardez-le).
3. Une fois le projet créé, allez dans **SQL Editor** → **New query**.
4. Copiez-collez tout le contenu de [`supabase/schema.sql`](supabase/schema.sql) et cliquez **Run**.
   Cela crée les tables `orders`, `abandoned_carts`, `product_stock`, les triggers et les policies de sécurité (Row Level Security).
5. Allez dans **Project Settings → API**. Notez :
   - **Project URL** (ex: `https://abcdefgh.supabase.co`)
   - **anon public key** (clé publique, longue chaîne commençant par `eyJ...`)

   ⚠️ Utilisez bien la clé **anon**, jamais la clé **service_role** (celle-ci ne doit jamais apparaître dans du code côté navigateur).

6. Ouvrez [`js/supabaseClient.js`](js/supabaseClient.js) et remplacez :
   ```js
   var SUPABASE_URL = "https://YOUR-PROJECT-REF.supabase.co";
   var SUPABASE_ANON_KEY = "YOUR-SUPABASE-ANON-KEY";
   ```
   par vos propres valeurs. Ce fichier est partagé par la landing page et le dashboard admin — une seule modification suffit.

## 2. Créer votre compte admin

Le dashboard utilise Supabase Auth (email + mot de passe), aucune inscription publique n'est possible.

1. Dans Supabase : **Authentication → Users → Add user → Create new user**.
2. Renseignez votre email et un mot de passe. Cochez **Auto Confirm User**.
3. C'est ce compte qui vous permettra de vous connecter sur `/admin`.

Vous pouvez créer plusieurs comptes (un par personne qui gère les commandes) de la même façon.

## 3. Initialiser le stock

Dans Supabase : **Table Editor → product_stock**, éditez la ligne unique et renseignez `stock_quantity` avec votre stock réel de départ (ou faites-le directement depuis le dashboard une fois connecté).

## 4. Configurer Meta Conversions API (CAPI)

Le token d'accès Meta est **secret** : il ne doit jamais être écrit dans le code, seulement dans les variables d'environnement Netlify (la fonction serverless `capi-event.js` le lit côté serveur uniquement).

### Générer le token

1. Allez sur [Meta Events Manager](https://business.facebook.com/events_manager2) → sélectionnez votre pixel (`820169184496775`, déjà présent dans `index.html`).
2. Onglet **Paramètres** → section **Conversions API** → **Générer un token d'accès manuellement** (ou créez un System User dans Business Settings pour un token qui n'expire pas — recommandé en production).
3. Copiez ce token.

### Ajouter les variables d'environnement sur Netlify

Dans Netlify : **Site configuration → Environment variables**, ajoutez :

| Clé | Valeur |
|---|---|
| `META_PIXEL_ID` | `820169184496775` |
| `META_CAPI_ACCESS_TOKEN` | le token généré ci-dessus |
| `META_TEST_EVENT_CODE` | *(optionnel)* code affiché dans l'onglet "Test Events" du Events Manager, pour vérifier que les événements arrivent bien avant de le retirer |
| `ALLOWED_ORIGIN` | l'URL de votre site Netlify, ex: `https://leshuilesdekabylie.netlify.app` (sinon `*` par défaut) |

Redéployez le site après avoir ajouté les variables (Netlify ne les applique qu'au build/déploiement suivant des fonctions).

### Comment les événements sont envoyés

- **Lead** : envoyé à la validation du formulaire sur la landing page (commande passée, pas encore confirmée par téléphone). Envoyé à la fois via le Pixel navigateur (`fbq`) et via CAPI avec le **même `event_id`**, pour que Meta déduplique automatiquement les deux envois.
- **Purchase** : envoyé automatiquement par le dashboard admin la première fois qu'une commande passe au statut **Confirmée** (c'est le moment où la vente est réellement validée par téléphone — avant la livraison, pour optimiser plus tôt dans le funnel). Cet événement est envoyé uniquement côté serveur (CAPI), il n'y a pas d'équivalent Pixel navigateur à ce moment-là puisque le client n'est plus sur le site.
- Toutes les données personnelles (téléphone, prénom, nom, wilaya) sont hashées en SHA256 côté serveur avant l'envoi à Meta, jamais en clair.

Si vous préférez déclencher le `Purchase` plutôt au passage en **Livrée** (encaissement effectif), il suffit de changer une condition dans [`admin/js/dashboard.js`](admin/js/dashboard.js) (fonction `onStatusChange`, remplacer `newStatus === "confirmee"` par `newStatus === "livree"`).

## 5. Déployer sur Netlify

Si le site est déjà connecté à Netlify (déploiement continu depuis un repo Git), il suffit de pousser ces changements — `netlify.toml` active automatiquement le dossier `netlify/functions`.

Si vous déployez manuellement (drag & drop du dossier), utilisez plutôt [Netlify CLI](https://docs.netlify.com/cli/get-started/) (`netlify deploy`) pour que les fonctions serverless soient bien prises en compte — un simple glisser-déposer du dossier ne déploie pas `netlify/functions`.

## 6. Accéder au dashboard

Une fois déployé : `https://votre-site.netlify.app/admin`
Connectez-vous avec le compte créé à l'étape 2.

Le dossier `/admin` est exclu de l'indexation (`noindex`) mais reste accessible à quiconque a le lien — c'est **Supabase Auth** qui protège réellement l'accès aux données, pas l'obscurité de l'URL.

## 7. Vérifier que tout fonctionne

1. Passez une commande test sur la landing page → vérifiez qu'elle apparaît dans **Table Editor → orders** sur Supabase, et dans le dashboard admin.
2. Dans le dashboard, changez son statut à **Confirmée** → vérifiez sur [Meta Events Manager → Test Events](https://business.facebook.com/events_manager2) (si `META_TEST_EVENT_CODE` est configuré) que l'événement `Purchase` arrive bien avec un statut "Server" et dédupliqué.
3. Saisissez juste un numéro de téléphone dans le formulaire sans valider, quittez le champ → vérifiez qu'une ligne apparaît dans **abandoned_carts** et dans le panneau "Paniers abandonnés" du dashboard.

## Notes de sécurité

- La clé `anon` de Supabase est publique par conception — c'est normal qu'elle soit visible dans le code source du navigateur. La vraie protection vient des policies **Row Level Security** définies dans `schema.sql` : le rôle public (`anon`) ne peut qu'insérer des commandes/paniers, jamais les lire ni les modifier ; seul un compte admin authentifié (`authenticated`) a un accès complet.
- Ne mettez jamais la clé `service_role` Supabase ni le token Meta CAPI dans un fichier JS servi au navigateur.
