# ADR 0012 — Partenaires à proximité (réseau local)

- Statut : accepté (2026-11-28). Demande de Célien : « noter combien de pharmacies à moins de 30 km sont partenaires de Pharmagreen ; ça peut être un signal, surtout quand ça augmente, et servir dans une séquence personnalisée ». Précision de sa part : un petit algorithme qui pèse peu, mais peut donner de très bons signaux.

## Décision

- **Partenaire** = officine cliente : `customer_status = 'client'`, ou entrée active dans la blacklist `clients_actifs` (HubSpot, Airtable). Une officine fermée ne compte pas.
- **Calcul** (`refreshPartnerProximity`, en SQL) : distance orthodromique sur les coordonnées FINESS, avec un pré-filtre par rectangle. Le rayon se règle dans Scoring (`fit.nearbyPartners.radiusKm`, **5 km** par défaut, voir plus bas). Pour chaque officine, on stocke :
  - le nombre de partenaires dans le rayon et leurs identifiants ;
  - la ville et la distance du plus proche ;
  - le nombre de partenaires du **département**, qui sert de repli quand une officine n'a pas de coordonnées.
  Le calcul tourne à chaque cycle de synchro, avant le recalcul des scores, et au démarrage si une officine n'a jamais été calculée. Il prend environ 1 s pour 25 000 officines.
- **Fit** : bonus de +4 (au moins 1 partenaire) ou +6 (au moins 3), **hors normalisation**. Le maximum de la grille ne change pas, donc les autres officines ne sont pas pénalisées. Le Fit reste plafonné à 100.
- **Données réelles et démo ne se mélangent jamais** : une officine réelle ne compte que des clients réels. Les 69 clients de démo, fictifs, ne faussent donc pas le réseau des vraies officines FINESS.
- **Intent** : le signal `nearby_partner_added` (+10, demi-vie 30 j, 2 occurrences comptées au maximum) est créé pour chaque **nouveau** partenaire entré dans le rayon, une seule fois par couple officine × partenaire. Est « nouveau » un partenaire devenu client depuis le calcul précédent. Dans trois cas, le calcul prend seulement une photo, sans signal : le premier calcul, un changement de rayon, et un **arrivage massif** (plus de 10 nouveaux partenaires en un cycle, typiquement le premier import HubSpot ou Airtable). Sinon tout le marché « s'allumerait » d'un coup.
- **Confidentialité client** : le nom d'un client n'apparaît jamais dans ce qui peut partir dans un email (preuve du signal, variables lemlist, données envoyées à Claude). On n'utilise que des nombres et des villes. Les noms restent visibles dans la fiche officine, à usage interne.
- **Personnalisation** : nouvelles variables lemlist `partenairesProches`, `villePartenaireProche`, `distancePartenaire`, `partenairesDepartement` et `phraseReseau`. Cette dernière est une phrase prête à l'emploi, vide quand il n'y a rien de vrai à dire. Elle est aussi transmise à Claude, qui peut s'en servir comme preuve sociale. Le contrôle des chiffres inventés reconnaît ces valeurs.
- **Listes** : conditions « Partenaires Pharmagreen à proximité », « Distance du partenaire le plus proche » et « Partenaires dans le département ». Nouveau playbook « Entourées de partenaires ».

## Conséquences

- La pertinence dépend de la fraîcheur des clients importés (HubSpot, Airtable). Un client retiré de `clients_actifs` sort du décompte au cycle suivant, sans signal négatif.
- Le changement de rayon s'applique au cycle suivant. L'aperçu d'impact du scoring utilise les décomptes déjà calculés.

## Calibrage sur les vraies données (2026-11-30)

Premier import HubSpot : 2 725 clients actifs. À 30 km, une officine a en médiane 18 partenaires (90e centile : 166), et 98 % des officines ont le bonus : il ne distingue plus rien. À 5 km, la médiane tombe à 2 et environ un tiers des officines n'en ont aucun. Célien a choisi **5 km**. Le changement de rayon passe par une nouvelle version de la configuration de scoring (tracée), et le recalcul suivant ne crée aucun signal.
