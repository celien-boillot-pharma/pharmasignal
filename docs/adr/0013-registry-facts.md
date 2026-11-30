# ADR 0013 — Faits de référence : nombre de pharmaciens, CA, dirigeants

- Statut : accepté (2026-11-30). Demande de Célien : brancher l'API Recherche d'entreprises et compter les adjoints RPPS (sources publiques, sans outil privé).

## Contexte

Sur les 24 026 vraies officines, ni le CA, ni le nombre de pharmaciens, ni la date de clôture n'étaient connus. Le Fit était donc faible et uniforme.

## Décision

- Nouveau type de sortie de connecteur, `orgFacts`. Ce sont des faits sur une officine (par FINESS ou SIREN), dont on n'écrit que les valeurs **changées**, chacune avec sa provenance (`field_provenance`).
- **RPPS** : nombre de pharmaciens = titulaires + adjoints (rôle « Adjoint », secteur SA33, 26 937 lignes). Les adjoints sont seulement **comptés** : aucun nom, aucun contact créé (minimisation, ce ne sont pas des décideurs).
- **Recherche d'entreprises** : dernier CA publié et son année, tranche d'effectif, et une **empreinte** des dirigeants (SHA-256 des noms normalisés, triés). Signaux dérivés :
  - « Nouveau dirigeant (registre) » (+35, demi-vie 60 j, famille `ownership_change`). Il n'apparaît que si une empreinte précédente existait, donc jamais au premier passage. Il est daté de la dernière mise à jour du RNE ;
  - « Hausse du CA > 10 % », quand une année plus récente arrive.
- Une année de CA plus ancienne n'écrase jamais une plus récente.

## Conséquences

- Le Fit (CA, nombre de pharmaciens) devient discriminant dès le premier passage.
- La date de clôture d'exercice reste inconnue : elle viendra du RNE/INPI (compte à créer par Célien).
