# ADR 0017 — Données sur Supabase, site + API sur Vercel (avant le serveur Medigreen)

- Statut : accepté (2026-12-01). Décision de Célien : héberger **les données sur Supabase** et **le site sur Vercel** pour l'instant. Le serveur Medigreen viendra plus tard, en remplacement de Vercel. Le code est partagé sur GitHub (`celien-boillot-pharma/pharmasignal`, dépôt privé).

## Décision

- **Base** : projet Supabase `rsaxsixoxlzguegxchuv` (Postgres 17, région eu-west-1, Irlande, UE). Le schéma est créé par **nos** migrations Drizzle (`pnpm db:migrate`), pas par l'interface de Supabase. `pg_trgm`, `unaccent` et `citext` sont disponibles.
- **Verrouillage Supabase** (migration 0012) : Supabase expose le schéma `public` via ses API REST et GraphQL aux rôles `anon` et `authenticated`, et la clé « anon » est publique par conception. L'outil n'utilise pas ces API : l'application se connecte en propriétaire de la base. La migration retire donc tous les droits à ces deux rôles, y compris sur les futures tables, et active RLS sans aucune politique (donc tout refuser) sur chaque table. Sur un Postgres ordinaire, elle ne fait rien.
- **Site + API sur Vercel**, un seul projet et un seul domaine : les cookies de session restent `SameSite=Lax`, sans configuration CORS entre domaines.
  - `scripts/vercel-build.mjs` produit `.vercel/output` (Build Output API v3) : le build Vite en statique, et l'API Fastify empaquetée par esbuild en **une** fonction Node 22 (`api.func`).
  - `@node-rs/argon2` (natif) est copié avec le binaire de la plateforme de build, Linux x64 sur Vercel.
  - Routage : `/api/*` et `/health` vont vers la fonction, le reste vers les fichiers statiques puis `index.html`.
  - `maxDuration` 300 s, le maximum sur l'offre Hobby selon la doc Vercel (vérifiée le 01/12/2026). La relecture Airtable (environ 100 s) passe.
  - L'entrée `apps/api/src/vercel.ts` construit l'application **une fois par instance** (Fluid compute) et ne lance **pas** les migrations.
- **Worker** : ne tourne pas sur Vercel. Les tâches planifiées (cron) n'y passent qu'une fois par jour sur l'offre Hobby, et les synchros sont longues. Il tourne sur une machine (le Mac en attendant le serveur Medigreen) branchée sur la même base Supabase.
- **Connexions** :
  - Vercel utilise le **pooler** Supabase, car les fonctions Vercel n'ont pas d'IPv6 et l'hôte direct `db.*` n'est joignable qu'en IPv6. Avec `PG_POOL_MAX=3`.
  - Le worker et les migrations utilisent le pooler en mode **session** (verrous consultatifs, pg-boss).
- **Copie initiale** : `packages/db/scripts/copy-data.ts`, table par table, parents d'abord.
  - Il refuse une cible non vide.
  - Il ne copie **jamais** les sessions ouvertes.
  - Il désactive les comptes de test `@example.test`.
  - Les secrets chiffrés sont copiés tels quels : **Vercel doit utiliser la même `MASTER_KEY`**, sinon ils sont illisibles.

## Conséquences

- **Offre gratuite Supabase** : pas de sauvegarde automatique, et pause après 7 jours sans activité. À passer en Pro avant un usage quotidien.
- **Données personnelles** hébergées chez Supabase (UE) : à valider avec la DSI et le référent RGPD.
- **IP de sortie de Vercel** variable : il n'y a pas d'IP fixe sans l'option Static IPs (Pro, 100 $/mois). Les outils qui filtrent par IP, comme Brevo, doivent autoriser l'IP du worker. Les appels Brevo depuis l'API Vercel (test de connexion) peuvent être refusés.
- **Limitation de débit** (`@fastify/rate-limit`) : elle est en mémoire, donc propre à chaque instance de fonction. Elle est moins stricte qu'en serveur unique.
- **Retour sur le serveur Medigreen** : il suffit de garder `infra/docker-compose.yml` (inchangé) et de pointer `DATABASE_URL` vers Supabase ou vers un Postgres local, après un `pg_dump`.
