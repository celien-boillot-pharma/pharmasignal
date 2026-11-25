# ADR 0004 — Répartition n8n / backend

- **Statut** : proposé (Phase 0)
- **Date** : 2026-11-25

## Contexte
n8n permet aux growth de créer vite des automatisations sans développeur. Mais une logique métier dispersée dans des workflows visuels est difficile à tester, versionner et auditer. Elle peut aussi contourner les garde-fous : blacklists, validation humaine, dry-run. Make reste en place pour les flux existants (Webflow → Make → Brevo).

## Décision
**Règle d'or : tout ce qui modifie l'état métier ou parle à lemlist vit dans le backend. n8n ne fait que de la colle et de la notification, et passe toujours par l'API interne.**

| Dans le backend (`apps/worker` / `apps/api`) | Dans n8n |
|---|---|
| Ingestion de toutes les sources, curseurs, idempotence | Notifications Slack et email (nouveau chaud, batch à valider, connecteur en échec, budget à 80 %) |
| Résolution d'identité | Expérimentations temporaires (ex. tester une nouvelle source avant d'écrire un connecteur) |
| Scoring, blacklists, listes | Déclencheurs depuis des outils sans webhook signé, relayés vers l'API |
| Personnalisation LLM | Petites intégrations de confort (Google Sheets de reporting, résumé hebdo) |
| Push lemlist, contrôle de dernière minute | — |
| Écritures optionnelles HubSpot / Airtable | — |

Contrat technique :
1. **n8n → API** : appels sur `/api/integrations/n8n/*` avec :
   - un **token de service** au rôle `integration` (lecture limitée, création d'événements `raw_events` de source `n8n`, aucune validation de push, aucun accès aux secrets) ;
   - une **signature HMAC-SHA256** du corps et un horodatage (fenêtre anti-rejeu de 5 min).
2. **API → n8n** : événements sortants (`hot_lead.created`, `push_batch.pending_review`, `connector.failed`, `budget.threshold`) envoyés sur des webhooks n8n, signés HMAC. Leur contenu est **minimal** : identifiants et lien vers l'UI, pas de données personnelles inutiles.
3. **n8n n'a aucun accès réseau à Postgres** (réseau Docker séparé ou règle explicite) et ne détient aucune clé lemlist.
4. Un workflow n8n qui se révèle durable et métier est **réécrit dans le backend** (revue trimestrielle).
5. Les workflows n8n sont exportés en JSON et versionnés dans `infra/n8n/`.

## Conséquences
- (+) Garde-fous non contournables : la seule voie vers lemlist passe par `push_batches.status = approved`.
- (+) Les growth gardent l'autonomie pour la notification et l'expérimentation.
- (−) Une petite surface d'API dédiée à n8n est à maintenir.
- (−) n8n auto-hébergé est un service de plus à mettre à jour. Sa licence « Sustainable Use » autorise l'usage interne, à re-vérifier en cas d'usage commercial.
