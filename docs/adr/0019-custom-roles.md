# ADR 0019 — Rôles personnalisés et pages visibles

- Statut : accepté (08/12/2026, demandé par Célien)
- Contexte : les 3 rôles fixes (Admin, Growth, Lecture) disaient ce qu'une personne peut **faire**, pas ce qu'elle
  **voit**. Exemple : masquer « Cross-sell Exp-Easy » à une Growth sans lui retirer le reste.

## Décision
- Un **rôle** (`app_roles`) = un **niveau** (`admin` / `growth` / `reader`, qui reste la base du RBAC de chaque route)
  + la liste des **pages visibles** (`APP_PAGES` dans `packages/shared/src/roles.ts`).
- Les 3 rôles d'origine deviennent des **rôles de base** : modifiables (pages, nom), jamais supprimés, niveau figé.
  Les utilisateurs existants y sont rattachés par la migration 0014.
- Chaque utilisateur a un rôle (`users.role_id`) et des **exceptions** (`users.hidden_pages`) : pages masquées pour lui
  seul, en plus du rôle. `users.role` garde une copie du niveau du rôle (aucune route existante n'a changé).
- Un **admin voit toujours tout** et on ne peut pas retirer ses propres droits admin ni laisser l'outil sans admin actif.
- **Contrôle côté serveur** : le hook d'auth recalcule les pages visibles à chaque requête et refuse (`403 page_hidden`)
  les préfixes d'API **propres** à une page masquée (`/api/crosssell`, `/api/groupements`, `/api/growth`…). Une
  modification prend effet immédiatement, sans déconnexion.
- Les données **partagées** entre plusieurs pages (officines, blacklists, listes) restent lisibles : masquer ces pages
  les retire seulement du menu. Le tableau de bord, les fiches officines et l'administration ne sont pas configurables.
- Côté interface : menu, raccourcis `g …`, barre ⌘K et contenu de la page filtrés ; écran « Rôles » et bouton « Accès »
  par utilisateur dans Administration ; chaque changement est tracé dans `audit_log` (`role.*`, `user.update`).

## Conséquences
- Ajouter une page = l'ajouter dans `APP_PAGES` (clé, chemin, préfixes d'API propres) ; elle est visible par défaut
  pour les utilisateurs sans rôle personnalisé, et doit être cochée dans les rôles existants qui doivent la voir.
- Masquer « Envois » bloque aussi « Préparer un envoi » depuis une liste (même API).
- Un SSO futur pourra attribuer `role_id` à la connexion sans toucher au reste.
