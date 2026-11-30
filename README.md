# Pharmagreen Signals

Plateforme interne de signaux et de lead scoring des pharmacies d'officine. Constitution du projet : [`CLAUDE.md`](CLAUDE.md). Docs : [`docs/`](docs/).

> **État : socle + moteur de scoring + tout ce qui ne dépend d'aucune connexion externe.** Toutes les données sont **fictives** (600 officines de démo). Aucun connecteur externe n'est branché : rien n'est lu ni écrit dans HubSpot, Airtable, lemlist ou Brevo. Les envois lemlist sont **simulés** (dry-run).

Fonctionnel : tableau de bord, officines (filtres, vues enregistrées, colonnes, export CSV), fiche officine (explication du score), signaux, carte, **listes dynamiques** (constructeur de conditions, 9 playbooks, aperçu en direct), **envois** (préparation, revue contact par contact, validation humaine, push simulé avec contrôle de dernière minute et plafond), **blacklists** et **règles automatiques**, **revue d'identité**, éditeur de scoring versionné avec aperçu d'impact, connecteurs (secrets chiffrés), administration (utilisateurs, audit, garde-fous). Raccourcis : `⌘K`, `/`, `?`, `g` puis une lettre.

## Démarrage local (moins de 10 minutes, sans Docker ni droits admin)

Prérequis : Node 22 LTS et pnpm (`corepack enable`).

```bash
pnpm install
pnpm setup          # crée .env avec des secrets locaux aléatoires (jamais commité)
pnpm db:start       # PostgreSQL local embarqué dans .data/pg — laisser tourner dans un terminal
```

Dans un second terminal :

```bash
pnpm db:migrate
pnpm db:seed        # données fictives + compte admin
pnpm dev:api        # http://127.0.0.1:3001
```

Dans un troisième terminal :

```bash
pnpm dev:web        # http://localhost:5173
pnpm dev:worker     # synchronisations planifiées des connecteurs (lecture seule)
```

Connexion : `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`, à lire dans votre fichier `.env`.

## Mise en production (serveur Medigreen)

Docker Compose, avec Postgres 16, l'API, le worker, Caddy (HTTPS automatique) et n8n en option. Le dossier `infra/` contient tout, et la procédure complète est dans [`docs/RUNBOOK.md`](docs/RUNBOOK.md) : installation, reprise des données, mise à jour, retour arrière, sauvegardes chiffrées et test de restauration, premier envoi lemlist contrôlé.

## Commandes

| Commande | Rôle |
|---|---|
| `pnpm ci` | lint + typecheck + tests + build |
| `pnpm test` | tests unitaires (moteur de scoring) et d'intégration (API sur la base locale) |
| `pnpm test:e2e` | parcours clés dans un vrai navigateur (Playwright) : connexion, tableau de bord, ⌘K, liste → envoi → validation → push simulé, scénario, scoring, blacklist… Serveurs db + api + web lancés. Première fois : `pnpm --filter @pg/web exec playwright install chromium` |
| `pnpm audit:ui` | audit de tous les écrans (bureau + mobile) : erreurs, requêtes en échec, temps de chargement, débordements, captures dans `apps/web/e2e-audit/` |
| `pnpm db:clean-tests` | retire de la base locale les listes, scénarios et lots créés par les tests |
| `pnpm cli score:recompute` | recalcule tous les scores avec la configuration active |
| `pnpm cli score:snapshot` | écrit l'instantané quotidien dans `score_history` |
| `pnpm db:demo hide` / `restore` / `status` | masque (réversible) ou restaure les 600 officines de démo ; les tests e2e en ont besoin |
| `pnpm cli emails:check` | vérifie gratuitement les emails (syntaxe, domaine de messagerie, bounces) |
| `pnpm cli identity:auto` | rattache automatiquement la revue d'identité (emails connus, domaines propres à une officine) |
| `pnpm cli network:refresh` | recalcule les partenaires à proximité, leurs signaux, puis les scores (tourne aussi à chaque cycle) |
| `pnpm cli clients:sync` | relit Airtable en lecture seule : cross-sell Exp-Easy puis santé des groupements (≈ 2 min) |
| `pnpm --filter @pg/db db:generate` | génère une migration après modification de `packages/db/src/schema.ts` |

## Structure

```
apps/api       Fastify : auth (sessions, argon2id), RBAC, CSRF, routes
apps/web       React 18 + Vite + Tailwind + TanStack (Query, Table, Router, Virtual)
apps/worker    CLI d'administration (le planificateur pg-boss arrive en phase 2)
packages/shared  moteur de scoring PUR (computeScore), schémas Zod, rôles
packages/db    schéma Drizzle, migrations, Postgres local, seed, service de scoring
docs/          ARCHITECTURE, SOURCES, SCORING, ROADMAP, ADR, questions
```

## Garde-fous en place

- RBAC vérifié côté serveur : une route `/api` sans déclaration de rôles **ne peut pas démarrer**.
- Cookie de session `httpOnly` + `SameSite=Lax` (+ `Secure` en production). CSRF par jeton double et contrôle de l'origine.
- Mots de passe hachés en argon2id. Verrouillage progressif après 5 échecs. Limitation de débit sur la connexion.
- Secrets des connecteurs chiffrés en AES-256-GCM, jamais renvoyés au front (seulement les 4 derniers caractères).
- Requêtes SQL paramétrées uniquement, tris sur liste blanche.
- Journal d'audit immuable (connexion, utilisateurs, secrets, scoring, blacklists).
- `LEMLIST_DRY_RUN=true` et `HUBSPOT_WRITE_DRY_RUN=true` par défaut.
