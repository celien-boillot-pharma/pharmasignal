# Roadmap — Phases 1 à 9

> Proposition Phase 0, à confronter avec `PROMPTS-PHASES.md` quand il sera envoyé. Si le découpage diffère, c'est celui des prompts de phase qui fait foi. Ce document sert alors à repérer les dépendances.
>
> **Estimations** en jours ouvrés de travail effectif (Claude Code + revue et tests par Célien), hors attente de réponses externes (accès API, DSI). Fourchette basse = tout se passe bien ; fourchette haute = sources capricieuses.
> **Principe** : une version utile en production le plus tôt possible. Après la phase 4, l'outil sert déjà à prioriser à la main (tableau trié + fiches), avant même le push automatisé.

```mermaid
flowchart LR
  P1[1. Socle] --> P2[2. Référentiel & identité]
  P1 --> P3[3. Moteur de scoring]
  P2 --> P4[4. Signaux publics]
  P3 --> P4
  P2 --> P5[5. CRM & blacklists]
  P3 --> P5
  P5 --> P6[6. lemlist lecture & listes]
  P4 --> P6
  P6 --> P7[7. Personnalisation & push]
  P5 --> P8[8. LinkedIn, web & enrichissement]
  P6 --> P8
  P7 --> P9[9. Pilotage, calibration & passage de relais]
  P8 --> P9
```

Chemin critique : 1 → 2 → 4/5 → 6 → 7 → 9. Les phases 3 (moteur pur) et 8 (sources optionnelles) peuvent être faites en parallèle.

---

## Phase 1 — Socle (5-7 j)
**Objectif** : un squelette sécurisé, déployé sur le serveur Medigreen dès la première semaine, sans aucune donnée réelle.

| # | Tâche | Dépend de |
|---|---|---|
| 1.1 | Monorepo pnpm, TS strict, ESLint/Prettier, Husky, Vitest, CI (lint, typecheck, test, build) | — |
| 1.2 | `infra/docker-compose.yml` (caddy, web, api, worker, postgres, n8n), images épinglées, non-root, réseaux | 1.1 |
| 1.3 | Schéma Drizzle complet v1 (toutes les tables §5 + ajouts de ARCHITECTURE §5), migrations au démarrage avec verrou | 1.1 |
| 1.4 | Auth Better Auth (argon2id, verrouillage progressif), rôles Admin/Growth/Lecture, middleware RBAC + test de couverture des routes | 1.3 |
| 1.5 | Helmet/CSP, CSRF, CORS, rate limit, logs pino avec masquage | 1.4 |
| 1.6 | `credentials` chiffrées AES-256-GCM + écran Connecteurs (secrets masqués) | 1.4 |
| 1.7 | `audit_log` + écran Administration (utilisateurs, journal) | 1.4 |
| 1.8 | Shell UI : layout, navigation, thème clair/sombre (tokens placeholder), ⌘K, toasts, skeletons | 1.1 |
| 1.9 | pg-boss + `sync_runs` + CLI `pnpm cli` + `/health` | 1.3 |
| 1.10 | Seeds fictifs (500 officines, contacts, signaux) | 1.3 |
| 1.11 | Exécution **en local** (Docker Compose sur le poste, décision D1), sauvegarde `pg_dump` chiffrée + test de restauration, `RUNBOOK.md` v1. Déploiement serveur reporté (tâche 9.8) | 1.2 |

**Démo** : connexion, création d'utilisateurs, écran Connecteurs, table Officines sur données fictives, sur `localhost`.

## Phase 2 — Référentiel et identité (6-9 j)
| # | Tâche | Dépend de |
|---|---|---|
| 2.1 | Connecteur FINESS (flux JSON quotidien « FINESS – Structures », catégorie 620) + diff entre extractions → signaux ouverture, fermeture, transfert | 1.9 |
| 2.2 | Complétion SIREN/SIRET via API Recherche d'entreprises / SIRENE (NAF 47.73Z, état administratif, dirigeants) | 2.1 |
| 2.3 | Connecteur Annuaire Santé / RPPS (lien par « Numéro FINESS site ») : pharmaciens par officine, titulaires ; diff → nouveau titulaire, nouvel associé | 2.1 |
| 2.4 | Normalisation et géocodage des adresses (API Adresse / BAN), code INSEE, département, région | 2.1 |
| 2.5 | `packages/shared/identity` : normalisation + cascade de matching (ADR 0002), tests sur jeux de cas | 1.3 |
| 2.6 | Écran Revue d'identité (accepter, rejeter, fusionner, actions de masse) + fusion avec historique | 2.5 |
| 2.7 | Table Officines (tri et filtres serveur, virtualisation, colonnes configurables, filtres sauvegardés) | 1.8 |
| 2.8 | Fiche officine v1 (identité, contacts, provenance des champs, timeline brute) | 2.7 |
| 2.9 | Carte v1 (MapLibre, départements, points) | 2.4 |
| 2.10 | KPIs de couverture : % titulaire identifié, email, LinkedIn | 2.3 |

