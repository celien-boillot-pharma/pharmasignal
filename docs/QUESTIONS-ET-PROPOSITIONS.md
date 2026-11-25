# Phase 0 — Questions pour Célien et propositions

> Les questions sont classées par urgence. 🔴 = bloque la phase 1 ou 2. 🟠 = bloque une phase ultérieure. 🟢 = peut attendre.

---

## 0. Décisions et réponses (25/11/2026)

| # | Sujet | Réponse de Célien | Conséquence |
|---|---|---|---|
| D1 | Serveur Medigreen | Inconnu pour l'instant ; **on reste en local** | Phase 1 : Docker Compose **sur le poste local** (dev + démo). Le déploiement serveur devient une tâche ultérieure, sans bloquer. Caddy en `localhost` (TLS interne). |
| D2 | Dépôt Git | Célien l'envoie plus tard | `git init` local en attendant ; ajout du remote à réception. |
| D3 | Information RGPD (art. 14) | **Gérée dans les séquences lemlist** | Pas de bloc d'information généré par l'outil. Contrôle proposé (optionnel) : avertissement si la campagne lemlist cible n'a pas de lien de désinscription. |
| D4 | Plan HubSpot | Abonnement le plus élevé | Rate limits Enterprise (190 req/10 s, 1 M/jour). L'Events API (visites de pages) devrait être accessible : à confirmer à l'implémentation. |
| D5 | Plan lemlist | Plan le plus élevé | API, Watch Lists et Signal Agents disponibles. |
| D6 | Comptes INPI, INSEE, Annuaire Santé | « Quand ce sera opérationnel » | Connecteurs **mockés** derrière l'interface jusqu'à la création des comptes. Les sources sans compte (FINESS, Recherche d'entreprises, BODACC, extractions RPPS en libre accès) sont branchées en réel dès la phase 2. |
| D7 | Groupements, départements, définition client | « HubSpot en lecture, tu as » ; appartenance aux groupements : « Airtable ». Lus le 25/11 (agrégats et schémas uniquement, **lecture seule**) | Voir D7-bis et D7-ter. **Règle : l'outil reste en lecture seule sur Airtable** (PAT limité à `data.records:read` et `schema.bases:read`). |
| D8 | Leads inbound du simulateur | **Exclus des pushes lemlist.** Simulateur et Brevo connectés pour tout suivre | Blacklist dynamique `inbound_actif` (simulateur ou formulaire < N jours, sans RDV) ; signaux simulateur et Brevo dans le score ; routage vers une action commerciale, pas vers lemlist. |
| D9 | — | (point 9 laissé vide) | À compléter. |

### D7-bis. Ce que contient déjà HubSpot (lecture du 25/11/2026)
- **Univers des officines déjà présent** : 20 141 entreprises avec `finess_geographique`, 20 174 avec `siret`, et `finess__juridique`. HubSpot couvre donc déjà environ tout le FINESS. **Conséquence majeure** : le rapprochement HubSpot ↔ FINESS se fait par **FINESS exact** dans presque tous les cas. La file de revue d'identité au démarrage sera petite.
- **`type_de_structure`** n'est renseigné que sur environ 2 250 entreprises : il ne peut pas servir de filtre. On filtre par la présence du FINESS.
- **Définition « client »** :
  - **client actif** = `lifecyclestage = customer` (2 872 entreprises), cohérent avec les transactions du pipeline « Pharmacies » au stade **« Client actif »** (2 871) ;
  - **ex-client** = stade de transaction **« Client perdu »** (375) et/ou lifecycle **« Perdu »** (221). Les deux chiffres diffèrent : **à trancher** ;
  - le stade « **Client Concurrence** » existe sans transaction associée pour l'instant : proposition, blacklist `concurrent` à durée limitée (ex. 12 mois).
- **Blacklist « en cours » côté commercial** : des transactions sont aux stades « 1er RDV planifié », « RDV réalisé », « RDV MEP planifié » et « Module installé ». Ces officines sont exclues des pushes (`rdv_planifie` / `en_cours_commercial`).
- **Groupements partenaires** : 54 transactions au stade « Contrat signé » dans le pipeline « Groupements ». Elles servent de seed à la liste des groupements partenaires. **En revanche, l'appartenance d'une officine à un groupement n'est pas renseignée** (`enseigne_ou_reseau_dappartenance` est vide sur toutes les officines). **Question ouverte** : où est cette information (Airtable, fichiers des groupements, association HubSpot entreprise ↔ groupement) ?
- **Départements couverts** : la propriété `departement` existe, mais la **liste des départements couverts** par le réseau logistique n'est pas dans HubSpot. **Question ouverte.**
- **Propriétés utiles pour le scoring** :
  - `temperature_du_pharmacien` : température saisie à la main par les commerciaux, en 4 valeurs ; on la lit comme signal humain et on l'affiche à côté de la nôtre ;
  - `montant_total_de_don` (Fit, clients et ex-clients) ;
  - `lgo` (logiciel de gestion d'officine), Fit potentiel si une intégration LGO compte ;
  - `confrere_recommande_nom_coordonnees` : **source de signal « recommandation »**, très forte (proposition S13).
- Pipelines « Grands Comptes » et « Association » : hors périmètre pharmacies, mais l'outil les lira pour éviter de démarcher un grand compte en négociation.

### D7-ter. Ce que contient Airtable (lecture du 25/11/2026, **lecture seule, aucune modification**)
Six bases accessibles. Trois sont utiles pour l'outil.

**1. Base « PROSPECTION – Blacklist officines » : une blacklist déjà construite, la pièce la plus importante.**
- Table **Officines**, indexée par **FINESS géographique** (avec FINESS juridique, SIREN, téléphone E.164, email), plus les tables **Correspondances sources**, **À vérifier** et **Journal**. La règle est « ne jamais supprimer : un retrait passe par le Journal ». C'est exactement le modèle prévu (`suppression_entries` + `audit_log` + file de revue).
- Environ **11 550 officines**, soit **≈ 57 % du marché** :

  | Motif | Exclue | À vérifier |
  |---|---|---|
  | En cours | 4 664 | 241 |
  | Client | 3 030 | 194 |
  | Portefeuille Pharmacall | 1 949 | 116 |
  | Refus / perdu | 947 | 39 |
  | Contactée sans réponse | 215 | 3 |
  | À vérifier | — | 148 |

- Sources rapprochées : Pharmacall (9 628 fiches), HubSpot (5 999), Airtable Liste Noms (748), Airtable clients (690), Airtable délégués (252).
- Anomalies vues : une ligne d'en-tête importée comme donnée (« Statut / Motif principal ») et une ligne vide.
- **Conséquences** :
  - cette base devient la **source initiale (seed) des blacklists**, importée en phase 5 ;
  - ses motifs correspondent à nos listes : Client → `clients_actifs`, Refus / perdu → `pas_interesse` ou `ex_clients`, En cours → `en_cours_commercial`, Contactée sans réponse → signal de fatigue avec TTL, et **Portefeuille Pharmacall → nouvelle liste `pharmacall`** ;
  - les « À vérifier » restent exclus, comme le prévoit déjà la base ;
  - **le marché adressable en outbound fait ≈ 9 000 officines**, pas 20 000. C'est à prendre en compte pour les plafonds d'envoi et la fatigue.

**2. Base « Base prod »** (19 tables, cœur métier : clients, dons, collecte, fiscal, associations).
- **pharmacies partenaires et donatrices** (≈ 690 lignes) : clients et donateurs. On y trouve SIREN, date de clôture (champ date), date de cession, dates du premier et du dernier don, nombre et montant des dons, logiciel, statut et groupement (renseigné sur ≈ 150 lignes, soit 22 %). C'est la source de la blacklist clients et de signaux d'usage (dernier don ancien → risque de churn, hors périmètre outbound).
- **Liste Noms** (≈ 20 800 lignes) : univers des officines avec les notes terrain. Mais les champs sont très peu remplis : groupement ≈ 57, date de clôture ≈ 520 (formats hétérogènes : « 30/9 », « 30/09 », « 31/03/2026 »…), CA ≈ 330 (texte libre : « 2,5M€ », « Probablement > 2M », un email…). **Pas de FINESS** dans cette table : le rapprochement se fait par SIREN ou par nom et adresse.
- **Groupement** : nom, RFA, nombre de pharmacies adhérentes. C'est un référentiel des groupements, sans liste des adhérents.
- **DB delegues** : délégués, avec un groupement.

**3. Base « Liens UTM »** : source pour le signal « clic UTM groupement » (à explorer en phase 5).

**Conclusion sur les groupements** : **l'appartenance d'une officine à un groupement n'existe nulle part de façon fiable** (≈ 200 officines au total, libellés incohérents : « Synaps » et « Synaps Pharma », « GIPHAR » et « Giphar », « Pharmacorp ? »).
- **Proposition** : demander aux **54 groupements sous contrat** leur liste d'adhérents (FINESS ou SIRET), à importer en CSV dans l'outil. Une table `groupements` avec des alias normalisera les libellés.
- En attendant, le critère Fit « groupement partenaire » ne vaut que pour les officines connues. Le clic UTM d'un groupement sert d'indice.

**Nouvelle source à documenter** : **Pharmacall**, qui a 9 628 fiches dans la blacklist. Qu'est-ce que c'est (prestataire de télévente ?), et a-t-il un export ou une API ?

---

## A. Questions pour Célien

### 🔴 Infrastructure et projet
1. **Serveur Medigreen** : OS et version, CPU/RAM/disque, Docker et Docker Compose installés ? Accès SSH pour le déploiement (clé dédiée) ? Autres services déjà présents sur la machine ?
2. **Réseau et DSI** : ports 80/443 ouvrables vers l'extérieur ? Proxy sortant ou filtrage (les connecteurs appellent des API externes) ? Les webhooks entrants HubSpot, lemlist, Calendly et Brevo doivent pouvoir atteindre le serveur.
3. **Domaine** : quel sous-domaine (ex. `signals.pharmagreen.fr`) ? Qui gère le DNS ? Un sous-domaine séparé pour n8n, ou n8n non exposé ?
4. **SMTP** pour les alertes et la réinitialisation de mot de passe : quel serveur, ou passe-t-on par Brevo transactionnel ?
5. **Dépôt Git** : GitHub (organisation Medigreen ou compte perso) ? Pour l'instant, les fichiers sont dans un dossier temporaire de session : il faut choisir un emplacement définitif.
6. **Sauvegardes** : où stocker les dumps chiffrés hors du serveur (S3, NAS, autre) ?
7. **`PROMPTS-PHASES.md`** : le découpage de `ROADMAP.md` lui correspond-il ? Sinon, envoie-le et j'aligne.

### 🔴 Données et RGPD
8. **DPO / RGPD** : le traitement (titulaires issus du RPPS et du BODACC, enrichissement, envoi au LLM) a-t-il été validé par le DPO du groupe ? Faut-il une analyse de risque ou une inscription au registre des traitements ?
   - Mention d'information de l'article 14 : faut-il l'ajouter dans le premier email ? (Voir la proposition R1 plus bas.)
9. **Périmètre géographique** : France métropolitaine seulement, ou DROM aussi ? Inclut-on les **antennes d'officine** (FINESS 641) ?
10. **Comptes publics** :
    - As-tu déjà un compte **INPI** (data.inpi.fr), une clé **INSEE**, un accès **Pappers** ? Sinon, je te liste les inscriptions à faire (gratuites, sauf Pappers).
    - Fraîcheur visée : quotidienne ou mensuelle ?

### 🟠 CRM et outils
11. **HubSpot** :
    - Quel abonnement (Free, Starter, Pro, Enterprise ; Marketing Hub et/ou Sales Hub) ?
    - As-tu déjà une **private app** ? (La création de nouvelles private apps est fermée depuis le 26/10/2026 ; sinon il faut une app de projet créée avec la CLI HubSpot.)
12. **HubSpot, définition d'un « client »** : quelle propriété ou quel stade le détermine (lifecycle stage, propriété custom, transaction gagnée, pipeline précis) ? Et un « ex-client » ? Et « pas intéressé » ?
13. **HubSpot, visites et simulateur** :
    - Le code de suivi est-il installé sur pharmagreen.fr, avec la bannière de consentement ?
    - Comment le simulateur remonte-t-il dans HubSpot (formulaire HubSpot, propriété, événement) ? Le **montant simulé** est-il stocké ?
14. **Airtable** :
    - Quelle(s) base(s), table(s) et vue(s) contiennent les clients ? Quel champ identifie l'officine (FINESS, SIRET, nom) ?
    - Quel plan Airtable ? En Free, le quota est de 1 000 appels par mois.
15. **lemlist** :
    - Quel plan ? L'API est-elle active ?
    - Quelles Watch Lists ou Signal Agents sont configurés, et avec quel quota de signaux ?
    - Le compte qui crée la clé API a-t-il les droits sur toutes les campagnes ?
    - Comment les tags « RENDEZ VOUS » et « Interested » sont-ils posés (label d'inbox, statut de lead) ?
16. **Brevo** :
    - Quel plan ?
    - La séquence de relance du simulateur est-elle une **automation** ou des campagnes ? Les événements d'automation sont moins bien exposés par l'API.
17. **Calendly** : quel plan ? Compte d'organisation avec plusieurs membres ? (Le rôle admin est requis pour un webhook au niveau de l'organisation.)
18. **Enrichissement** : quels comptes existent déjà ?
    - Dropcontact : palier de crédits, DPA signé ?
    - Kaspr : plan, accès API demandé ?
    - Autres fournisseurs ?
    - Quel budget mensuel par fournisseur ?
19. **Phantombuster** : veut-on vraiment l'utiliser ? Il y a un risque réel de restriction du compte LinkedIn utilisé. Si oui, avec quel compte, et le risque est-il accepté par écrit ?
20. **France Travail** : acceptes-tu de faire la demande d'accès à l'API Offres d'emploi ? Elle n'est plus en libre-service.
21. **Google Places** : ses CGU interdisent l'affichage sur notre carte et le stockage du statut. Option a : l'abandonner (recommandé). Option b : une vérification à la demande dans la fiche, pour un budget d'environ 10-30 €/mois.

### 🟠 Métier et scoring
22. **Contexte business** : le paragraphe §1 de `CLAUDE.md` est-il exact ? En particulier, quelles catégories de produits sont concernées par la réglementation du 16/11/2026 ? C'est important pour la personnalisation.
23. **Groupements partenaires** : liste exacte, et existe-t-il une source qui dit quelle officine appartient à quel groupement ? Le FINESS ne le contient pas.
24. **Départements couverts** par le réseau logistique et associatif : quelle liste ?
25. **Seuils de CA** (1 M€ / 2 M€) et nombre de pharmaciens : ces paliers te semblent-ils discriminants pour Pharmagreen ?
26. **Inbound** : un lead chaud venu du simulateur doit-il être **exclu des pushes lemlist** (il reste inbound) et routé vers un appel commercial ? C'est ma recommandation.
27. **Déclencheurs prioritaires** : exige-t-on un Fit minimum (ex. 30) pour qu'un hard trigger rende une officine chaude ? Voir l'exemple 5 de `SCORING.md`.
28. **Plafonds d'envoi** : combien de leads par jour et par campagne ? Combien de boîtes d'envoi lemlist sont chauffées ?
29. **KPIs et A/B** : comment taguer les campagnes « outil » et « classiques » dans lemlist et HubSpot ? Quel est l'historique de RDV disponible pour le backtest (depuis quand) ?

### 🟢 Interface et personnalisation
30. **Charte** : logo (SVG), couleurs (hex), police éventuelle.
31. **Few-shots** : 5 à 10 emails lemlist qui ont bien marché (taux de réponse ou de RDV), et 2 ou 3 qui ont mal marché.
32. **Mots et promesses interdits** : par exemple, ne jamais promettre un montant de réduction d'impôt, et ne pas écrire « gratuit » si ce n'est pas le cas.
33. **Utilisateurs** : qui aura un compte, et avec quel rôle ? Les commerciaux ont-ils besoin de l'export ?

---

## B. Propositions d'amélioration

### B1. Signaux supplémentaires

| # | Signal | Source | Pourquoi | Effort |
|---|---|---|---|---|
| S1 | **Holding multi-officines** : un même SIREN dirigeant ou une même SPFPL détient plusieurs officines | RNE (dirigeants, participations), BODACC (acquéreur) | Un seul décideur pour N officines : le score se calcule au niveau du groupe, et une signature vaut plusieurs comptes | Moyen |
| S2 | **Dépôt des comptes** (BODACC) | BODACC | Donne la date de clôture réelle et indique que des comptes frais sont disponibles. C'est un bon moment pour parler du résultat fiscal | Faible |
| S3 | **Comptes confidentiels** (Fit neutre, information) | INPI `codeConfidentialite` | Distinguer « CA inconnu par absence de données » de « CA volontairement masqué » | Faible |
| S4 | **Nouvel adjoint / départ d'adjoint** | Diff RPPS | Croissance ou réorganisation de l'équipe | Faible (déjà dans le diff) |
| S5 | **Titulaire installé depuis longtemps** (préparation de cession) | RPPS (date d'inscription, à vérifier) | Une cession à venir signale aussi une officine qui « fait le ménage » dans ses stocks. À vérifier : la disponibilité de la date dans l'extraction | Faible, si le champ existe |
| S6 | **Effet réseau** : un ou plusieurs clients Pharmagreen dans la même commune, le même groupement ou la même holding | Interne | La preuve sociale est très forte entre pharmaciens. Signal Fit, et variable de personnalisation (« 3 officines de votre groupement… ») | Faible |
| S7 | **Lookalike clients** : similarité avec le profil des clients actuels (taille, zone, groupement) | Interne | Fit appris sur la réalité plutôt que sur des hypothèses ; à brancher sur le backtest | Moyen (phase 9) |
| S8 | **Montant simulé élevé** | Simulateur | Points proportionnels au potentiel déclaré | Faible |
| S9 | **Ex-client avec nouveau signal** (ex. nouveau titulaire chez un ex-client) | Interne + RPPS/BODACC | Le nouveau titulaire n'est pas celui qui avait arrêté : on peut sortir de la blacklist `ex_clients` plus tôt | Faible |
| S10 | **Changement d'enseigne ou de nom commercial** | SIRENE (enseigne), FINESS | Souvent lié à un changement de groupement ou de propriétaire | Faible |
| S11 | **Signaux de calendrier** : inventaire annuel, fin de trimestre, rentrée de septembre | Interne | Moments où les invendus deviennent visibles. À calibrer avec ton expérience terrain | Faible |
| S13 | **Recommandation par un confrère client** (propriété HubSpot `confrere_recommande_nom_coordonnees`) | HubSpot | Le signal le plus fort possible : hard trigger et variable d'accroche (« recommandé par… », si le client l'accepte) | Faible |
| S14 | **Lien entre officines et groupements partenaires** dès que la source d'appartenance est connue | À déterminer | Fit +15 aujourd'hui impossible à calculer | Dépend de la source |
| S12 | **Engagement sur un post Pharmagreen par un salarié** (adjoint, préparateur), pas le titulaire | lemlist Watch Lists | Un influenceur interne : on attribue le signal au compte et on cible le titulaire | Faible |

### B2. Simplifications

1. **Écarter Google Places** de la v1 : CGU incompatibles, coût non négligeable. SIRENE, FINESS et BODACC donnent déjà ouverture, fermeture et transfert.
2. **Un seul canal LinkedIn** : lemlist Watch Lists, dont l'API est vérifiée. Phantombuster seulement si un besoin précis n'est pas couvert.
3. **Carte** : niveau département et points en v1 ; le niveau commune plus tard.
4. **Personnalisation progressive** : en v1, variables issues des templates et des signaux (déterministes, sans risque) plus un **icebreaker** LLM. L'**accroche** LLM vient ensuite, quand on aura des few-shots calibrés.
5. **Score global** `0,4 × Fit + 0,6 × Intent`, uniquement pour le tri. La décision reste la température.
6. **Familles de signaux** : un même événement vu par trois sources compte une seule fois (voir `SCORING.md`). Cela simplifie la calibration et évite les doubles comptages.
7. **Node 22 LTS** au lieu de Node 20, en fin de vie depuis avril 2026 (voir ADR 0001).

### B3. Risques

| # | Risque | Mitigation proposée |
|---|---|---|
| R1 | **RGPD, article 14** : les données ne sont pas collectées auprès de la personne (RPPS, BODACC, enrichissement), donc il faut l'informer au plus tard au premier contact | Paragraphe d'information et lien de désinscription dans chaque premier email, avec la source de la donnée. Validation par le DPO |
| R2 | **Données personnelles envoyées au LLM** | Ne jamais envoyer email ni téléphone au LLM, seulement le prénom, l'officine et l'evidence. Vérifier les conditions de traitement des données de l'API Anthropic (pas d'entraînement sur les données de l'API) |
| R3 | **Webhooks non signés** (lemlist, Brevo) | Token secret dans l'URL et dans le corps, filtrage IP, relecture par l'API avant toute action non conservatrice |
| R4 | **Délivrabilité** : des listes très ciblées mais trop volumineuses | Plafonds par jour et par campagne, exclusion des emails `risky`, suivi du taux de bounce par batch avec arrêt automatique au-delà d'un seuil |
| R5 | **Plateformes en transition** : HubSpot (apps), FINESS (format), SIRENE V4, NAF 2025, codes d'erreur lemlist au 01/12 | Adaptateurs isolés, tests de contrat avec fixtures, re-vérification de `SOURCES.md` au début de chaque phase |
| R6 | **Erreur de rapprochement** : on contacte un client ou un désinscrit | Union prudente des blacklists (ADR 0002), contrôle de dernière minute, revue humaine de chaque batch |
| R7 | **Hallucination dans les accroches** (faux fait sur l'officine) | L'LLM ne cite que l'evidence ; validateur sur les chiffres, dates et noms absents de l'evidence ; revue humaine |
| R8 | **Transmission** : bus factor d'une personne | Configuration dans l'UI, docs à jour par phase, ADR, RUNBOOK, seeds de démo, vidéo de passation |
| R9 | **Serveur Medigreen** : ressources et politique DSI inconnues | Questions 1 à 6 à traiter avant la phase 1 ; déploiement dès la semaine 1 pour révéler les blocages tôt |
| R10 | **Inbound mélangé à l'outbound** : un lead du simulateur poussé dans lemlist fausse l'attribution et contredit la règle CRM | Exclusion par défaut des leads inbound actifs des pushes lemlist (question 26) |

---

## C. Actions à lancer tout de suite (sans attendre la phase 1)
1. Créer les comptes gratuits **INPI** (data.inpi.fr) et **INSEE** (portail-api.insee.fr), et demander la clé **Annuaire Santé** (API FHIR).
2. Côté HubSpot : vérifier qu'une private app existe, sinon préparer une **app de projet**.
3. Lancer la **demande d'accès France Travail**, si on veut ce signal.
4. Envoyer à la DSI les besoins réseau (questions 1 à 3).
5. Rassembler logo, couleurs et few-shots.
