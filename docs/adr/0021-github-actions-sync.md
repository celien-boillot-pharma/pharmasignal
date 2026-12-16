# ADR 0021 — Synchros planifiées par GitHub Actions (sans worker résident)

Date : 14/12/2026 · Statut : accepté

## Contexte
Le worker (pg-boss, ADR 0017) doit tourner en continu. Faute de serveur, il tournait dans un terminal du Mac de Célien :
il s'arrête à chaque veille, coupure réseau ou fermeture du terminal (arrêt de 4 jours du 10 au 14/12/2026).
Vercel ne peut pas le remplacer : une fonction y est coupée au bout de 300 s, alors que les synchros durent
de 2 à 34 min (moyennes sur 20 jours : HubSpot 13 min, FINESS 14 min, RPPS 10 min, Webflow 2,5 min).

## Décision
- Nouvelle commande `pnpm cli sync:run [clés…] [--snapshot]` : clôt les synchros interrompues, lance les connecteurs
  l'un après l'autre (même `runConnectorSync` que le worker, donc règles, scores et listes recalculés), traite la file
  d'enrichissement et les scénarios Auto (toujours sous leurs budgets et verrous), écrit `system_state.runner`, puis s'arrête.
  Code de sortie 1 si un connecteur échoue, pour que GitHub le signale.
- `.github/workflows/sync.yml` :
  - **7 h** (heure de Paris en hiver) : tous les connecteurs actifs + instantané quotidien des scores ;
  - **10, 12, 14, 16 et 18 h en semaine, 17 h le week-end** : HubSpot (RDV growth, clients), Webflow et lemlist. Mis à jour le 16/12/2026 : avec HubSpot une seule fois par jour, les RDV de la journée manquaient (154 affichés contre 171 dans HubSpot) ;
  - bouton « Run workflow » pour lancer tout ou une liste de connecteurs ;
  - jamais deux passages en même temps ; arrêt forcé au bout de 120 min ;
  - `LEMLIST_DRY_RUN=true` et `AUTO_PUSH_ENABLED=false` imposés : aucun envoi ne part d'un passage planifié.
- Secrets GitHub (ajoutés par Célien) : `DATABASE_URL` (pooler Supabase) et `MASTER_KEY`.
- La page Connecteurs affiche « Synchro GitHub · il y a X » et les connecteurs en échec au dernier passage.

## Conséquences
- Plus de dépendance au Mac. Coût estimé : environ 1 650 min/mois, sous les 2 000 min gratuites d'un compte GitHub Free
  (dépôt privé). À surveiller dans GitHub → Settings → Billing.
- Un signal peut arriver jusqu'à environ 14 h plus tard (au lieu de 4 h au maximum). Les fréquences réglées par connecteur
  dans l'interface ne pilotent plus les passages : c'est le fichier du workflow qui décide.
- Le bouton « Lancer maintenant » de la page Connecteurs dépose une demande que seul le worker résident traite. Sans
  worker, passer par « Run workflow » dans GitHub. À rebrancher plus tard (appel à l'API GitHub).
- Le worker résident reste utilisable (serveur Medigreen, Render…) : il suffira alors de désactiver le workflow.
