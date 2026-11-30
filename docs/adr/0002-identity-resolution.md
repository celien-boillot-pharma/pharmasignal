# ADR 0002 — Résolution d'identité

- **Statut** : proposé (Phase 0)
- **Date** : 2026-11-25

## Contexte
Les données arrivent de nombreuses sources, chacune avec ses propres identifiants :
- FINESS (n° ET/EJ, SIRET parfois absent) ;
- SIRENE et RNE (SIREN/SIRET) ;
- RPPS (rattachement de l'activité à une structure) ;
- BODACC (n° RCS, donc SIREN) ;
- HubSpot et Airtable (saisies manuelles : nom, domaine, téléphone) ;
- lemlist (email, LinkedIn).

Un mauvais rapprochement a deux conséquences graves :
- on contacte une officine cliente ou désinscrite (erreur de blacklist) ;
- un signal est attribué à la mauvaise officine (score faux, accroche mensongère).

Un rapprochement manqué crée des doublons.

## Décision
1. **Clé de référence d'une officine = `finess_et`**. Le FINESS est la base de l'univers : toute organisation de type `pharmacy` en provient, ou y est rattachée. Le SIRET est la seconde clé (unique quand présent). Plusieurs SIRET successifs peuvent correspondre au même FINESS en cas de cession : on garde l'historique dans `field_provenance`.
2. **Cascade déterministe** (première règle qui matche) :

| # | Méthode | Confiance |
|---|---|---|
| 1 | FINESS ET exact | 1,00 |
| 2 | SIRET exact | 0,98 |
| 3 | SIREN + code postal (un seul établissement ouvert) | 0,92 |
| 4 | Téléphone E.164 exact (hors standards de groupement partagés) | 0,85 |
| 5 | Domaine email ou site (hors domaines génériques : gmail, orange, wanadoo, laposte…) | 0,80 |
| 6 | Flou : `similarity(nom_normalisé) ≥ 0,6` **et** même code INSEE, avec bonus pour la similarité d'adresse | 0,50 à 0,85 (calculée) |

3. **Normalisation** (fonction pure, `packages/shared/identity`) :
   - minuscules + `unaccent` ;
   - suppression des formes juridiques et mots vides (pharmacie, pharma, officine, SELARL, SELAS, SNC, EURL, SARL, SAS, « de la », « du », « des ») ;
   - normalisation des voies (bd → boulevard, av → avenue…) ;
   - téléphone au format E.164 via `libphonenumber-js`.
4. **Seuil configurable** (défaut 0,80). En dessous, une ligne `identity_matches` est créée en `pending` et apparaît dans l'écran **Revue d'identité** (accepter, rejeter, fusionner). Un signal rattaché à un match en attente reste en `review_status = pending` et **ne compte pas** dans le score.
5. **Contacts** : rapprochement par `rpps`, puis email exact (citext), puis LinkedIn URL normalisée, puis (prénom + nom + organisation).
6. **Fusion** : `merged_into_id` sur organisations et contacts. Les signaux, appartenances et blacklists sont réattribués. L'opération est réversible tant que la cible n'est pas supprimée, et auditée.
7. **Blacklists, règle de prudence** : pour l'exclusion, on applique une **logique d'union**. Un email ou un domaine en `optout` bloque même si le rapprochement avec l'officine est incertain. Il vaut mieux exclure à tort que contacter à tort.

## Constat du 25/11/2026
HubSpot porte déjà `finess_geographique` (≈ 20 100 entreprises), `finess__juridique` et `siret` (≈ 20 200). La synchronisation HubSpot ↔ référentiel passe donc par la règle 1 (FINESS exact) dans la très grande majorité des cas. Les règles floues serviront surtout aux sources externes (presse, LinkedIn, Brevo).

## Conséquences
- (+) Déterministe, explicable : chaque rapprochement stocke sa méthode et sa confiance.
- (+) Les cas douteux ne polluent pas le score.
- (−) La file de revue demande du temps humain au démarrage, surtout pour l'import HubSpot initial. Mitigation : actions de masse et tri par confiance décroissante.
- (−) Le FINESS ne fournit pas toujours le SIRET : il faut le compléter via SIRENE (adresse + NAF 47.73Z). C'est un job dédié en Phase 1.

## Complément (2026-11-30) : FINESS juridique

Premier import HubSpot réel : 1 485 entreprises sur 20 401 n'étaient pas reconnues, car leur champ « FINESS » contenait le **FINESS juridique (EJ)** et non celui de l'établissement (ET). Un FINESS reçu qui ne correspond à aucun ET est maintenant comparé aux EJ. Le rapprochement n'est retenu que si l'EJ désigne **une seule** officine réelle et active, et un EJ ambigu reste non reconnu. Résultat : 359 entreprises non reconnues au lieu de 1 485.
