# Le lead scoring expliqué simplement

> Pour : growth, commerciaux, direction. Aucune connaissance technique requise.
> Toutes les valeurs ci-dessous sont des **réglages de départ**, modifiables dans l'écran **Scoring** sans développeur.

---

## 1. L'idée en une phrase

Pour chaque officine, l'outil répond à deux questions :

| | Question | Note | Bouge… |
|---|---|---|---|
| **Fit** | « Est-ce une **bonne** officine pour Pharmagreen ? » | 0 à 100 | rarement (taille, région, données de contact) |
| **Intent** | « Est-ce le **bon moment** pour la contacter ? » | 0 à 100 | tous les jours (signaux récents, qui s'estompent) |

Les deux notes donnent une **température** : 🔥 Chaud, 🌤 Tiède ou ❄️ Froid.

Le score est calculé **par officine** (le compte), pas par personne. Le contact visé est le **titulaire décisionnaire le plus joignable**.

---

## 2. Le Fit : une grille de points

On additionne les points des critères remplis. Le total maximum fait 100.

| Critère | Points |
|---|---|
| Chiffre d'affaires connu > 2 M€ / 1 à 2 M€ / < 1 M€ / inconnu | 25 / 15 / 6 / 10 |
| Nombre de pharmaciens ≥ 3 / 2 / 1 | 10 / 6 / 3 |
| Membre d'un groupement partenaire | 15 |
| Département couvert par notre réseau logistique et associatif | 15 |
| Titulaire identifié avec un email valide | 15 |
| LinkedIn du titulaire trouvé | 5 |
| Téléphone direct | 5 |
| Fiche de données complète à 80 % ou plus | 10 |

**Bonus « réseau local »** (en plus de la grille, sans en changer le maximum) : +4 si au moins 1 client Pharmagreen est à moins de 5 km, +6 à partir de 3. Le Fit reste plafonné à 100. Ce bonus est volontairement léger : un réseau proche est un bon argument (« des pharmacies de votre secteur le font déjà »), pas une preuve d'intérêt. Les points et le rayon se règlent dans Scoring.

Une officine **fermée** n'est pas notée : elle est exclue.

> Pourquoi un CA « inconnu » vaut 10 et pas 0 ? Beaucoup de petites officines peuvent garder leurs comptes confidentiels. Les pénaliser reviendrait à pénaliser l'absence de données, pas l'officine.

---

## 3. L'Intent : des signaux qui s'estompent

Chaque **signal** (un événement daté) rapporte des points. Mais un signal récent compte plus qu'un signal ancien.

### La demi-vie
Chaque type de signal a une **demi-vie** : le nombre de jours au bout desquels il ne vaut plus que la moitié de ses points.

> Exemple : « Changement de titulaire » vaut **+45** avec une demi-vie de **60 jours**.
> Aujourd'hui : 45 pts. Dans 60 jours : 22,5 pts. Dans 120 jours : 11,25 pts. Et ainsi de suite.

Formule (pour les curieux) : `points × 0,5 ^ (âge en jours ÷ demi-vie)`.

### Les signaux de fenêtre
Certains signaux ne sont valables **que pendant une période**. Exemple clé : la **clôture d'exercice**. Le don doit être fait avant la clôture pour compter sur l'exercice. Entre **90 et 15 jours avant** la date de clôture, l'officine gagne **+30 pleins**. En dehors de cette fenêtre, 0.

### Les points négatifs
Certains signaux **retirent** des points : « pas intéressé » (−40), relances sans réponse (−10), bounce (−20), redressement judiciaire (−50)… L'Intent peut donc devenir négatif en interne. À l'écran, il est affiché à 0, mais la vraie valeur est gardée.

### Les plafonds
Pour qu'un seul comportement ne gonfle pas tout le score :
- **Par type** : par exemple, on compte au maximum 3 ouvertures d'email. Les ouvertures sont peu fiables : Apple Mail les déclenche automatiquement.
- **Par famille** : plusieurs signaux qui décrivent **le même événement** ne s'additionnent pas. On garde le plus fort. Exemple : l'annonce BODACC de cession, l'arrivée d'un nouveau titulaire au RPPS et son changement de poste sur LinkedIn décrivent tous le même rachat. *(C'est une proposition, à valider.)*
- **Par catégorie** : le comportement web et email (visites, clics, ouvertures) est plafonné à 40 points au total.

### Le catalogue de départ (extrait)

| Signal | Points | Demi-vie | Déclencheur prioritaire |
|---|---|---|---|
| Simulateur terminé sans RDV | +60 | 10 j | ✅ 14 j |
| Formulaire de contact sur le site | +70 | 10 j | ✅ 14 j |
| Réponse positive ou question non traitée | +50 | 7 j | ✅ 7 j |
| Changement de titulaire / cession de fonds | +45 | 60 j | ✅ 45 j |
| Ouverture / création d'officine | +40 | 90 j | ✅ 60 j |
| Clôture d'exercice dans 15 à 90 jours | +30 | fenêtre | — |
| Prise de poste de titulaire (LinkedIn) | +35 | 60 j | — |
| Simulateur commencé, non terminé | +30 | 14 j | — |
| Visite d'une page clé (tarifs, simulateur…) | +20 | 7 j | — |
| Clic dans un email | +12 | 10 j | — |
| Ouverture d'email (3 max) | +3 | 7 j | — |
| Offre d'emploi publiée | +8 | 30 j | — |
| « Pas intéressé » | −40 | 180 j | (+ blacklist 6 mois) |
| Contacté < 30 j sans réponse | −10 | 30 j | — |

Le catalogue complet est dans l'écran **Scoring**.

---

### Le signal « nouveau partenaire à proximité »

Quand une pharmacie devient cliente, chaque officine située dans le rayon (5 km par défaut) reçoit le signal **« Nouveau partenaire Pharmagreen à proximité »** : +10, demi-vie 30 jours, 2 occurrences comptées au maximum. Le premier calcul, ou un changement de rayon, ne crée aucun signal : on ne prévient que des **nouveautés**.

---

## 4. Les déclencheurs prioritaires (« hard triggers »)

Certains signaux sont si forts qu'ils envoient l'officine **directement en Chaud** pendant N jours, quel que soit le calcul. Exemples : un simulateur terminé, une demande sur le site, un changement de titulaire. Ces officines ne doivent pas attendre.

---

## 5. La température

| | Règle |
|---|---|
| 🔥 **Chaud** | un déclencheur prioritaire est actif, **ou** Intent ≥ 50 **et** Fit ≥ 40 |
| 🌤 **Tiède** | Intent de 20 à 49 **et** Fit ≥ 30, **ou** Intent ≥ 50 **et** Fit < 40 |
| ❄️ **Froid** | tout le reste |

```
Intent
 100 ┤ 🌤 Tiède         │ 🔥 Chaud
     │ (bon moment,    │
  50 ┤  officine moins │
     │  idéale)        │
     ├─────────────────┼─────────────
  20 ┤ ❄️ Froid    │ 🌤 Tiède (si Fit ≥ 30)
   0 ┼─────────────┴──┬──────────────► Fit
     0               30 40          100
```

Pour trier les tables, on calcule aussi un **score global** : `40 % × Fit + 60 % × Intent`. Le moment compte un peu plus que le profil.

---

## 6. Blacklist ≠ score à zéro

Une officine dans une blacklist (client actif, désinscrite, « pas intéressé », déjà en séquence…) **garde un score calculé et visible**. Elle est seulement **retirée des listes et des envois**. Le jour où elle sort de la blacklist, on sait tout de suite si elle est chaude.

---

## 7. Cinq officines fictives, calcul détaillé

Date du calcul : **25 novembre 2026**. Tous les noms sont inventés.

### 🏪 1. Pharmacie des Tilleuls (Lyon, 69)
Un nouveau titulaire vient de racheter l'officine.

**Fit = 66**
| Critère | Valeur | Pts |
|---|---|---|
| CA | 1,6 M€ | 15 |
| Pharmaciens | 2 | 6 |
| Groupement partenaire | non | 0 |
| Département couvert | oui (69) | 15 |
| Email titulaire valide | oui | 15 |
| LinkedIn | oui | 5 |
| Téléphone direct | non | 0 |
| Qualité des données | 85 % | 10 |

**Intent = 40**
| Signal | Âge | Calcul | Contribution |
|---|---|---|---|
| Nouveau titulaire au RPPS | 10 j | 45 × 0,5^(10/60) | **+40,1** (le plus fort de la famille) |
| Cession de fonds (BODACC) | 12 j | même famille (45 × 0,5^(12/60) = 39,2 < 40,1) | non additionné |
| Prise de poste sur LinkedIn | 20 j | même famille (35 × 0,5^(20/60) = 27,8) | non additionné |

**Déclencheur prioritaire** : changement de titulaire, actif 45 j, reste 33 j.
➡️ Score global = 0,4×66 + 0,6×40 = **50**. Température **🔥 Chaud** (grâce au déclencheur ; sans lui, elle serait Tiède).
💬 Angle d'accroche : « nouvelle équipe, nouvelle organisation du stock ».

---

### 🏪 2. Pharmacie du Marché (Bourg-en-Bresse, 01)
Petite officine, clôture au 31 décembre, a cliqué dans un email Brevo.

**Fit = 69**
| Critère | Valeur | Pts |
|---|---|---|
| CA | 0,8 M€ | 6 |
| Pharmaciens | 1 | 3 |
| Groupement partenaire | oui | 15 |
| Département couvert | oui | 15 |
| Email valide | oui | 15 |
| LinkedIn | non | 0 |
| Téléphone direct | oui | 5 |
| Qualité | 90 % | 10 |

**Intent = 43**
| Signal | Âge | Calcul | Contribution |
|---|---|---|---|
| Clôture d'exercice le 31/12 (dans 36 j, donc dans la fenêtre 15-90 j) | — | points pleins | **+30,0** |
| Clic email Brevo | 4 j | 12 × 0,5^(4/10) | **+9,1** |
| Ouverture email | 2 j | 3 × 0,5^(2/7) | **+2,5** |
| Ouverture email | 5 j | 3 × 0,5^(5/7) | **+1,8** |

➡️ Score global = 0,4×69 + 0,6×43 = **53**. Intent entre 20 et 49 et Fit ≥ 30 : **🌤 Tiède**.
💬 À contacter **avant le 16 décembre** : passé J-15, la fenêtre se ferme et les +30 disparaissent.

---

### 🏪 3. Grande Pharmacie de la Gare (Bordeaux, 33)
Grosse officine qui a terminé le simulateur il y a 3 jours sans prendre de RDV.

**Fit = 85** (CA 2,9 M€ : 25 · 4 pharmaciens : 10 · pas de groupement partenaire : 0 · département couvert : 15 · email : 15 · LinkedIn : 5 · téléphone : 5 · qualité : 10)

**Intent = 71**
| Signal | Âge | Calcul | Contribution |
|---|---|---|---|
| Simulateur terminé sans RDV | 3 j | 60 × 0,5^(3/10) | **+48,7** |
| Visite de la page tarifs | 3 j | 20 × 0,5^(3/7) | **+14,9** |
| ≥ 3 pages vues dans la session | 3 j | 10 × 0,5^(3/7) | **+7,4** |

Comportement web : 22,3 pts, sous le plafond de 40.
**Déclencheur prioritaire** : simulateur terminé, actif 14 j.
➡️ Score global = 0,4×85 + 0,6×71 = **77**. **🔥 Chaud** (par le déclencheur **et** par la matrice).
💬 C'est un lead **inbound** : il reste inbound même si un commercial l'appelle (règle CRM). Mieux vaut le traiter par un appel ou la séquence Brevo existante que par une campagne lemlist outbound. *(À confirmer.)*

---

### 🏪 4. Pharmacie Saint-Jean (Marseille, 13)
A répondu « pas intéressé » il y a 40 jours.

**Fit = 51** (CA 1,3 M€ : 15 · 2 pharmaciens : 6 · groupement : 0 · département non couvert : 0 · email : 15 · LinkedIn : 5 · téléphone : 0 · qualité : 10)

**Intent brut = −34,5 → affiché 0**
| Signal | Âge | Calcul | Contribution |
|---|---|---|---|
| « Pas intéressé » | 40 j | −40 × 0,5^(40/180) | **−34,3** |
| Relancé sans réponse | 18 j | −10 × 0,5^(18/30) | **−6,6** |
| Offre d'emploi publiée | 10 j | 8 × 0,5^(10/30) | **+6,3** |

**Blacklist** : `pas_interesse` jusqu'au 16/04/2027 (6 mois après la réponse).
➡️ Score global = 0,4×51 + 0 = **20**. **❄️ Froid** et **exclue de toutes les listes**. Son score continue d'être calculé : à la sortie de blacklist, le « pas intéressé » ne pèsera plus qu'environ −20 (une demi-vie écoulée).

---

### 🏪 5. Pharmacie Nouvelle des Halles (Lille, 59)
Officine ouverte il y a 25 jours, peu de données.

**Fit = 23** (CA inconnu : 10 · 1 pharmacien : 3 · groupement : 0 · département non couvert : 0 · pas d'email valide : 0 · LinkedIn : 5 · téléphone : 5 · qualité 55 % : 0)

**Intent = 40**
| Signal | Âge | Calcul | Contribution |
|---|---|---|---|
| Ouverture d'officine (FINESS) | 25 j | 40 × 0,5^(25/90) | **+33,0** |
| Offre d'emploi (préparateur) | 8 j | 8 × 0,5^(8/30) | **+6,6** |

**Déclencheur prioritaire** : ouverture, actif 60 j.
➡️ Score global = 0,4×23 + 0,6×40 = **33**. **🔥 Chaud** par le déclencheur.
⚠️ Ce cas montre une **limite** : l'officine est chaude, mais nous n'avons pas d'email valide et le département n'est pas couvert. **Proposition** : exiger un Fit minimum (par exemple 30) pour qu'un déclencheur prioritaire s'applique, ou créer une température « 🔥 à enrichir ». En attendant, l'enrichissement de cette officine passe en priorité.

---

## Récapitulatif

| Officine | Fit | Intent | Global | Température | Pourquoi |
|---|---|---|---|---|---|
| 1. Tilleuls | 66 | 40 | 50 | 🔥 | nouveau titulaire (déclencheur) |
| 2. Marché | 69 | 43 | 53 | 🌤 | clôture dans 36 j + clic |
| 3. Gare | 85 | 71 | 77 | 🔥 | simulateur terminé |
| 4. Saint-Jean | 51 | 0 (−34,5) | 20 | ❄️ + exclue | pas intéressé |
| 5. Halles | 23 | 40 | 33 | 🔥 (à discuter) | ouverture récente, données pauvres |

---

## 8. Comment le modèle s'améliore

1. **Chaque score garde son explication** : la fiche officine affiche la liste exacte des contributions ci-dessus.
2. **Chaque modification de réglage crée une nouvelle version**. Avant d'activer, l'outil montre l'impact (« 312 officines changeraient de température »).
3. **Backtest** : une fois quelques mois d'historique accumulés, l'outil mesure pour chaque signal le **lift** : taux de RDV des officines qui ont eu ce signal ÷ taux de RDV moyen. Un lift de 3 veut dire que ce signal triple les chances de RDV.
4. L'écran **Recommandations** propose de nouveaux poids à partir de ces mesures. **Un humain les approuve toujours** : rien n'est modifié automatiquement.

## 9. Santé des groupements (onglet « Santé des groupements »)

Une autre question que le score des officines : **nos groupements partenaires vont-ils bien ?** (détails dans l'ADR 0016).

- Chaque groupement part de **50 points**. Les signaux ajoutent ou retirent des points, chacun avec le chiffre du groupement et une phrase qui explique pourquoi il compte.
- **Dynamique des dons** : le dernier trimestre est comparé au précédent, puis au **groupement médian**. Exemple : si tous les groupements progressent de 39 % à cause de la saison, un groupement qui stagne à −2 % perd 10 points. Une vraie chute (−15 % ou pire) lève une alerte.
- **Activité** : part des pharmacies qui ont donné dans les 90 derniers jours, pharmacies endormies (plus de 6 mois sans don), jamais donné, nouvelles pharmacies.
- **Contrat RFA** : un contrat qui se termine dans moins de 90 jours sans renouvellement lève une alerte.
- **Risques** : trop dépendant de 3 pharmacies, pharmacies mécontentes, factures en retard, pharmacies marquées « A contacter ».
- **Lecture** :
  - 🟢 Sain : 60 et plus ;
  - 🟠 À surveiller : de 40 à 59 ;
  - 🔴 Action commerciale : moins de 40 ou une alerte ;
  - Petit groupement : moins de 3 pharmacies chez nous, pas d'alerte.

