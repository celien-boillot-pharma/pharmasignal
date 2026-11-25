# ADR 0001 — Stack technique

- **Statut** : proposé (Phase 0)
- **Date** : 2026-11-25

## Contexte
L'outil est interne, auto-hébergé sur un serveur Medigreen, et maintenu par une équipe growth qui change (Célien, puis ses successeurs). Il manipule environ 20 000 comptes et quelques millions de signaux. Les exigences :
- règles métier testables (scoring, DSL, blacklists) ;
- sécurité niveau ASVS L2 ;
- UI dense et rapide ;
- coût d'exploitation minimal : une seule personne, pas de SRE.

## Décision
- **TypeScript strict de bout en bout** dans un monorepo **pnpm workspaces**. Les schémas **Zod** sont partagés entre front et back : une seule définition sert à la validation, aux types et à la doc d'API.
- **Front** : React 18 + Vite, Tailwind + shadcn/ui (Radix), TanStack Query / Table / Router, React Hook Form, Recharts, MapLibre GL.
  - **TanStack Router plutôt que React Router** : routes et search params typés. C'est important pour les filtres sauvegardables encodés dans l'URL.
- **Back** : Fastify + `fastify-type-provider-zod`, Drizzle ORM + drizzle-kit, PostgreSQL 16 (`pg_trgm`, `unaccent`, `citext`).
- **Jobs** : pg-boss (voir ADR 0003).
- **Auth** : Better Auth (email + mot de passe, plugin admin et rôles), hash argon2id. Point à vérifier en Phase 1 : le hash par défaut de Better Auth est scrypt. Il faut le configurer en argon2id via `password.hash/verify` personnalisés (`@node-rs/argon2`).
- **LLM** : interface `LlmProvider` dans `packages/llm`, implémentation Anthropic par défaut. Haiku pour la classification et l'extraction, Sonnet pour la personnalisation.
- **Qualité** : ESLint (typescript-eslint strict), Prettier, Vitest, Playwright, Husky + lint-staged, CI GitHub Actions.
- **Déploiement** : Docker Compose + Caddy.
- **Runtime** : Node 22 LTS (Node 20 arrive en fin de vie en avril 2026, ce qui est passé à la date de ce document).

## Alternatives écartées
| Option | Raison du rejet |
|---|---|
| Next.js (full-stack) | Pas besoin de SSR ni de SEO ; un SPA servi en statique, plus une API séparée, est plus simple à sécuriser et à faire évoluer (le worker partage le code de l'API). |
| NestJS | Plus lourd et plus de « magie » (décorateurs, DI) pour des successeurs non spécialistes. Fastify + modules simples suffit. |
| Prisma | Bon, mais migrations moins lisibles, requêtes SQL avancées (pg_trgm, CTE de scoring) moins naturelles. Drizzle reste proche du SQL. |
| Supabase / Firebase | Contrainte d'auto-hébergement ; Supabase auto-hébergé ajoute de nombreux services à maintenir. |
| Python (FastAPI) pour la data | Deux langages à maintenir ; le volume ne justifie pas pandas. Un backtest plus poussé pourra être fait en notebook à part plus tard. |

## Conséquences
- (+) Un seul langage, types partagés, et un moteur de scoring exécutable à l'identique côté serveur et dans le navigateur (aperçus instantanés).
- (+) Peu de services : Postgres est la seule brique d'état.
- (−) L'écosystème TypeScript évolue vite : il faut épingler les versions et activer Dependabot.
- (−) Better Auth est plus récent que des solutions comme Lucia ou Auth.js. Mitigation : la couche auth est isolée derrière un plugin Fastify, donc remplaçable.