**Démo** : environ 20 000 officines réelles, fiches et carte, revue des rapprochements douteux.

## Phase 3 — Moteur de scoring (4-6 j, peut démarrer en parallèle de la phase 2)
| # | Tâche |
|---|---|
| 3.1 | `computeScore` pur : Fit, décroissance, fenêtres, plafonds par type, famille et catégorie, négatifs, hard triggers, température, explication ; 100 % de couverture |
| 3.2 | `signal_types` + `scoring_configs` versionnées, seed du catalogue §7.3 |
| 3.3 | Job `compute-scores` (incrémental + complet quotidien), `score_history` |
| 3.4 | Signal interne « clôture d'exercice » (fenêtre) à partir de `fiscal_year_end` |
| 3.5 | Écran Scoring : curseurs, matrice, versions, **aperçu d'impact** avant activation |
| 3.6 | Jauge de score et explication dans la fiche et les infobulles |
| 3.7 | `SCORING.md` mis à jour avec les éventuels écarts |

## Phase 4 — Signaux publics (6-8 j)
| # | Tâche | Dépend de |
|---|---|---|
| 4.1 | BODACC : ingestion quotidienne, rattachement SIREN → officine, mapping des familles (cession, création, modification, dépôt des comptes, procédures collectives) | 2.2 |
| 4.2 | RNE / INPI : date de clôture, comptes annuels (CA, résultat) quand publics, nombre de comptes confidentiels mesuré | 2.2 |
| 4.3 | France Travail : offres des officines (SIRET) → signal offre d'emploi. **Conditionnel** : l'API n'est plus en libre-service, demande d'accès nécessaire (voir SOURCES.md) | 2.2 |
| 4.4 | Écran Signaux : flux filtrable + file de revue à faible confiance | 3.3 |
| 4.5 | Exclusion automatique liquidation / fermeture, blacklist `procedure_collective` | 4.1 |
| 4.6 | Tableau de bord v1 (chauds, tièdes, froids, nouveaux signaux 24 h / 7 j, matrice Fit × Intent) | 3.3 |

**Démo** : première vraie liste « nouveaux titulaires < 60 j » et « clôture dans 30-90 j », triées par score. **Premier usage réel possible (prospection manuelle).**

