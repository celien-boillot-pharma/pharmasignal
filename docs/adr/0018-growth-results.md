# ADR 0018 — « Résultats growth » : d'où viennent les RDV apportés par le growth

- Statut : accepté (2026-12-07). Demande de Célien : un écran plus clair que HubSpot, visuel, avec des filtres (pharmacies ou associations, période, canal…) et des vues enregistrées. Il doit montrer d'où viennent les RDV **growth uniquement** (les deux Calendly de Célien : donateurs et associations).

## Décision

- **Source principale : HubSpot**, que les workflows de Pharmagreen alimentent déjà sur chaque contact :
  - `apporteur_rdv` (= `celien`), qui isole le growth ;
  - `segment_rdv` (pharmacie ou association, selon le Calendly utilisé) ;
  - `date_rdv_celien` ;
  - `canal_dacquisition`, calculé à partir des UTM Calendly ;
  - `calendly_utm_*` et `rdv_planifie_par`.
  
  Ces propriétés sont lues pendant la synchro HubSpot existante (même pagination des contacts, aucun appel en plus) et stockées dans `growth_meetings`, une ligne par contact. Le RDV le plus récent l'emporte, car HubSpot ne garde que celui-là.
- **Date de prise** : HubSpot l'enregistre à minuit heure de Paris, c'est-à-dire la veille en UTC. On la conserve comme **jour calendaire de Paris** (fixé à 12:00 UTC), pour qu'un RDV du 1er novembre ne glisse pas en octobre.
- **Deux comptes Calendly** (`calendly` = donateurs, `calendly_asso` = associations) partagent le même adaptateur en lecture seule. Ils apportent le **statut réel** (honoré, absent, annulé, à venir) et la **date du RDV**. Le rapprochement avec HubSpot se fait par email, avec la réservation la plus proche de la date de prise (± 3 jours).
- **lemlist** : `GET /api/v2/campaigns/{id}/stats?startDate&endDate` (vérifié le 07/12/2026) donne les contactés, réponses et RDV marqués par campagne sur la période. Le résultat est gardé 30 min en cache. Il est rapproché des RDV growth par le nom de campagne (UTM `campaign`, normalisé).
- **Attribution** (`packages/shared/src/growth.ts`, fonction pure et testée, utilisée par l'API **et** par la page) :
  - **niveau 1** : la famille, d'après `canal_dacquisition` (site web, outbound, relance email, groupement, réseaux sociaux, non tracké) ;
  - **niveau 2** : le détail, donné par des **règles ordonnées et modifiables à l'écran** (« Libellés »), par exemple : simulateur + medium `inbound` → « Lead simulateur rappelé » avec le badge APPEL ;
  - **badge APPEL** : posé par une règle, ou quand « RDV planifié par » est rempli, ou quand la campagne contient « appel » ;
  - chaque RDV garde sa **preuve** (le canal et les UTM). On peut aussi corriger un RDV à la main : la correction est tracée et survit aux synchros.
- **Écran** :
  - phrase titre calculée automatiquement ;
  - indicateurs (RDV, taux de présence, après appel, devenus clients, non trackés), avec écart par rapport à la période précédente ;
  - camembert et barres par semaine ;
  - **diagramme de flux** dessiné en SVG (total → canal → détail) ;
  - campagnes lemlist et liste des RDV.
  
  La période est chargée une fois, et tous les filtres s'appliquent dans le navigateur avec les mêmes fonctions pures que le serveur.
- **Vues enregistrées** (`growth_views`) : un nom et des filtres, personnelles ou partagées, avec une vue par défaut. Seul l'auteur (ou un admin) peut les modifier ou les supprimer.
- **Rien n'est écrit dans HubSpot, Calendly ou lemlist.** Les règles, les corrections et les vues restent dans l'outil, et toute modification passe par l'audit.

## Conséquences

- Un contact qui reprend plusieurs RDV ne compte qu'une fois : c'est la limite de HubSpot, documentée. Calendly peut compléter plus tard si besoin.
- La qualité du détail dépend des UTM des liens Calendly. Les RDV « Non trackés » sont affichés en clair, pour être corrigés ou pour faire évoluer les liens.
- Fraîcheur : HubSpot toutes les 4 h, Calendly toutes les 5 min (via le worker), lemlist à la demande.
