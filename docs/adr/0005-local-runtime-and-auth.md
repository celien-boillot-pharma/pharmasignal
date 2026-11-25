# ADR 0005 — Exécution locale sans Docker, et authentification maison

- **Statut** : accepté (phase 1)
- **Date** : 2026-11-25

## Contexte
- Le serveur Medigreen n'est pas encore connu (décision D1 : on reste en local).
- Le poste de développement n'a ni Docker ni droits administrateur.
- L'ADR 0001 prévoyait Better Auth.

## Décision
1. **Postgres local via `embedded-postgres`** (binaires PostgreSQL officiels distribués sur npm, version 17), données dans `.data/pg`. En production, ce sera le service `postgres` de Docker Compose (PostgreSQL 16 ou 17). Le code est identique : seule `DATABASE_URL` change.
2. **Node 22 LTS** installé dans le dossier utilisateur (`~/.local/node`), sans droits admin. L'empreinte SHA-256 de l'archive a été vérifiée.
3. **Authentification maison**, petite et isolée (`apps/api/src/plugins/auth.ts`, environ 150 lignes) plutôt que Better Auth :
   - sessions opaques, dont seul le hash SHA-256 est stocké en base ;
   - expiration glissante de 12 h et absolue de 7 jours ;
   - argon2id via `@node-rs/argon2` ;
   - verrouillage exponentiel après 5 échecs ;
   - CSRF par jeton double et contrôle de l'origine ;
   - RBAC déclaratif, obligatoire sur chaque route.

   Raison : moins de dépendances et de schéma imposé, un contrôle total des garde-fous exigés par l'ASVS L2, et des tests directs. Le SSO reste possible plus tard en ajoutant un fournisseur OIDC qui crée la même session.
4. **Versions épinglées sur des versions majeures éprouvées** (TypeScript 5.9, Vite 7, Vitest 3, React 18, Zod 4.1, Drizzle 0.45), plutôt que sur les toutes dernières majeures (TypeScript 7, Vite 8…).

## Conséquences
- (+) Installation complète en moins de 10 minutes, sans dépendance système.
- (−) La logique d'authentification est à maintenir nous-mêmes. Mitigation : tests d'intégration dédiés (connexion, verrouillage, CSRF, rôles, cookie).
- (−) Postgres 17 en local contre 16 prévu au départ : aucune fonctionnalité spécifique utilisée, les deux sont compatibles.
