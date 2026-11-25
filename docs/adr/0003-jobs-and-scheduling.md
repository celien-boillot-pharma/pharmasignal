# ADR 0003 — Jobs et planification

- **Statut** : proposé (Phase 0)
- **Date** : 2026-11-25

## Contexte
Il faut :
- des ingestions planifiées (toutes les 4 h, ou quotidiennes) ;
- des traitements déclenchés par webhook ;
- des recalculs (scores, listes) ;
- des pushes lemlist avec retries et plafonds ;
- de la purge RGPD.

Contraintes :
- un seul serveur, exploité par une équipe non-ops ;
- l'idempotence est obligatoire ;
- un job planifié ne doit jamais tourner deux fois en parallèle.

## Décision
**pg-boss** (file de jobs dans PostgreSQL) dans le service `worker`.

- **Planification** : `boss.schedule(name, cron, data, { tz: 'Europe/Paris' })`. Les crons sont générés au démarrage à partir de la table `connectors.schedule_cron`, donc modifiables dans l'UI. Le service est redémarré, ou une resynchronisation est faite, à chaque changement.
- **Singleton** : `singletonKey` par connecteur, plus un verrou consultatif (`pg_try_advisory_lock`) par `sync_run`, pour empêcher deux exécutions parallèles d'un même connecteur.
- **Retries** : `retryLimit`, `retryDelay`, `retryBackoff: true`. Les erreurs non transitoires (4xx autres que 429) ne sont pas retentées.
- **Orchestration du cycle** : un job `cycle.run` publie les étapes en chaîne. Chaque étape est un job distinct et reprenable. On n'utilise pas de moteur de workflow externe.
- **Curseurs** : chaque connecteur persiste son `cursor` dans `connectors.cursor` **après** l'écriture des `raw_events` du lot (au moins une fois, avec déduplication par `idempotency_hash`).
- **Concurrence** : `teamSize` / `batchSize` par file, et un limiteur de débit par source dans `packages/connectors/_http` (token bucket en mémoire, une seule instance de worker).
- **Webhooks** : l'API écrit le `raw_event`, puis publie un job `process-event` avec `singletonKey = idempotency_hash` et répond 200 immédiatement.
- **Observabilité** : chaque exécution écrit dans `sync_runs` (lus, créés, mis à jour, erreurs, coût). n8n reçoit les alertes : 2 échecs consécutifs, budget à 80 %.
- **Fuseau** : tous les crons sont en Europe/Paris ; tous les timestamps sont stockés en UTC (`timestamptz`).

## Alternatives écartées
| Option | Raison |
|---|---|
| BullMQ + Redis | Redis = un service d'état de plus à sauvegarder et surveiller ; aucun gain à ce volume. |
| Temporal | Excellent mais surdimensionné, et lourd à opérer. |
| Cron système + scripts | Pas de retries, pas de visibilité, pas d'idempotence native. |
| n8n comme orchestrateur | Logique métier critique hors du code versionné et testé (voir ADR 0004). |

## Conséquences
- (+) Une seule base à sauvegarder : la file est transactionnelle avec les données (on peut publier un job dans la même transaction que l'écriture).
- (+) La CLI (`pnpm cli connectors:run hubspot`) publie simplement un job.
- (−) Débit limité par Postgres. C'est largement suffisant ici (quelques dizaines de milliers de jobs par jour au maximum).
- (−) Une seule instance de worker est supposée pour le limiteur de débit en mémoire. Si on passe à plusieurs instances, il faudra déplacer le limiteur en base.
