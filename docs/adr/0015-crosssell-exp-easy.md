# ADR 0015 — Cross-sell Exp-Easy (mission Laurent)

- Statut : accepté (2026-12-01). Demande de Célien : classer **nos clients** selon leur probabilité d'acheter Exp-Easy (exp-easy.fr : gestion des périmés en officine, 289 € HT/an, 10 jours d'essai ; son tableau de bord propose notamment le don à des associations). Contraintes : **uniquement nos clients**, et **ne rien changer dans Airtable**.

## Décision

- **Univers** : la table Airtable « pharmacies partenaires et donatrices » de la base vivante « Base prod (17 novembre 2025) » (`crosssellBaseId`). Aucune autre officine n'est lue comme cible. Les pharmacies au statut « Vendue » sont exclues.
- **Lecture seule** : uniquement des requêtes `GET` sur cinq tables (clients, Dons, Satisfaction, Facturation, Traitement fiscal), avec le seul droit `data.records:read`. Les champs sont demandés **par identifiant**, donc un renommage de colonne ne casse rien. Un test vérifie qu'aucune autre méthode que `GET` n'est envoyée.
- **Score** (`computeCrossSell`, fonction pure, chaque point expliqué), de 0 à 100 :
  - *Douleur « périmés »* : volume de produits donnés sur 12 mois, valeur des dons rapportée au CA, dons concentrés avant la clôture (inventaire « en rush »), hausse de la valeur sur un an, diversité des catégories ;
  - *Relation* : don récent, ancienneté, VIP, visites et appels, sensibilité anti-gaspi, satisfaction positive ;
  - *Bon moment* : nouveau titulaire (signaux BODACC, RPPS et registre de l'outil), taille de l'équipe (RPPS), CA, clôture dans 30 à 100 jours, outils numériques, partenaire sans don (angle de relance) ;
  - *Pénalités* : satisfaction négative, factures en retard ou relancées, aucun don depuis plus d'un an.
- Paliers : Prioritaire (55 et plus), À travailler (30 et plus), Plus tard, Exclu. Chaque client reçoit aussi un **angle d'appel**.
- **Suivi de Laurent** (à appeler, appelé, RDV, essai, client Exp-Easy, pas intéressé, plus une note) : stocké **dans l'outil seulement**. « Client Exp-Easy » et « Pas intéressé » excluent le client ; son score reste visible.
- Onglet « Cross-sell Exp-Easy » (section « Nos clients »). La mise à jour se lance à la main, avec le bouton ou `POST /api/crosssell/sync`. L'export CSV, réservé aux Admins et Growth, est tracé dans l'audit.

## Conséquences

- La satisfaction n'est utilisable que si le champ « Statut satisfaction » est rempli : il est vide aujourd'hui. Une classification des notes d'appel par Claude est possible plus tard.
- Si la base vivante change encore, il suffit de modifier `crosssellBaseId`.
