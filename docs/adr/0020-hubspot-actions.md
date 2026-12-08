# ADR 0020 — « Envoyer vers HubSpot » : tâches et notes depuis une sélection

- Statut : accepté (08/12/2026, demandé par Laurent via Célien)
- Contexte : l'équipe travaille dans HubSpot. L'outil trouve les bons clients (cross-sell Exp-Easy), mais il fallait
  recopier à la main. Jusqu'ici l'outil ne faisait que **lire** HubSpot (§1 : « n'y écrit qu'en option, derrière un flag »).

## Décision
- Depuis la page Cross-sell, on coche jusqu'à **200 clients**, puis **« Envoyer vers HubSpot »** : une **tâche**
  (Appeler / Email / À faire, échéance à 9 h, priorité, personne assignée parmi les utilisateurs HubSpot) ou une **note**.
  Titre et texte sont des modèles avec variables (`{{nom}}`, `{{angle}}`, `{{pourquoi}}`…).
- Parcours imposé : réglages → **aperçu** (retrouvés dans HubSpot, introuvables, bloqués, déjà envoyés) → envoi confirmé
  → résultat ligne par ligne.
- **L'outil ajoute seulement** des tâches et des notes : aucune mise à jour ni suppression d'un objet HubSpot.
- **Garde-fous** :
  - `HUBSPOT_WRITE_DRY_RUN` doit valoir `false` (variable serveur), sinon l'envoi est **simulé** et tracé, sans aucun appel d'écriture ; le client d'écriture revérifie ce flag ;
  - réservé aux rôles Admin et Growth, et à ceux qui voient la page Cross-sell (ADR 0019) ;
  - pas de doublon : même action (type + type de tâche) sur la même fiche → ignorée pendant 14 jours ;
  - clients exclus du cross-sell et blacklists `procedure_collective` / `manuel` → ignorés, avec la raison ;
  - chaque envoi est enregistré (`hubspot_action_batches`, `hubspot_action_items` avec l'id HubSpot créé) et dans `audit_log`.
- Rattachement : entreprise HubSpot de l'officine (`organizations.hubspot_company_id`) et contact HubSpot connu par
  l'email. Ni l'un ni l'autre → « introuvable », rien n'est envoyé.
- Le client d'écriture est isolé (`@pg/connectors/hubspot-write`), hors du registre des connecteurs (lecture seule).

## Conséquences
- La clé de service HubSpot doit recevoir les droits d'écriture des tâches et des notes, et `crm.objects.owners.read`.
- Réponse 207 (lot créé en partie) : HubSpot ne dit pas quelle ligne a échoué ; l'outil marque le lot en échec avec le
  message et demande de vérifier dans HubSpot avant de relancer, plutôt que de supposer.
- Phase 2 envisagée : mise à jour de propriétés en liste blanche, ajout à une liste statique, et le même bouton sur
  Officines, Listes, Groupements et Signaux.
