# ADR 0008 — Séquence de relance du simulateur et rendez-vous Calendly

- Statut : accepté (2026-11-27)
- Contexte lié : ADR 0006 (connecteurs en lecture seule), ADR 0007 (signaux inbound, push lemlist)

## Contexte

Après le simulateur, Brevo envoie une relance de 3 emails (automation n°5 : +10 min, +2 j, +5 j). Beaucoup de pharmaciens prennent RDV pendant cette séquence. Deux exigences de Célien :

1. **Pendant la séquence, aucun email ni séquence ne doit partir d'ailleurs**, sans exception. À la fin, l'outil doit le dire pour qu'un commercial rappelle.
2. Voir en continu les nouveaux RDV Calendly : qui a pris quel RDV, presque en temps réel.

## Décision

**Séquence simulateur**
- Nouvelle blacklist `sequence_simulateur` (portée email). Webflow (soumission) et Brevo (entrée dans la liste 30) écrivent la même entrée (`externalRef = simulator-sequence:<email>:<jour>`), dédoublonnée entre les deux sources. Durée : `sequenceDays` (8 j par défaut = 7 j 10 min + 1 j de marge).
- C'est un **blocage absolu** (`HARD_BLOCK_LISTS`, avec `optout`). Il s'applique :
  - à la préparation d'un lot, par officine **et** par email ;
  - quand quelqu'un tente de ré-inclure le contact à la main (refusé avec une erreur 409) ;
  - au contrôle final juste avant chaque push lemlist.
  
  L'option « ignorer les blacklists » d'une liste ne le contourne pas, puisque le contrôle se fait au moment du push.
- `closeSimulatorSequences` tourne après chaque synchronisation :
  - séquence finie sans RDV (pendant ou après) → signal `simulator_sequence_ended` (« Relance simulateur terminée sans RDV », 0 point, informatif) et liste toute faite « Fin de relance simulateur → à rappeler » ;
  - RDV pris → aucun signal.
- Après la séquence, le lead **reste inbound** : il est exclu de lemlist par `inbound_actif` (30 j) et doit être rappelé, conformément à la règle CRM.

**Calendly**
- Connecteur en lecture seule, relu toutes les 5 minutes. Le webhook signé (`/api/webhooks/calendly`, HMAC sur le corps brut) ne fait que déclencher cette même relecture : un seul chemin de code, idempotent, et aucune donnée de la charge utile n'est utilisée.
- Nouvelle table `meetings` : une ligne par invité Calendly. Rattachement à l'officine par email, puis par téléphone (9 derniers chiffres, ignoré si ambigu). Sinon, la réservation passe en revue d'identité avec le nom de pharmacie saisi. Valider la revue rattache aussi les RDV et les entrées de blacklist connus par cet email.
- `rdv_planifie` est reconstruite à partir de `meetings` : RDV actif → gel jusqu'à la date + 30 j ; annulé → retiré.
- Signaux :
  - `meeting_booked` : 0 point ;
  - `meeting_canceled` : 20 points, demi-vie 14 j. Pas de signal si le RDV est reprogrammé ;
  - `meeting_no_show` : 15 points, demi-vie 14 j.
  
  Ce sont des propositions, modifiables dans Scoring. Au démarrage, ils sont ajoutés à la configuration active sous forme d'une **nouvelle version**, tracée dans l'audit. Les poids existants ne changent pas.
- Canal d'un RDV, selon les règles CRM : simulateur > formulaire du site > séquence lemlist ou `utm_source=lemlist` > autre UTM > direct. Le badge « pendant la relance » indique un RDV pris pendant la séquence Brevo.
- Écran « Rendez-vous » (rafraîchi toutes les 30 s) et encart « Derniers rendez-vous » dans le tableau de bord.

## Conséquences

- L'API publique de Brevo ne donne pas la position d'un contact dans une automation : la durée est estimée. Si l'automation change, il faut ajuster `sequenceDays`.
- Le plus sûr reste d'ajouter, **côté Brevo**, une condition de sortie « RDV pris » à l'automation. L'outil ne le fait pas, puisqu'il ne fait que lire.
- Le webhook exige une URL publique HTTPS : il ne sera actif qu'en production. D'ici là, la relecture toutes les 5 minutes suffit.
- Une synchro Calendly qui ne change rien ne relance ni le scoring ni les listes, pour ne pas recalculer 24 000 officines toutes les 5 minutes.
