# ADR 0016 — Santé des groupements (maintien des partenariats)

- Statut : accepté (2026-11-30). Demande de Célien : savoir pour chaque **groupement partenaire** s'il est sain ou s'il faut une action commerciale, à partir des signaux d'Airtable. Mêmes contraintes que l'ADR 0015 : **nos clients uniquement**, **rien n'est écrit dans Airtable**.

## Décision

- **Sources (lecture seule, `GET` uniquement, champs demandés par identifiant)**, base vivante « Base prod (17 novembre 2025) » :
  - `Groupements` : nom, adhérents, remise, dons de la période contractuelle 2026, commentaire ;
  - `Contrats RFA` : début, fin, taux, reconduction automatique, formule « Renouvelé » (le plus récent par groupement) ;
  - `pharmacies partenaires et donatrices` : lien vers le groupement, statut (« Vendue » exclue), « Usage – Statut », téléphone ;
  - `Dons` : SIREN, date, valeur HT, lien vers le groupement ;
  - satisfaction et factures en retard : reprises des comptes du cross-sell, déjà lus.
- Les lignes de remplissage (« Non défini », « Aucun », « Indépendant »…) ne sont pas des groupements : elles sont ignorées.
- **Score** (`computeGroupementHealth`, fonction pure) : chaque groupement part de **50**, chaque signal ajoute ou retire des points, avec le chiffre du groupement et une phrase qui dit pourquoi c'est important.
  - **Dynamique** : dons des 90 derniers jours contre les 90 précédents, **comparés au groupement médian** et non au total du réseau. Le 30/11/2026, le réseau faisait +55 %, tiré par quelques gros groupements et l'arrivée de nouveaux clients : comparé au total, tous les autres auraient semblé « en chute ». Une hausse n'est jamais une alerte, au plus « progresse moins vite » (−5).
  - **Activité** : part des pharmacies actives sur 90 jours, pharmacies endormies (plus de 6 mois sans don), inscrites qui n'ont jamais donné, nouvelles pharmacies donatrices.
  - **Contrat RFA** : fin dans 90 jours sans renouvellement (−20 et alerte), reconduction automatique (−5), contrat échu (−15 et alerte), contrat renouvelé (+5).
  - **Risques** : concentration (3 pharmacies font 70 % des dons, à partir de 5 pharmacies), mécontents, factures en retard, pharmacies marquées « A contacter ».
- **Paliers** :
  - Sain : 60 et plus ;
  - À surveiller : de 40 à 59 ;
  - Action commerciale : moins de 40, **ou** dès qu'une alerte est levée (chute de plus de 15 %, aucun don depuis 6 mois, contrat à renouveler ou échu) ;
  - Petit groupement : moins de 3 de nos pharmacies. Les tendances n'y veulent rien dire : ces groupements sont listés à part, sans alerte.
- **Potentiel** : nombre d'adhérents pas encore chez Pharmagreen, quand Airtable connaît le nombre d'adhérents.
- **Priorité de la liste** : (100 − score) × √(dons sur 12 mois). Les groupements fragiles **et** importants passent en premier.
- **Suivi** : trois boutons (Contacté, Plan d'action, RAS) et une note, **stockés dans l'outil seulement**. Le détail liste les pharmacies par état (endormies, qui ralentissent, jamais donné, actives) avec leur numéro : celui d'Airtable, sinon celui de l'officine (FINESS) retrouvé par SIREN.
- Mise à jour à la main : bouton, `POST /api/groupements/sync` (Admin ou Growth) ou `pnpm cli clients:sync`, qui fait le cross-sell puis les groupements. Elle prend environ 100 s, car il faut lire les 17 000 dons. L'export CSV est réservé aux Admins et Growth, et tracé dans l'audit.

## Conséquences

- Le « déploiement » (nos pharmacies ÷ adhérents) n'est calculable que si « Nbr de pharmacies adhérentes » est rempli dans Airtable. C'est souvent vide aujourd'hui, et c'est à compléter dans Airtable, par l'équipe.
- L'historique fiable des dons commence en juin 2025 : la comparaison sur 90 jours est solide, celle d'une année sur l'autre pas encore.
- Les seuils sont des réglages de départ, à recalibrer après quelques semaines de retours de l'équipe.
