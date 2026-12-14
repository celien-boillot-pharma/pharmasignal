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
- La clé de service HubSpot doit recevoir `crm.objects.contacts.write` (création des tâches et des notes, selon la doc HubSpot) et `crm.objects.owners.read`.
- **Fiabilité (révision du 14/12/2026)** : la doc HubSpot ne garantit ni l'ordre des résultats d'un `batch/create` ni à
  quelle ligne correspond une erreur 207. L'outil crée donc **une tâche ou une note par appel** (environ 8 par seconde, sous
  la limite de 100 requêtes par 10 s) : chaque ligne a son propre id ou sa propre erreur. 200 lignes prennent environ 30 s.
  - Avant tout appel, sous un verrou Postgres (`pg_advisory_xact_lock`), les lignes sont enregistrées en `pending` et les
    doublons revérifiés : un double clic ou deux personnes en même temps ne créent la tâche qu'une fois.
  - Chaque résultat est enregistré dès qu'il arrive : `sent`, `failed` (HubSpot a refusé, rien n'a été créé, on peut
    relancer) ou `unknown` (délai dépassé, réseau, erreur 5xx : la tâche existe peut-être).
  - Une 429 est réessayée 3 fois au maximum (1 s, 2 s, 4 s + aléa). Les cas `unknown` ne sont **jamais** réessayés.
  - `pending` (envoi interrompu) et `unknown` bloquent l'envoi de la même action pendant 14 jours, comme `sent`, avec un
    message « vérifiez dans HubSpot ».
  - Délai maximal de 20 s par appel, liste des propriétaires comprise.
- Phase 2 envisagée : mise à jour de propriétés en liste blanche, ajout à une liste statique, et le même bouton sur
  Officines, Listes, Groupements et Signaux.
