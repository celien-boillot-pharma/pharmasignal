# ADR 0024 — Trois signaux publics de plus : officine voisine fermée, changement de structure, titulaire de 60 ans ou plus

Date : 16/12/2026 · Statut : accepté

## Contexte
Célien veut plus de signaux qui fonctionnent seuls. Trois signaux sont tirés de sources déjà branchées et gratuites.

## Décision
- **Fermeture d'une officine voisine** (`nearby_pharmacy_closed`, +10, demi-vie 60 j, 2 occurrences comptées au maximum).
  Une officine ferme dans FINESS sans être un transfert ni un regroupement (ADR 0023). Les officines actives de la même
  commune à 1,5 km ou moins (les 8 plus proches) reçoivent le signal : elles récupèrent ses patients.
- **Changement de structure** (`company_change`, +15, demi-vie 60 j, famille « reprise », jamais compté en plus d'une
  cession). Annonces BODACC de la famille `modification` dont le descriptif cite la forme juridique, le capital ou
  l'administration (gérance). Le transfert de siège et la dissolution sont ignorés : FINESS les couvre déjà.
- **Titulaire de 60 ans ou plus** (`senior_manager`, +12, demi-vie 365 j). Calculé à partir de l'API Recherche
  d'entreprises (`dirigeants[].annee_de_naissance`), uniquement pour les personnes qui dirigent l'officine : entrepreneur
  individuel, gérant, président, directeur général. Les membres de coopérative, les administrateurs et les contrôleurs
  sont exclus. **Seul l'indicateur « 60 ans ou plus » sort du connecteur**, jamais l'année de naissance. Le signal
  n'apparaît jamais dans un message : il sert uniquement à choisir le bon moment.
- La synchro planifiée (`sync:run`) met elle-même à jour le catalogue de signaux (`ensureReferenceData`). Un nouveau type
  de signal est donc actif dès le passage suivant, sans attendre un redémarrage de l'API.

## Conséquences
- Ces signaux tournent chaque jour, avec les connecteurs FINESS, BODACC et Recherche d'entreprises.
- L'âge est une donnée personnelle dérivée. Base légale : l'intérêt légitime B2B, avec minimisation (une simple tranche).
  Le signal disparaît avec la purge à 3 ans, comme les autres.
