# ADR 0009 — Scénarios « Quand… et si… alors… »

- Statut : accepté (2026-11-27). Étape 1 sur 3 : scénarios. Viendront ensuite l'enrichissement (étape 2) puis le mode Auto (étape 3).
- Contexte lié : ADR 0007 (push lemlist protégé), ADR 0008 (blocages absolus)

## Contexte

Célien veut construire lui-même des automatisations du type : « changement de titulaire + score ≥ 90 → liste → enrichissement → accroche 100 % personnalisée → séquence lemlist ». Il veut aussi pouvoir **choisir le niveau d'autonomie** de chaque scénario.

## Décision

- Un scénario se compose de :
  - une **condition**, écrite avec la même DSL et le même constructeur que les listes et les blacklists ;
  - un **mode** ;
  - une campagne lemlist ;
  - un **plafond par jour** ;
  - un **délai avant de pouvoir retraiter** une officine (90 j par défaut) ;
  - un interrupteur d'activation.
- Chaque scénario a **sa propre liste**. Sa définition reprend la condition, exclut les officines blacklistées et exige un titulaire joignable par email. Les blocages absolus de l'ADR 0008 (séquence simulateur, désinscrits) s'appliquent donc toujours.
- Trois modes :
  - **Fantôme** : enregistre dans le journal ce que le scénario *aurait* fait. Rien d'autre ne change.
  - **Manuel** : alimente la liste du scénario ; un humain enrichit et prépare l'envoi.
  - **Semi-auto** : prépare en plus **un lot « à valider »** (`pending_review`) pour les nouvelles officines, avec le même code que l'écran Envois (`preparePushBatch`, sorti de la route API pour être partagé). Un humain valide le lot, puis le contrôle final des blacklists s'applique avant l'envoi.
- **Aucun scénario ne pousse dans lemlist.** Le mode Auto (envoi sans validation de chaque lot) n'est pas proposé : il demande de modifier la règle §0.5 de `CLAUDE.md`. Ce sera l'étape 3, avec l'accord explicite de Célien.
- Exécution :
  - après chaque synchronisation, une fois les scores et les listes recalculés ;
  - ou à la demande, avec le bouton « Exécuter » (rôles Admin et Growth).
  
  Un verrou consultatif Postgres empêche deux synchronisations simultanées de préparer deux lots identiques. Chaque scénario s'exécute dans un point de sauvegarde : un scénario en erreur ne bloque pas les autres.
- Le **journal** (`scenario_events`) garde une ligne par officine traitée. Il sert aussi de mémoire pour le délai de retraitement. Les événements du mode fantôme et ceux des modes réels sont comptés séparément : passer un scénario de Fantôme à Semi-auto repart de zéro.
- Création, modification, suppression et exécution manuelle sont tracées dans le journal d'audit.

## Conséquences

- Célien peut régler un scénario en Fantôme pendant une semaine avant de lui confier des lots.
- L'étape « Enrichissement » apparaît déjà dans le schéma du scénario. Elle sera branchée à l'étape 2 : agent sur l'API Claude, faits sourcés, budget plafonné, bouton « Enrichir ».
- Les modèles prêts à l'emploi (`SCENARIO_TEMPLATES`) démarrent tous en Fantôme et en pause.
