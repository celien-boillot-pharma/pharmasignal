# ADR 0006 — Connecteurs en lecture seule et moteur de synchronisation

- **Statut** : accepté
- **Date** : 2026-11-26

## Contexte
Célien veut que l'outil aille lui-même chercher l'information dans HubSpot, Airtable, FINESS et des serveurs MCP internes pour remplir les blacklists et le référentiel. Il veut que ça tourne « comme un scénario Make », mais dans l'outil, et **en lecture seule**.

## Décision
1. **Package `@pg/connectors`** : un adaptateur par source (`health`, `run`), sans accès à la base. Les adaptateurs produisent un `SyncOutput` : officines, faits de blacklist, liens et notes.
2. **Lecture seule garantie dans le code** :
   - le client HTTP n'accepte que `GET` et `HEAD` : toute autre méthode lève `ReadOnlyViolation`, ce qui est testé ;
   - pour un MCP, un outil n'est appelable que s'il est **dans la liste configurée** et **classé lecture**. Il est classé lecture s'il porte l'annotation `readOnlyHint`, ou s'il a un nom de lecture sans être déclaré destructif. Dans le doute, l'outil est refusé ;
   - les réponses des MCP sont lues comme du JSON, jamais comme des instructions.
3. **Scopes minimum documentés dans l'UI** :
   - HubSpot : `crm.objects.companies.read`, `crm.objects.deals.read`, `crm.schemas.companies.read` ;
   - Airtable : `data.records:read`, `schema.bases:read`, avec un jeton limité à la base concernée.
4. **Aucun identifiant propre à un compte dans le code** : les étapes de pipeline HubSpot et les champs Airtable sont découverts au test de connexion. Un mapping par défaut est proposé à partir des libellés et reste modifiable dans l'UI.
5. **Moteur de synchronisation** (`packages/db/src/sync-service.ts`) :
   - les officines sont créées ou mises à jour par FINESS, avec détection des ouvertures et des fermetures ;
   - les fiches HubSpot sont reliées aux officines ;
   - les blacklists sont **resynchronisées par (source, liste)** : un fait absent de la source est retiré avec une raison, jamais supprimé ;
   - ensuite viennent les règles internes, les scores, puis les listes.
6. **Worker pg-boss** : une file par connecteur (politique `stately`, sans exécution en parallèle ni empilement). Les planifications sont recalées chaque minute à partir de la table `connectors`, que l'UI modifie. L'API ne fait qu'ajouter des jobs à la file (« Lancer maintenant »).
7. **Garde-fous d'usage** :
   - un connecteur ne peut être activé ou lancé qu'après un test de connexion réussi ;
   - changer un secret invalide le test ;
   - toutes les actions sont tracées dans le journal d'audit.
8. Le SIRET n'est **plus unique** sur `organizations`, car le flux FINESS réel contient des SIRET partagés (voir SOURCES.md).

## Conséquences
- (+) Plus de logique métier dans Make pour les blacklists. Tout est versionné, testé, rejouable et visible (historique des synchronisations).
- (+) Un nouveau MCP s'ajoute sans code, par la configuration.
- (−) Le mapping d'un MCP demande de connaître la forme de sa réponse (chemins JSON). L'UI liste les outils et guide la saisie.
- (−) Les données de démo coexistent avec les vraies (`organizations.is_demo`). Il faudra une purge des données de démo avant la production.
