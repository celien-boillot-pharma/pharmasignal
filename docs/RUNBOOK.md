# Runbook — exploitation

## Déploiement sur le serveur Medigreen

### Ce qu'il faut côté serveur (à demander à la DSI)
- Linux 64 bits avec **Docker Engine** et le plugin **docker compose** ; 2 vCPU, 4 Go de RAM et 20 Go de disque suffisent.
- Un sous-domaine (par exemple `signals.medigreen.fr`) dont le DNS pointe vers le serveur.
- Les ports **80 et 443** ouverts depuis Internet (certificat HTTPS automatique), et un accès SSH.
- Aucun autre port n'est exposé : Postgres, l'API, le worker et n8n restent sur le réseau interne Docker.

### Première installation
1. Cloner le dépôt sur le serveur, par exemple dans `/opt/pharmagreen-signals`.
2. Créer `infra/.env` à partir de `infra/.env.example` : `DOMAIN`, `POSTGRES_PASSWORD` (`openssl rand -base64 32`), `BACKUP_PASSPHRASE`. Ranger la phrase de sauvegarde **aussi** dans le gestionnaire de mots de passe.
3. Créer `.env.production` à partir de `.env.production.example` :
   - `WEB_ORIGIN` et `API_PUBLIC_URL` = `https://<DOMAIN>` ;
   - `MASTER_KEY` = **la même clé** que l'environnement actuel si l'on reprend ses données (sinon, recoller les clés dans Connecteurs) ;
   - `BOOTSTRAP_ADMIN_EMAIL` et `BOOTSTRAP_ADMIN_PASSWORD` pour le premier Admin ;
   - les garde-fous restent `LEMLIST_DRY_RUN=true` et `AUTO_PUSH_ENABLED=false`.
4. `cd infra && docker compose build && docker compose up -d`. Le service `migrate` applique les migrations puis l'initialisation sans démo, s'arrête, et l'API démarre ensuite.
5. Ouvrir `https://<DOMAIN>`, se connecter, **changer le mot de passe** (Administration), puis retirer `BOOTSTRAP_ADMIN_PASSWORD` de `.env.production`.
6. Connecteurs : coller les clés, Tester, activer les synchros. Pour les outils internes en OAuth : « Se connecter avec mon compte ».
7. Sauvegardes : ajouter la ligne cron indiquée en tête de `infra/backup.sh`, puis **tester une restauration** (section suivante).

### Reprendre les données de l'environnement actuel
1. Sur le Mac : `pg_dump --format=custom` de la base locale (port 54329), puis copie sur le serveur.
2. Sur le serveur : `pg_restore` dans le conteneur `postgres` **avant** le premier `up` de l'API (même `MASTER_KEY`, sinon les secrets des connecteurs sont illisibles).
3. Masquer la démo si elle est visible : `docker compose run --rm migrate sh -c './node_modules/.bin/tsx scripts/demo.ts hide'`.

### Mise à jour
```
cd /opt/pharmagreen-signals && git pull
cd infra && APP_VERSION=$(git rev-parse --short HEAD) docker compose build
APP_VERSION=$(git rev-parse --short HEAD) docker compose up -d
```
Les migrations passent automatiquement, sous verrou. Vérifier ensuite `https://<DOMAIN>/health` et la page Connecteurs, où le worker doit être « actif ».

### Retour arrière
Relancer l'image précédente : `APP_VERSION=<commit précédent> docker compose up -d`. Les migrations sont additives (ajouts de colonnes et de tables) : l'ancienne version tourne sur le schéma plus récent. En cas de doute, restaurer la sauvegarde de la nuit (section suivante).

### Sauvegardes et restauration
- Sauvegarde : `infra/backup.sh`, chaque nuit par cron. Fichier `pg_dump` compressé puis chiffré (AES-256, PBKDF2), conservé 14 jours dans `infra/backups/`. Copier ce dossier hors du serveur (NAS, stockage objet).
- **Test de restauration, une fois par mois** : `infra/restore.sh infra/backups/<fichier>`. La restauration se fait dans une base séparée `pharmagreen_restore` et affiche le nombre d'officines ; la production n'est pas touchée.
- Restauration réelle :
  1. `docker compose stop api worker` ;
  2. `TARGET_DB=pharmagreen infra/restore.sh <fichier>` ;
  3. `docker compose start api worker`.

### Surveillance
- `https://<DOMAIN>/health` (API + base). La page **Connecteurs** indique si le worker est actif et affiche la dernière synchro de chaque source.
- Une synchro interrompue par un redémarrage est clôturée automatiquement au bout de 45 minutes, avec un message.
- Journaux : `docker compose logs -f api worker`.

## Premier envoi réel vers lemlist (une seule fois, contrôlé)
1. Dans lemlist, créer une campagne **de test**, avec ta propre adresse comme seul destinataire possible, ou mettre la campagne en pause.
2. Dans l'outil, préparer un envoi d'**un seul** contact depuis la liste « Première vague », puis le relire et le valider.
3. Mettre `LEMLIST_DRY_RUN=false` dans `.env.production`, redémarrer `api` et `worker`, puis lancer l'envoi.
4. Vérifier dans lemlist le lead et ses variables (`icebreaker`, `accroche`, `phraseReseau`…), puis remettre `LEMLIST_DRY_RUN=true` tant que le volume n'est pas décidé.

