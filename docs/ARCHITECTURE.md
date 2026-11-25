# Architecture — Pharmagreen Signal & Lead Scoring Platform

> Statut : **proposition Phase 0** (à valider). Référence : `CLAUDE.md` §4, §5, §7-§9, §11-§14.
> Les décisions structurantes sont justifiées dans `docs/adr/`.

---

## 1. Vue d'ensemble

```mermaid
flowchart LR
  subgraph Sources
    PUB[Open data<br/>FINESS · SIRENE · RNE · RPPS · BODACC]
    CRM[CRM & outils<br/>HubSpot · Airtable · Brevo · Calendly]
    OUT[Outbound<br/>lemlist · Watch Lists]
    WEB[Web<br/>France Travail · Google Places · veille]
  end

  subgraph Medigreen["Serveur Medigreen (Docker Compose)"]
    CADDY[Caddy<br/>HTTPS]
    WEBAPP[web<br/>React SPA statique]
    API[api<br/>Fastify]
    WORKER[worker<br/>pg-boss]
    PG[(PostgreSQL 16)]
    N8N[n8n]
  end

  USER((Growth / Admin)) -->|HTTPS| CADDY
  CADDY --> WEBAPP
  CADDY -->|/api| API
  CADDY -->|/webhooks| API
  API <--> PG
  WORKER <--> PG
  WORKER -->|pull 4 h / quotidien| PUB & CRM & OUT & WEB
  CRM -.webhooks.-> CADDY
  OUT -.webhooks.-> CADDY
  N8N -->|HMAC + token service| API
  API -->|événements sortants signés| N8N
  N8N --> SLACK[Slack / email]
  WORKER -->|push validé| LEMLIST[lemlist campagnes]
  WORKER -->|LLM| ANTH[API Anthropic]
```

Principes :
- **Un seul point d'écriture métier** : la base Postgres, écrite par `api` (actions utilisateur, webhooks) et `worker` (ingestion, calculs, push). n8n ne touche jamais la base.
- **La file de jobs vit dans Postgres** (pg-boss) : une seule brique d'état à sauvegarder et à restaurer.
- **Le moteur de scoring et l'évaluateur de DSL sont des fonctions pures** dans `packages/shared`, utilisées à l'identique par le worker (calcul), l'API (aperçus d'impact) et le front (simulateur de configuration).

---

## 2. Monorepo (pnpm workspaces)

```
pharmagreen-signals/
├── CLAUDE.md
├── package.json / pnpm-workspace.yaml / tsconfig.base.json
├── apps/
│   ├── web/                  React 18 + Vite + TS strict
│   │   └── src/
│   │       ├── routes/       TanStack Router (file-based)
│   │       ├── features/     dashboard, organizations, signals, lists, pushes,
│   │       │                 suppressions, scoring, map, identity-review,
│   │       │                 connectors, admin
│   │       ├── components/   ui/ (shadcn), data-table/, condition-builder/,
│   │       │                 score-gauge/, timeline/, command-palette/
│   │       └── lib/          api client (typé via packages/shared), query keys
│   ├── api/                  Fastify + fastify-type-provider-zod
│   │   └── src/
│   │       ├── plugins/      auth, rbac, csrf, helmet, rate-limit, db, audit
│   │       ├── routes/       un dossier par ressource (+ webhooks/)
│   │       ├── services/     logique applicative (pas d'I/O externe)
│   │       └── migrate.ts    migrations au démarrage (advisory lock)
│   └── worker/               pg-boss
│       └── src/
│           ├── jobs/         ingest.*, resolve-identity, compute-scores,
│           │                 run-suppression-rules, refresh-lists,
│           │                 personalize, push-batch, snapshot-scores,
│           │                 purge-retention, enrichment.*
│           ├── schedules.ts  crons (source de vérité = table connectors)
│           └── cli.ts        `pnpm cli connectors:run hubspot`, etc.
├── packages/
│   ├── shared/               AUCUNE dépendance I/O
│   │   ├── schemas/          Zod (API, DSL, configs) — partagés front/back
│   │   ├── scoring/          computeScore(), decay, windows, temperature
│   │   ├── dsl/              AST de conditions + validation + compilation SQL
│   │   │                     (liste blanche de champs/opérateurs)
│   │   ├── identity/         normalisation (nom, adresse, téléphone E.164),
│   │   │                     règles de matching et scores de confiance
│   │   └── personalization/  validateurs de sortie LLM (longueur, placeholders,
│   │                         chiffres absents de l'evidence…)
│   ├── db/                   schéma Drizzle + migrations + seeds fictifs
│   ├── connectors/           adaptateurs (fetchIncremental, healthCheck) + mocks
│   │   ├── finess/ sirene/ recherche-entreprises/ rne-inpi/ rpps/ bodacc/
│   │   ├── hubspot/ airtable/ lemlist/ brevo/ calendly/
│   │   ├── france-travail/ google-places/ enrichment/ (waterfall)
│   │   └── _http/            client commun : timeouts, retry+jitter,
│   │                         rate limiter, circuit breaker, budget meter
│   ├── mappers/              raw_event → entités/signaux (purs, fixtures)
│   └── llm/                  interface Provider + impl Anthropic + cache
├── infra/
│   ├── docker-compose.yml    caddy, web, api, worker, postgres, n8n
│   ├── Caddyfile
│   ├── backup/               pg_dump chiffré (age) + script de restauration
│   └── deploy.sh / rollback.sh
└── docs/                     ARCHITECTURE, SOURCES, SCORING, RUNBOOK, ROADMAP, adr/
```

