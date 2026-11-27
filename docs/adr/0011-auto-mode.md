# ADR 0011 — Mode Auto des scénarios (envoi sans validation de chaque lot)

- Statut : accepté (2026-11-27). Étape 3 sur 3. Décision de Célien : pouvoir choisir le niveau d'autonomie de chaque scénario, Auto compris.
- Modifie la règle §0.5 et le point §9.3 de `CLAUDE.md`. Avant, une validation humaine était exigée pour chaque lot ; désormais, la validation humaine d'un **scénario** Auto suffit, sous triple verrou.

## Décision

- **Triple verrou**, tous requis :
  1. la variable serveur `AUTO_PUSH_ENABLED=true` (désactivée par défaut, réglée par la personne qui exploite le serveur) ;
  2. l'**interrupteur général** « Envois automatiques », réservé aux Admins et tracé (`automation.switch`) ;
  3. un scénario **réglé sur Auto par un Admin**. Un utilisateur Growth ne peut ni créer, ni modifier, ni réactiver un scénario Auto, mais il peut toujours le **mettre en pause**.

  Si un verrou est fermé, le lot Auto reste « à valider » : il se comporte comme en semi-auto.
- **Même chemin d'envoi que pour un humain** : `executePush` (extrait de la route API) applique les garde-fous existants. Le lot doit être `approved`, `LEMLIST_DRY_RUN` reste respecté, le lot simulé reste simulé, les blacklists sont revérifiées au dernier moment (par officine et par email), et le plafond par campagne, les doublons et les relances s'appliquent.
- **Contrôles supplémentaires avant la validation automatique** :
  - toute ligne qui a une erreur de validation part dans un **lot séparé « à valider »**, qui n'est jamais validé automatiquement ;
  - si l'enrichissement est activé, une ligne sans accroche enrichie y part aussi. Le lot attend au plus 2 heures la fin des enrichissements.
- **Plafond** : 50 officines par jour au maximum en Auto.
- **Coupe-circuit** : au moins 3 échecs, qui représentent plus de 20 % des envois, mettent le scénario en pause tout seul (`scenario.auto_paused`).
- **Traçabilité** : `push_batches.auto_approved` est à vrai et `approved_by` à null. Le journal d'audit enregistre `push.auto_approve` et `push.auto_execute`. Le journal du scénario enregistre `auto_pushed` et `sent_to_review`. Un badge « auto » apparaît dans Envois.
- **Exécution** : le worker vérifie les lots Auto toutes les minutes.
- **Quota** : les envois simulés ne consomment plus le quota réel de 150 envois par jour et par campagne, et inversement.

## Conséquences

- Recommandation d'usage : régler un scénario en Fantôme, puis le faire tourner en Semi-auto pendant au moins 2 à 3 lots sans correction avant de le passer en Auto.
- La mise en production devra documenter `AUTO_PUSH_ENABLED` dans le RUNBOOK (verrou n°1).