> Document vivant. Les sections déploiement, sauvegardes et restauration seront complétées avec la mise en production.

## Calendly : webhook temps réel (production)

Sans webhook, les RDV sont relus **toutes les 5 minutes**. Le webhook ramène ce délai à quelques secondes. Il exige une URL publique HTTPS, donc la production.

1. Choisir une clé de signature longue et aléatoire, par exemple avec `openssl rand -hex 32`. La coller dans **Connecteurs → Calendly → Clé de signature du webhook**.
2. Récupérer l'URI de l'organisation : `GET https://api.calendly.com/users/me`, champ `current_organization`.
3. Créer l'abonnement **une seule fois**, avec un jeton qui a le scope `webhooks:write`. Pour la portée `organization`, ce jeton doit appartenir à un admin de l'organisation Calendly :

```bash
curl -X POST https://api.calendly.com/webhook_subscriptions \
  -H "Authorization: Bearer $CALENDLY_TOKEN" -H "Content-Type: application/json" \
  -d '{"url":"https://<domaine>/api/webhooks/calendly","events":["invitee.created","invitee.canceled","invitee_no_show.created"],"organization":"<URI organisation>","scope":"organization","signing_key":"<clé de l’étape 1>"}'
```

4. Vérifier : prendre un RDV de test. Il doit apparaître dans **Rendez-vous** en moins d'une minute.

Fonctionnement : l'API vérifie la signature (HMAC-SHA256 sur le corps brut, tolérance de 3 minutes), puis se contente de lancer la synchronisation Calendly en lecture. Une signature invalide renvoie 401 ; si aucune clé n'est configurée, la réponse est 503.

## Séquence de relance du simulateur (Brevo)

- La durée bloquée se règle dans **Connecteurs → Brevo → Durée de la séquence de relance** (8 j par défaut). Si l'automation Brevo change (nombre d'emails, délais), il faut l'ajuster.
- Recommandé : ajouter dans Brevo une condition de sortie « RDV pris » à l'automation, pour ne plus relancer quelqu'un qui a déjà réservé.

## Synchros planifiées par GitHub Actions (ADR 0021)
- Mise en place (une fois) : GitHub → dépôt → Settings → Secrets and variables → Actions → « New repository secret » :
  `DATABASE_URL` (l'adresse du pooler Supabase, comme `SUPABASE_DATABASE_URL` dans le `.env`) et `MASTER_KEY`.
- Lancer à la main : onglet **Actions** → « Synchros planifiées » → **Run workflow** (champ vide = tout ; sinon par ex. `hubspot webflow`).
- Horaires : 7 h (tout + instantané des scores) ; 10, 12, 14, 16 et 18 h en semaine et 17 h le week-end (HubSpot, Webflow, lemlist). Heure d'hiver ; +1 h en été.
- Un passage en échec (croix rouge, email de GitHub) : ouvrir le passage, étape « Synchros », lire la ligne `ÉCHEC`.
  Les autres connecteurs ont quand même tourné.
- En local, la même chose : `pnpm cli sync:run` (ou `pnpm cli sync:run hubspot`).
- Ne pas laisser tourner en même temps le worker résident (`scripts/worker-supabase.sh`) : les deux se partageraient
  les 15 connexions du pooler Supabase.

## Supabase + Vercel (ADR 0017)

1. **Migrations sur Supabase** (depuis le Mac), avec l'URI du pooler en mode *session* (Supabase → Connect) :
   `cd packages/db && DATABASE_URL="$SUPABASE_DATABASE_URL" npx tsx scripts/migrate.ts`
2. **Copie initiale** (une seule fois, la cible doit être vide) :
   `cd packages/db && SOURCE_DATABASE_URL="$DATABASE_URL" TARGET_DATABASE_URL="$SUPABASE_DATABASE_URL" npx tsx scripts/copy-data.ts`
3. **Vercel** : importer le dépôt GitHub, avec comme *Root Directory* la racine du dépôt. `vercel.json` donne les commandes d'installation et de build. Variables à saisir dans Vercel → Settings → Environment Variables :
   - `DATABASE_URL` : URI du pooler Supabase en mode *transaction* (port 6543) ;
   - `MASTER_KEY` et `MASTER_KEY_ID` : **identiques** au `.env` du Mac ;
   - `NODE_ENV=production`, `WEB_ORIGIN=https://<projet>.vercel.app`, `PG_POOL_MAX=3` ;
   - `LEMLIST_DRY_RUN=true`, `HUBSPOT_WRITE_DRY_RUN=true`, `AUTO_PUSH_ENABLED=false`.
4. **Avant chaque mise en production qui ajoute une migration** : relancer l'étape 1, **puis** pousser sur GitHub (Vercel redéploie tout seul).
5. **Build en local** pour vérifier : `node scripts/vercel-build.mjs` produit `.vercel/output` (ignoré par git).

### Worker en ligne (ADR 0018)
- `bash scripts/worker-supabase.sh` lance le worker sur la base Supabase, avec les mêmes connecteurs (HubSpot toutes les 4 h, lemlist, Calendly toutes les 5 min si activé…). Il tourne tant que la machine est allumée. Sur le serveur Medigreen, le service `worker` de `infra/docker-compose.yml` le remplacera.
- **Un seul worker par base.** Ne lancez pas `pnpm dev:worker` (base locale) et ce script en même temps sur la même base.