## Phase 5 — CRM, webhooks et blacklists vivantes (8-11 j)
| # | Tâche | Dépend de |
|---|---|---|
| 5.1 | HubSpot : entreprises, contacts, transactions, réunions, formulaires, visites (selon le plan), incrémental + webhooks signés | 2.5 |
| 5.2 | Airtable, **lecture seule** : (a) **import de la base « PROSPECTION – Blacklist officines »** (≈ 11 550 officines, indexées par FINESS) comme seed des blacklists, avec correspondance des motifs et liste `pharmacall` ; (b) table clients « pharmacies partenaires et donatrices » ; (c) notes terrain de « Liste Noms » (clôture, CA, groupement), normalisées ; incrémental par `Last Modified Time` | 2.5 |
| 5.2b | Référentiel des groupements (54 sous contrat, d'après HubSpot) + alias + import CSV des listes d'adhérents | 5.2 |
| 5.3 | Brevo : événements de la séquence simulateur, désinscriptions, bounces (webhooks + pull) | 2.5 |
| 5.4 | Calendly : RDV planifiés, annulés, no-show (webhooks) | 2.5 |
| 5.5 | DSL de conditions (AST Zod, compilateur SQL sur liste blanche, tests d'injection) | 1.3 |
| 5.6 | Composant constructeur de conditions (ET/OU imbriqués, propriétés chargées dynamiquement depuis la source) | 5.5 |
| 5.7 | Moteur de blacklist : 9 listes seed, règles UI, aperçu « toucherait N officines », journal, TTL, purge | 5.5 |
| 5.8 | Écran Blacklists | 5.7 |
| 5.9 | Signaux CRM → scoring (simulateur, formulaire, visites, RDV, pas intéressé) | 3.3 |

## Phase 6 — lemlist (lecture) et listes dynamiques (5-7 j)
| # | Tâche | Dépend de |
|---|---|---|
| 6.1 | lemlist lecture : campagnes, statut des leads, activités, désinscriptions, webhooks → `en_sequence`, `optout`, `bounce`, signaux d'engagement | 5.7 |
| 6.2 | Listes dynamiques (réutilise DSL + constructeur), aperçu temps réel, historique d'entrée et de sortie | 5.6 |
| 6.3 | 9 playbooks prêts à l'emploi | 6.2 |
| 6.4 | Écran Listes | 6.2 |

## Phase 7 — Personnalisation, validation et push (8-10 j)
| # | Tâche | Dépend de |
|---|---|---|
| 7.1 | `packages/llm` : provider Anthropic, cache par hash, `llm_calls`, compteur de budget | 1.3 |
| 7.2 | Templates de personnalisation (few-shot, ton, mots interdits), génération, validateurs anti-hallucination | 7.1 |
| 7.3 | Préparation de batch, écran de revue (édition en ligne, aperçu email, exclusions, filtres) | 6.2 |
| 7.4 | Validation (Admin/Growth) auditée | 7.3 |
| 7.5 | Worker de push : garde-fous (statut, DRY_RUN), plafonds journaliers, contrôle de dernière minute, idempotence, rapport | 6.1 |
| 7.6 | e2e Playwright : connexion → liste → revue → validation en dry-run | 7.5 |
| 7.7 | **Premier push réel** sur une petite campagne test, avec Célien | 7.6 |

## Phase 8 — LinkedIn, web et enrichissement (6-10 j, selon les comptes disponibles)
| # | Tâche | Dépend de |
|---|---|---|
| 8.1 | Signaux Watch Lists lemlist (selon ce que permet l'API, voir `SOURCES.md`) | 6.1 |
| 8.2 | Classification de posts par LLM (Haiku), seuil de pertinence configurable | 7.1 |
| 8.3 | Waterfall d'enrichissement (fournisseurs ordonnés, cache, coût, ré-enrichissement > 90 j) | 7.1 |
| 8.4 | Google Places, derrière un flag. Les CGU interdisent l'affichage sur MapLibre et le stockage du statut : usage limité à une vérification à la demande dans la fiche, ou abandon au profit de SIRENE, FINESS et BODACC | 2.4 |
| 8.5 | Agents de veille (presse locale), budget plafonné, preuve URL, revue | 7.1 |
| 8.6 | Signal de contexte réglementaire global | 3.3 |
| 8.7 | Phantombuster (optionnel, derrière un flag) | 6.1 |

## Phase 9 — Pilotage, calibration et passage de relais (5-8 j)
| # | Tâche |
|---|---|
| 9.1 | Tableau de bord complet : A/B campagnes outil vs classiques (tag), speed-to-signal, couverture, budget, santé des connecteurs |
| 9.2 | Backtest (lift par signal) + écran Recommandations de pondération (approbation humaine) |
| 9.3 | Purge RGPD 3 ans, export et suppression d'un contact |
| 9.4 | Écriture optionnelle HubSpot après RDV (flag) |
| 9.5 | Alertes n8n (échecs, budget, file de revue, push échoué) |
| 9.6 | Durcissement : revue ASVS L2, `pnpm audit`, test de restauration, charte graphique finale |
| 9.7 | Documentation de passation : README < 10 min, RUNBOOK, vidéo de démo |
| 9.8 | Déploiement sur le serveur Medigreen ou un autre hébergement (domaine, TLS, webhooks entrants publics), dès que l'infrastructure est connue. **Les webhooks temps réel nécessitent une URL publique** : en local, on fonctionne en pull toutes les 4 h, ou avec un tunnel temporaire pour les tests |

---

## Total indicatif
**53 à 76 jours ouvrés**, soit environ 3 à 4 mois en rythme soutenu. Une première valeur réelle (prospection priorisée à la main) arrive vers la **fin de la phase 4**, environ 4 à 6 semaines après le démarrage. Le premier push lemlist validé arrive vers la **fin de la phase 7**.

## Principaux risques planning
1. **Accès** : comptes INPI et Annuaire Santé, plan HubSpot, ouverture réseau par la DSI Medigreen. À lancer **dès maintenant**.
2. **Qualité du rapprochement FINESS ↔ SIRET ↔ RPPS** : la file de revue d'identité peut être volumineuse au départ.
3. ~~API Watch Lists lemlist~~ : risque levé. Les signaux sont lisibles par API (`/watchlist/signals`) et par le webhook `signalRegistered`.
4. **HubSpot** : la création de private apps est fermée depuis le 26/10/2026. Une app de projet est à créer (CLI) avant la phase 5.
5. **NAF 2025** (47.73Z devient 47.73Y le 01/01/2027) : à gérer dès la phase 2.
6. **Calibration** : le backtest n'aura de sens qu'après 2 ou 3 mois de données de RDV.