Pourquoi `mappers` séparé de `connectors` : les adaptateurs font de l'I/O (et sont mockés en dev) ; les mappers sont purs et testés avec des fixtures réelles anonymisées. On peut rejouer `raw_events` avec un mapper corrigé **sans rappeler la source**.

---

## 3. Services Docker

| Service | Image | Exposé | Rôle | Notes sécurité |
|---|---|---|---|---|
| `caddy` | `caddy:2.x` épinglée | 80/443 | TLS auto, sert `web` statique, proxy `/api` et `/webhooks` | En-têtes de sécurité doublés côté Fastify |
| `web` | build multi-stage → fichiers statiques copiés dans Caddy | non | SPA | CSP stricte, aucun secret |
| `api` | `node:20-alpine` (ou 22 LTS), user non-root | réseau interne | REST + webhooks + migrations | Helmet, CSRF, rate limit, RBAC |
| `worker` | même image que `api`, autre entrypoint | non | jobs pg-boss, crons | Seul service avec les clés tierces déchiffrées en mémoire |
| `postgres` | `postgres:16` épinglée | **non** | données + file de jobs | Volume dédié, `pg_dump` quotidien chiffré |
| `n8n` | `n8nio/n8n` épinglée | sous-domaine optionnel, derrière auth | notifications, expérimentations | Pas d'accès DB ; token de service à droits limités |

Réseaux : `public` (caddy) et `internal` (tout le reste). Seul Caddy est sur les deux.

Environnements : `development` (connecteurs mockés, `DRY_RUN=true`, seeds fictifs), `production`. Un éventuel `staging` peut être le même compose avec une autre base.

---

## 4. Flux de données

```mermaid
flowchart TB
  S[Connecteur] -->|fetchIncremental cursor| RE[(raw_events<br/>idempotency_hash unique)]
  WH[Webhook entrant<br/>signature vérifiée] --> RE
  RE --> MAP[Mapper pur]
  MAP --> IR{Résolution d'identité}
  IR -->|confiance ≥ seuil| ORG[(organizations / contacts<br/>+ field_provenance)]
  IR -->|confiance < seuil| REV[(identity_review_queue)]
  REV -->|humain : accepter / fusionner / rejeter| ORG
  MAP --> SIG[(signals<br/>dedup_key unique)]
  ORG --> SUP[Moteur de blacklist<br/>règles DSL]
  SIG --> SC[computeScore pur]
  ORG --> SC
  SUP --> SE[(suppression_entries)]
  SC --> SCO[(scores + explanation)]
  SCO --> HIST[(score_history quotidien)]
  SCO & SE & SIG --> LE[Moteur de listes DSL]
  LE --> LM[(list_memberships)]
  LM --> PERS[Personnalisation<br/>templates + LLM]
  PERS --> PB[(push_batches / push_items<br/>pending_review)]
  PB -->|validation humaine| PUSH[Push lemlist<br/>contrôle dernière minute]
  PUSH --> SE
```

### Cycle d'ingestion (toutes les 4 h)
Orchestré par un job parent `cycle.run` qui enchaîne (chaque étape est un job pg-boss distinct, reprenable) :

