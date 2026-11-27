# ADR 0007 — Signaux inbound, revue d'identité par email et push lemlist réel

- Statut : accepté
- Date : 2026-11-27

## Contexte

Célien a précisé le rôle de chaque outil : HubSpot et Airtable = bases clients / prospects à **exclure** (pas de signaux),
Webflow (simulateur, formulaire de contact) et Brevo (liste « Simulateur – relance ») = **signaux inbound**,
lemlist = **destination** (lecture seulement pour le gel « en séquence » et les désinscriptions), RPPS = titulaires.

Les soumissions Webflow et les contacts Brevo ne portent qu'un **email** : pas de FINESS ni de SIRET.

## Décision

1. Les adaptateurs renvoient, en plus des organisations et des blacklists, des `contacts` et des `signals`
   (`SyncOutput`). Le moteur (`applySyncOutput`) les applique :
   - contacts RPPS : upsert par n° RPPS dans l'officine (FINESS du site). Un nouveau titulaire sur une officine qui en
     avait déjà un → signal `ownership_change_rpps` (jamais lors du tout premier import RPPS) ;
   - signaux : rattachement FINESS → SIRET/SIREN → **email** (contact, puis email générique de l'officine).
     Sans rattachement : élément dans la **revue d'identité** (méthode `email`) qui porte le signal en attente ;
     l'accepter (en choisissant l'officine) crée le signal, mémorise l'email comme contact et recalcule le score.
2. Deux sortes de blacklists alimentées par un connecteur :
   - **possédées** (`ownedLists`) : resynchronisées, une entrée disparue de la source est retirée (HubSpot, Airtable, `en_sequence`) ;
   - **additives** : ajoutées une fois, jamais retirées par une synchro, expiration via `ttlDays`
     (désinscrits, leads inbound exclus 30 j de lemlist).
3. Simulateur Webflow et Brevo partagent la clé de déduplication `simulator:{email}:{jour}` : un lead compte une fois.
4. Le push lemlist réel n'existe que dans `@pg/connectors/push` (hors registre des connecteurs) et exige
   **trois** conditions : lot `approved` par un humain (audit), `LEMLIST_DRY_RUN=false` côté serveur, lot préparé
   hors simulation. Contrôle de dernière minute par officine **et** par email, plafond quotidien par campagne,
   `deduplicate=true` (doublon = « déjà dans lemlist »), échecs temporaires remis en file. Un lead poussé entre
   dans `en_sequence` (45 j, puis la synchro lemlist prend le relais).
5. Plusieurs tables Airtable (`airtable_*`) peuvent être lues ; elles réutilisent le jeton Airtable principal.
6. Les connecteurs du catalogue sont créés / mis à jour au démarrage de l'API (`ensureCatalogConnectors`), sans
   jamais les activer ni toucher aux secrets.

## Conséquences

- La revue d'identité devient le point de passage des leads inbound inconnus : à surveiller (badge dans le menu).
- Les ouvertures / clics des emails d'automation Brevo ne sont pas disponibles (limite de l'API) : seuls l'inscription
  à la liste simulateur et les désinscriptions sont exploitées.
- Les 600 officines de démo sont marquées `is_demo` et supprimables depuis Administration (action tracée).
