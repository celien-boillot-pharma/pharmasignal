# ADR 0023 — Date de clôture par le BODACC, transferts et regroupements par FINESS

Date : 16/12/2026 · Statut : accepté

## Contexte
Deux signaux du scoring existaient sans source :
- « Clôture d'exercice dans 15 à 90 jours » (+30, fenêtre). C'est le moment clé du don défiscalisé, mais la date de
  clôture (`fiscal_year_end`) était vide pour toutes les officines. L'accès INPI (comptes annuels) est demandé, mais pas
  encore accordé.
- « Transfert ou regroupement d'officine » (+25, demi-vie 90 j) : FINESS remplaçait l'ancienne adresse sans rien signaler.
  Sur les deux dernières années, la base compte 31 fermetures suivies d'une ouverture dans la même commune à moins de
  120 jours d'écart : un transfert crée souvent un **nouveau numéro FINESS**, qui était compté comme une « ouverture ».

## Décision
**Clôture.** Le connecteur BODACC lit aussi les **dépôts des comptes** (famille `dpc`) : `depot.dateCloture` par SIREN.
La date la plus récente par SIREN donne `fiscal_year_end` (MM-JJ), avec la provenance « exercice clos le … ». Premier
passage : 30 mois d'annonces (endpoint `exports/json`, sans la limite de 10 000) ; ensuite incrémental (curseur
`dpcLastDate`, 7 jours de recouvrement). Couverture mesurée : 69 % des officines actives. La date n'est réécrite que si
elle change. Aucun signal stocké : la fenêtre est calculée par le moteur de scoring.

**Transferts (FINESS, chaque jour).**
1. *Même FINESS, nouvelle adresse* : signal « Transfert » si la commune change, ou si l'adresse normalisée change
   (sans accents, abréviations développées) **et** que les coordonnées bougent de plus de 150 m. Sans coordonnées :
   moins de 60 % de mots en commun. Une simple réécriture de l'adresse ne déclenche rien.
2. *Nouveau FINESS* ouvert dans la commune d'une officine fermée à ±120 jours, de la même société (SIREN, FINESS EJ ou
   téléphone) ou à moins de 1 km : signal « Transfert » **au lieu de** « Ouverture » (qui est un déclencheur prioritaire).
3. *Regroupement* : une officine ferme alors qu'un autre établissement de la même société (SIREN ou FINESS EJ) reste
   ouvert dans le même département : signal sur celui qui reste.
Chaque preuve cite les numéros FINESS, les adresses et les dates. Clé de dédoublonnage par couple d'établissements.

## Conséquences
- Le signal de clôture s'allume dès le prochain passage BODACC pour les officines dont la clôture tombe dans 15 à 90 jours.
- 31 % des officines restent sans date de clôture (entreprises individuelles, annonces sans le mot « pharmacie »).
  L'INPI, une fois l'accès accordé, pourra compléter et apporter le chiffre d'affaires.
- Les transferts ne sont détectés qu'à partir de maintenant : l'historique d'adresses n'était pas conservé.
- Une vraie ouverture à moins de 1 km d'une officine fermée dans la même commune sera vue comme un transfert (cas rare,
  et le signal reste positif).