1. `ingest.<source>` pour chaque connecteur actif dont le cron est dû (en parallèle, limité par source).
2. `map-and-resolve` sur les `raw_events` non traités.
3. `run-suppression-rules` (toutes les règles actives).
4. `compute-scores` (uniquement les organisations « sales » : nouveau signal, signal qui sort d'une fenêtre, config changée, ou recalcul complet quotidien pour la décroissance).
5. `refresh-lists` (listes `every_run`).
6. Notifications (événements sortants vers n8n : nouveaux chauds, batch prêt à revoir…).

Les webhooks temps réel déclenchent la même chaîne **pour la seule organisation concernée** (`map → resolve → suppressions → score`), avec un debounce de quelques secondes.

### Idempotence
- `raw_events.idempotency_hash = sha256(source + external_id + version/updated_at)` → un même événement reçu par webhook **et** par pull n'est stocké qu'une fois.
- `signals.dedup_key = signal_type_key + org_id + clé naturelle` (ex. `bodacc:<id annonce>`, `hubspot_meeting:<id>`).
- `push_items` : clé unique `(lemlist_campaign_id, contact_id)` ; le statut `pushed` empêche toute ré-émission.

---

## 5. Modèle de données (ERD)

Colonnes `id uuid`, `created_at`, `updated_at` implicites partout ; `deleted_at` sur les entités métier. Diagramme volontairement réduit aux colonnes clés.

```mermaid
erDiagram
  organizations ||--o{ contacts : emploie
  organizations ||--o{ signals : reçoit
  contacts ||--o{ signals : "attribué à"
  raw_events ||--o{ signals : "prouve"
  signal_types ||--o{ signals : type
  organizations ||--|| scores : "score courant"
  organizations ||--o{ score_history : instantanés
  scoring_configs ||--o{ scores : "version utilisée"
  suppression_lists ||--o{ suppression_entries : contient
  suppression_rules ||--o{ suppression_entries : "a créé"
  suppression_lists ||--o{ suppression_rules : cible
  organizations ||--o{ suppression_entries : "bloquée par"
  contacts ||--o{ suppression_entries : "bloqué par"
  lists ||--o{ list_memberships : membres
  organizations ||--o{ list_memberships : ""
  contacts ||--o{ list_memberships : ""
  personalization_templates ||--o{ lists : "utilisé par"
  lists ||--o{ push_batches : génère
  push_batches ||--o{ push_items : contient
  contacts ||--o{ push_items : ""
  users ||--o{ push_batches : "crée / valide"
  connectors ||--o{ sync_runs : journal
  organizations ||--o{ field_provenance : ""
  contacts ||--o{ field_provenance : ""
  organizations ||--o{ identity_matches : candidats

  organizations {
    uuid id PK
    text type "pharmacy | association"
    text name
    text finess_et UK
    text finess_ej
    text siret UK
    text siren
    text postal_code
    text insee_code
    text department
    float lat
    float lng
    text groupement
    text status "active | closed | unknown"
    char5 fiscal_year_end "MM-DD"
    numeric last_revenue
    text customer_status
    text hubspot_company_id
    uuid merged_into_id
  }
  contacts {
    uuid id PK
    uuid organization_id FK
    text role
    text rpps
    citext email
    text email_status
    text linkedin_url
    bool is_decision_maker
    bool opt_out
    text hubspot_contact_id
    text lemlist_lead_id
    uuid merged_into_id
  }
  raw_events {
    uuid id PK
    text source
    text external_id
    jsonb payload
    text idempotency_hash UK
    timestamptz processed_at
    text error
  }
  signal_types {
    text key PK
    text category "fit | intent | negative"
    int points
    int half_life_days
    jsonb window
    int max_occurrences
    bool is_hard_trigger
    int hard_trigger_ttl_days
    bool enabled
  }
  signals {
    uuid id PK
    uuid organization_id FK
    uuid contact_id FK
    text signal_type_key FK
    timestamptz occurred_at
    timestamptz detected_at
    text source
    jsonb evidence
    float confidence
    text review_status
    text dedup_key UK
  }
  scoring_configs {
    int version PK
    jsonb config
    bool active
    uuid created_by
  }
  scores {
    uuid organization_id PK
    int fit
    int intent
    float intent_raw
    int total
    text temperature
    jsonb hard_triggers
    jsonb explanation
    int config_version FK
    timestamptz computed_at
  }
  score_history {
    uuid organization_id
    date day
    int fit
    int intent
    text temperature
    int config_version
  }
  suppression_lists {
    text key PK
    text scope "org | contact | email | domain"
    int default_ttl_days
    bool is_permanent
  }
  suppression_rules {
    uuid id PK
    text source
    jsonb condition "DSL"
    text target_list_key FK
    text action "add | remove"
    int ttl_days
    bool enabled
  }
  suppression_entries {
    uuid id PK
    text list_key FK
    uuid organization_id
    uuid contact_id
    citext email
    text domain
    text reason
    uuid rule_id
    timestamptz expires_at
    timestamptz removed_at
  }
  lists {
    uuid id PK
    text name
    jsonb definition "DSL"
    text refresh
    uuid personalization_template_id
    text lemlist_campaign_id
  }
  list_memberships {
    uuid list_id
    uuid organization_id
    uuid contact_id
    timestamptz entered_at
    timestamptz exited_at
    uuid trigger_signal_id
  }
  push_batches {
    uuid id PK
    uuid list_id
    text lemlist_campaign_id
    text status
    uuid approved_by
    timestamptz approved_at
    bool dry_run
  }
  push_items {
    uuid id PK
    uuid batch_id FK
    uuid contact_id
    jsonb variables
    bool excluded
    text exclusion_reason
    text status
    jsonb lemlist_response
  }
  identity_matches {
    uuid id PK
    uuid raw_event_id
    uuid candidate_org_id
    text method
    float confidence
    text decision
  }
```

Tables non représentées (transverses) : `field_provenance`, `connectors`, `sync_runs`, `credentials`, `llm_calls`, `budget_counters`, `audit_log`, `users`, `sessions`, `personalization_templates`, `identity_matches`, `context_signals` (signaux globaux type réglementation).

Ajouts proposés par rapport au §5 du prompt maître :
- `signals.confidence` + `signals.review_status` (`auto | pending | accepted | rejected`) : nécessaire pour la file de revue des signaux à faible confiance (veille web, LLM).
- `identity_matches` : trace des rapprochements et de la file de revue d'identité.
- `budget_counters (provider, period, used, cap)` : compteur de budget atomique (UPDATE … RETURNING), consulté avant tout appel payant.
- `suppression_rules.action` (`add | remove`) : une règle peut aussi **retirer** d'une liste (ex. « devenu client → retirer de `pas_interesse` »).
- Index : `pg_trgm` GIN sur `organizations(normalized_name)` et `(normalized_address)`, index partiels `WHERE deleted_at IS NULL`, `signals(organization_id, occurred_at DESC)`.

---

## 6. Cycle de vie d'un signal

```mermaid
stateDiagram-v2
  [*] --> Brut : raw_event reçu (pull / webhook)
  Brut --> Rejeté : payload invalide (Zod) → raw_events.error
  Brut --> Mappé : mapper pur
  Mappé --> EnRevue : confiance < seuil (LLM, veille, matching flou)
  EnRevue --> Actif : accepté par un humain
  EnRevue --> Rejeté : rejeté
  Mappé --> Actif : confiance ≥ seuil
  Actif --> Décroissant : contribution = points × 0,5^(âge/demi-vie)
  Décroissant --> Négligeable : contribution < 0,5 pt (ignoré, conservé)
  Actif --> HorsFenêtre : signal de fenêtre sorti de J-90→J-15
  HorsFenêtre --> Actif : fenêtre suivante (exercice N+1)
  Négligeable --> [*]
```

Un signal n'est **jamais supprimé** (sauf purge RGPD) : il reste dans la timeline et sert au backtest.

## 7. Cycle de vie d'un score

```mermaid
sequenceDiagram
  participant T as Déclencheur<br/>(cycle 4 h, webhook, nouvelle config)
  participant W as worker
  participant E as computeScore (pur)
  participant DB as Postgres
  T->>W: compute-scores(orgIds | all)
  W->>DB: charger org + signaux + config active
  W->>E: computeScore(org, signals, config, now)
  E-->>W: {fit, intent, intentRaw, temperature, hardTriggers, explanation}
  W->>DB: UPSERT scores (si changement) + config_version
  W->>DB: événement "temperature_changed" si passage → hot
  Note over W,DB: 1×/jour : snapshot complet → score_history
```

**Activation d'une nouvelle configuration** : l'UI appelle l'API `POST /scoring/configs/:v/preview` → l'API exécute le même `computeScore` sur toutes les officines en mémoire (20 000 × quelques dizaines de signaux = quelques secondes) et renvoie le diff (« 312 officines changeraient de température », échantillon). L'activation est auditée et déclenche un recalcul complet.

## 8. Cycle de vie d'un push lemlist

```mermaid
stateDiagram-v2
  [*] --> draft : "Préparer un envoi" (liste → contacts cibles)
  draft --> pending_review : personnalisation générée + validations auto
  pending_review --> pending_review : édition des variables / exclusions (auditées)
  pending_review --> cancelled
  pending_review --> approved : Valider (Admin ou Growth) → audit_log
  approved --> pushing : job push-batch
  pushing --> pushed : tous les items OK
  pushing --> partially_failed : ≥1 item en erreur
  partially_failed --> pushing : relancer les items en erreur (idempotent)
  pushed --> [*]
  cancelled --> [*]
```

Dans `pushing`, pour chaque item, dans l'ordre :
1. **Garde-fous code** : `batch.status === 'approved'` sinon exception ; `LEMLIST_DRY_RUN === 'true'` → simuler et journaliser, ne rien envoyer.
2. **Plafond journalier** par campagne (délivrabilité) → le reste est reporté au lendemain (`status = deferred`).
3. **Contrôle de dernière minute** (§8.3) : re-évaluer toutes les `suppression_entries` actives ; interroger lemlist (lead déjà présent dans une campagne ?) ; interroger HubSpot (devenu client ? RDV ?). Bloqué → `excluded` + raison.
4. Appel lemlist d'ajout de lead avec variables (détails dans `SOURCES.md`, section lemlist).
5. Succès → `push_items.status = pushed`, ajout dans `en_sequence`, signal interne `pushed_to_campaign`.
6. Erreur → retry avec backoff si transitoire (429/5xx) ; sinon `failed` + message.

---

## 9. Sécurité (rappel des mécanismes concrets)

| Sujet | Mécanisme |
|---|---|
| Sessions | Better Auth, cookie `httpOnly; Secure; SameSite=Lax`, rotation, argon2id |
| CSRF | SameSite + vérification `Origin`/`Sec-Fetch-Site` sur toute requête mutante + token double-submit |
| RBAC | hook Fastify `preHandler` déclaratif par route (`config: { roles: ['admin','growth'] }`), test qui échoue si une route n'a pas de déclaration |
| Secrets tiers | table `credentials` chiffrée AES-256-GCM (clé `MASTER_KEY` en env, `key_id` pour la rotation) ; seul le worker déchiffre |
| Webhooks | route `/webhooks/:source/:secretToken` + vérification de signature quand la source la fournit ; corps brut conservé pour le HMAC ; rejeu possible depuis `raw_events` |
| DSL → SQL | AST validé par Zod → compilateur sur liste blanche de champs/opérateurs → Drizzle `sql` paramétré ; aucun nom de colonne venant de l'utilisateur |
| LLM | contenu externe dans `<untrusted_data>` ; sortie JSON validée Zod ; aucun outil donné au modèle ; validation anti-hallucination (chiffres/dates absents de l'evidence → « à revoir ») |
| Logs | pino avec `redact` (email, téléphone, tokens) |
| Données perso | purge automatique 3 ans après dernier contact ; export/suppression d'un contact ; `optout` permanent propagé |

---

## 10. Performance et volumétrie (ordre de grandeur)

- 20 000 organisations, ~35 000 contacts, ~1-3 M signaux sur 3 ans, `raw_events` le plus volumineux (purge des payloads > 12 mois après traitement, en gardant le hash).
- Table Officines : pagination et tri **côté serveur** + virtualisation côté client ; pas de chargement des 20 000 lignes d'un coup (sauf la carte, qui charge un GeoJSON léger `id, lat, lng, temperature`).
- `computeScore` sur 20 000 officines : < 10 s en mémoire ; le recalcul complet quotidien est trivial.
- Un VPS 4 vCPU / 8 Go RAM / 80 Go SSD suffit largement (n8n compris).
