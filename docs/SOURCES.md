# Sources de données — état vérifié

> Vérification documentaire du **25/11/2026**, sur les documentations officielles. Pour BODACC, Recherche d'entreprises, l'API tabulaire data.gouv et la Géoplateforme, la vérification inclut des appels anonymes réels.
> Aucun compte n'a été créé et aucune donnée privée de Pharmagreen n'a été lue.
> Toute information non confirmée sur une source officielle est marquée **À VÉRIFIER**. L'adaptateur correspondant sera **mocké** derrière l'interface `Connector` tant qu'elle n'est pas levée (règle n°2 de `CLAUDE.md`).
> À re-vérifier au début de chaque phase qui implémente la source : plusieurs API sont en pleine évolution (HubSpot, FINESS, SIRENE V4, NAF 2025).

## Synthèse

| Source | Statut | Accès | Coût | Incrémental | Webhooks | Point clé |
|---|---|---|---|---|---|---|
| FINESS | ✅ | Libre, sans compte | Gratuit | Flux JSON quotidien, diff | — | **Le CSV historique est gelé depuis le 04/05/2026** : utiliser le flux JSON « FINESS – Structures ». Catégorie **620** = officine (641 = antenne). SIRET présent, lat/lng WGS84. Établissements fermés inclus. |
| API Recherche d'entreprises | ✅ | Sans auth | Gratuit | Non (re-scan) | — | 7 req/s, 10 000 résultats max par requête : découper par département. Expose déjà le NAF 2025. |
| API SIRENE (INSEE) | ⚠️ | Clé API portail INSEE | Gratuit | `dateDernierTraitementEtablissement` + curseur | — | 30 req/min. **NAF 2025 au 01/01/2027 : 47.73Z devient 47.73Y**. Stock mensuel en Parquet. |
| RNE / INPI | ✅ | Compte + token | Gratuit | Endpoints de diff | — | Date de clôture `dateClotureExerciceSocial` (JJMM). Bilans en JSON. `codeConfidentialite` 1/2 : **CA souvent masqué pour les petites entreprises** (≈ 45 % des dépôts tous secteurs). |
| Annuaire Santé / RPPS | ✅ | Fichiers libres + API FHIR (clé) | Gratuit | Diff des extractions quotidiennes | — | **Lien RPPS → officine par « Numéro FINESS site »** (100 % rempli en officine). ≈ 24 300 titulaires, ≈ 27 000 adjoints. Évolution des extractions annoncée par l'ANS : À VÉRIFIER. |
| Pappers | ❌ | `api_token` | Payant | — | — | Doc et tarifs inaccessibles aux robots : à vérifier à la main. Optionnel. |
| BODACC | ✅ | Sans auth (Opendatasoft) | Gratuit | Par `dateparution` | Non | **Pas de champ NAF** : rattachement par SIREN (`registre`). Export quotidien complet puis jointure locale. |
| France Travail Offres | ❌ | Sur demande | Gratuit | — | — | **API retirée du libre-service** (abus liés aux IA). Accès sur demande uniquement. |
| Google Places (New) | ✅ (CGU bloquantes) | Clé API | ≈ 255-380 $/mois + 480 $ au départ | — | — | **Interdit sur une carte non Google (MapLibre)** ; seul `place_id` peut être stocké. |
| Contours / géocodage | ⚠️ | Libre | Gratuit | — | — | IGN Admin Express COG-CARTO 2026 pour la carte ; géocodage Géoplateforme 50 req/s, CSV en masse. |
| Veille web | ⚠️ | Clé API | Brave ≈ 5 $ / 1 000 req | — | — | Google CSE ferme le 01/01/2027, Bing retiré. Brave = option principale. |
| HubSpot | ⚠️ | **Clé de service** (Bearer), ou private app legacy existante | Selon plan | Search `hs_lastmodifieddate` | Oui (signature v3) | **Plus de création de private apps depuis le 26/10/2026.** Utiliser une app de projet (distribution privée) pour avoir les webhooks. Search : 5 req/s, 10 000 résultats max. Pas de webhook « meeting ». |
| Brevo | ⚠️ | Clé API (accès total) ou OAuth M2M lecture | Selon plan | `modifiedSince` | Oui, **sans HMAC** | Statistiques limitées à 90 jours, quotas horaires bas sur `/smtp`. |
| Calendly | ✅ | PAT à scopes | Webhooks sur tous les plans | Non (par fenêtre de dates) | Oui, signés | 50 req/min en Free, 500 sur les plans payants. |
| Airtable | ✅ | PAT à scopes, limité à une base | Quota mensuel selon plan | `LAST_MODIFIED_TIME()` | Oui (expirent à 7 j) | 1 000 appels/mois en Free : vérifier le plan. |
| lemlist | ✅ | Basic (clé API) | Selon plan | `/activities` `minDate` | Oui, **sans HMAC** (secret en clair) | **Watch Lists / signaux lisibles par API** + webhook `signalRegistered`. `deduplicate=true` ; « déjà dans la campagne » passe de **400 à 409 le 01/12/2026**. |
| Phantombuster | ⚠️ | Clé API | Payant | — | Oui | Risque réel sur le compte LinkedIn utilisé. Optionnel, derrière un flag. |
| Dropcontact | ✅ | Clé API | Crédits | — | — | `POST /v1/enrich/all` puis `GET …/{request_id}`. Conforme RGPD (pas de base stockée). |
| Kaspr | ⚠️ | API sur demande | Plan Business+ | — | — | Référence d'API non lisible. |
| API Anthropic | ✅ | Clé API | ≈ 10-30 $/mois estimés | — | — | Batch −50 %, prompt caching. |

## Conséquences sur l'architecture (intégrées ou à intégrer)

1. **FINESS** : le connecteur lit le **flux JSON quotidien**, pas le CSV. Le diff quotidien produit les signaux ouverture, fermeture et transfert.
2. **Chaîne d'identité confirmée** : RPPS → `FINESS site` → FINESS (SIRET) → SIREN → BODACC / RNE. Elle valide l'ADR 0002 : le FINESS est bien la clé centrale.
3. **NAF 2025** : stocker le NAF avec sa nomenclature (`naf_code`, `naf_version`) et accepter 47.73Z **et** 47.73Y dès la phase 2.
4. **CA souvent confidentiel** : la règle « CA inconnu = 10 pts » est confirmée comme indispensable. Proposition : signal Fit séparé « comptes confidentiels ».
5. **Webhooks sans signature** (lemlist, Brevo) : token secret long dans l'URL + secret dans le corps (lemlist) + filtrage IP (Brevo) + **re-lecture par l'API avant toute action critique**. Exemple : un webhook « désinscrit » est confirmé par `GET /unsubscribes` avant d'être propagé, ou appliqué immédiatement par prudence car l'exclusion est sans risque.
6. **HubSpot** : créer une **clé de service** (Paramètres > Intégrations > Clés de service) avec les 4 scopes de lecture `crm.objects.companies.read`, `crm.objects.deals.read`, `crm.schemas.companies.read`, `crm.objects.contacts.read`. Le dernier sert à connaître les emails de chaque pharmacie (`associatedcompanyid`), pour rattacher les simulations qui n'ont qu'un email. Elle suffit, car l'outil lit HubSpot par relevé toutes les 4 h. Il ne faudra une app de projet que si l'on veut un jour les webhooks HubSpot, que les clés de service ne gèrent pas.
7. **Google Places** : incompatible avec la carte MapLibre et avec le stockage du statut. On le garde au mieux comme vérification ponctuelle à l'écran de la fiche, sinon on le remplace par les sources ouvertes (SIRENE, FINESS, BODACC radiation).
8. **France Travail** : la phase 4.3 devient **conditionnelle** à l'obtention d'un accès.
9. **lemlist Watch Lists** : la phase 8.1 est faisable directement par API et webhook. Le risque planning est levé.

## Points « À VÉRIFIER » prioritaires

- SIRENE : nom exact du header de clé API (portail INSEE indisponible lors de la vérification).
- Annuaire Santé : nouvelles extractions annoncées par l'ANS (page inaccessible aux robots).
- Pappers : tarifs et CGU (à lire à la main).
- HubSpot : plan et scope requis pour l'Events API (`e_visited_page`).
- Brevo : événements des emails d'automation (séquence simulateur) et politique de retry des webhooks.
- lemlist : taille maximale des variables, retries des webhooks, labels d'inbox via l'API.
- ✅ Résolu (2026-11-30, vrai compte) : dans l'export des leads (`/v2/campaigns/{id}/export/leads?state=all&format=json`), `state` est le **dernier événement** du lead : `emailsSent`, `emailsOpened`, `emailsReplied`, `emailsInterested`, `emailsBounced`, `emailsFailed`, `entityUnsubscribed`, `linkedinInviteDone`, `linkedinInviteAccepted`, `linkedinReplied`, `linkedinInterested`, `linkedinNotInterested`. Ce n'est pas un statut de séquence : tout lead d'une campagne `running` ou `paused` est donc « en séquence », sauf bounce, échec ou désinscription. Les leads portent un champ personnalisé `FINESS`, utilisé pour le rapprochement.
- Kaspr : référence de l'API et conditions d'accès.
- France Travail : modalités de la demande d'accès.

---

## A. Référentiels publics

> Recherche documentaire du 2026-11-25. Sources consultées : pages officielles (data.gouv.fr, esante.gouv.fr / ansforge, insee.fr, inpi.fr, service-public). Pour certaines, on n'a lu que des extraits partiels (requêtes HTTP Range de quelques centaines de Ko, API tabulaire data.gouv). Rien n'a été téléchargé en entier et aucun compte n'a été créé.
> Légende : « constaté » = vu dans les données réelles ; « doc » = écrit dans la documentation officielle ; « À VÉRIFIER » = non confirmé sur une source officielle.

---

### FINESS (ANS / ministère de la Santé)
- **Statut** : ✅ vérifié. Point clé : l'ancien fichier CSV « Extraction du Fichier des établissements » est **gelé depuis le 4 mai 2026**. Il est remplacé par un flux JSON quotidien, « FINESS – Structures ».
- **Doc officielle** :
  - Ancien jeu (gelé) : https://www.data.gouv.fr/datasets/finess-extraction-du-fichier-des-etablissements/ (+ onglet discussions : https://www.data.gouv.fr/datasets/finess-extraction-du-fichier-des-etablissements/discussions)
  - Nouveau jeu : https://www.data.gouv.fr/datasets/finess-structures-1/ (complément : https://www.data.gouv.fr/datasets/finess-activites-1)
  - Schéma JSON : https://github.com/ansforge/finess/blob/main/flux/out/data.gouv/structure/schema/schema-structures-v1.json (raw : https://raw.githubusercontent.com/ansforge/finess/main/flux/out/data.gouv/structure/schema/schema-structures-v1.json)
  - Dépôt ANS (doc, DDL, cas d'usage json→table) : https://github.com/ansforge/finess
  - Nomenclatures : https://esante.gouv.fr/sites/default/files/media/document/Liste%20des%20nomenclatures%20FINESS%2B.xlsx (mise à jour le 5 de chaque mois). Le référentiel des catégories est TRE_R66_CategorieEtablissement, sur Terminologies de Santé (https://www.data.gouv.fr/datasets/finess-extraction-des-principales-nomenclatures).
- **Accès / authentification** : téléchargement libre, sans compte.
- **Endpoints ou fichiers utiles** :
  - **Nouveau flux** (cible) : `finess-structures-journalier-AAAAMMJJ.json.gz` (≈ 50 Mo compressé ; chaque fichier journalier remplace le précédent), plus un snapshot mensuel `finess-structures-mensuel-AAAAMM.json.gz` publié le 1er du mois, et un snapshot annuel. Exemple de lien stable vers le snapshot mensuel 202610 : https://www.data.gouv.fr/api/1/datasets/r/9f714ec9-3f0b-4ad5-a08c-4a7c6fa4f111. Le journalier du 25/11/2026 a pour id de ressource cd493959-fb03-41e5-9347-0edd14dfbc22. L'URL de la ressource change chaque jour : il faut la résoudre via l'API data.gouv `GET https://www.data.gouv.fr/api/1/datasets/finess-structures-1/`.
  - **Ancien CSV** (gelé au 04/05/2026, lecture historique uniquement) : https://www.data.gouv.fr/api/1/datasets/r/98f3161f-79ff-4f16-8f6a-6d571a80fea2 (version géolocalisée, 45,7 Mo).
- **Pagination** : sans objet (fichiers).
- **Incrémental** : aucun fichier de diff n'est publié, seulement des snapshots complets (journalier, mensuel, annuel). Il faut donc calculer le diff soi-même. Le JSON fournit `dateDerniereMaj` par EJ et par EGE, ainsi qu'un tableau `evenement[]` (codeEvenement, dateEvenement, dateEnregistrement) qui sert de journal de modifications.
- **Webhooks** : aucun.
- **Quotas / rate limits** : aucun pour le téléchargement data.gouv (non documenté).
- **Coût** : gratuit.
- **Format des données** :
  - **Nouveau** : JSON (gzip), racine `{schemaVersion, generatedAt, pmej[], gco[], gcc[]}`. Hiérarchie : EJ (`pmej[]`) → établissements géographiques (`pmej[].ege[]`). Constaté dans le fichier : `"schemaVersion" : "v1.0.0"`.
  - **Ancien** (gelé) : CSV séparé par `;`, encodage UTF-8, avec une ligne d'en-tête `finess;etalab;98;2026-05-12`. Le fichier contient deux types de lignes : `structureet;…` (établissement) et `geolocalisation;nofinesset;X;Y;source;date`. Le format « sections structureet / geolocalisation » est donc **confirmé pour l'ancien fichier**, et **n'existe plus dans le nouveau flux JSON**.
- **Champs qui nous intéressent** (noms exacts du nouveau schéma, valeurs constatées sur une pharmacie de l'Ain) :
  - Catégorie : `ege[].categorieentiteGeographiqueExercice` = **`"620"`**. Le libellé « **Pharmacie d'Officine** » est constaté dans l'ancien CSV, avec la catégorie d'agrégat `3201` « Commerce de Biens à Usage Médicaux ». Le JSON ne contient que le code : le libellé est dans les nomenclatures. Voisins à ne pas confondre : **641** « Antenne de pharmacie d'officine » et 627 « Propharmacie ».
  - Identifiants : `ege[].informationsGeneralesEGE.numFinessEge` (FINESS géographique / ET), `ege[].informationsGeneralesEGE.siret` (**SIRET présent**, constaté renseigné sur les pharmacies), `pmej[].informationsGeneralesPMEJ.numFinessPm` (FINESS EJ) et `pmej[].informationsGeneralesPMEJ.siren`.
  - Noms : `nomEgeLong`, `nomEgeCourt`.
  - Dates : `dateOuverture`, `datePremiereAutorisation`, `dateFermeture`, `dateDerniereMaj`.
  - Statut : `etatObjet`. Valeur `"A"` constatée pour les structures actives. La liste complète des valeurs n'est pas documentée (À VÉRIFIER).
  - Adresse : `adresse[]` → `numeroVoie`, `libelleVoie`, `codePostal`, `cogCommune`, `ligneAcheminement`.
  - Contact : `contact[].telecom.telephone`, `telecopie`, `courriel`. Seul le rôle de contact « 01 » est exposé.
  - Géolocalisation : `adresse[].coordonneesGeographique` → `coordonneeX`, `coordonneeY`, `directionLatitude`, `directionLongitude`, `cleInInteropBAN`, `scoreBAN`. Valeurs constatées : X = 882630.01, Y = 6542638.96 (ordre de grandeur Lambert‑93), lat 45.958916 et long 5.358366 (WGS84). Le géocodage passe désormais par la BAN, selon la réponse de l'ANS dans les discussions.
  - Ancien CSV : la géolocalisation est en Lambert‑93 (`L93_METROPOLE = RGF93 / Lambert-93`) pour la métropole, en UTM pour l'outre-mer (constaté : `EPSG:4471 RGM04/UTM zone 38S` pour Mayotte).
  - **Établissements fermés** : **présents** dans le nouveau flux (doc : « les structures FINESS fermées sont également présentes »). Il faut filtrer sur l'état (`etatObjet`, `dateFermeture`).
- **Risques** :
  - (1) Rupture de format en juillet 2026 : toute référence au CSV `structureet` est obsolète.
  - (2) Un même SIRET peut être rattaché à plusieurs FINESS. L'ANS l'a reconnu dans les discussions, et une opération qualité SIREN/SIRET était annoncée dans Finess+ pour septembre 2026 ; son résultat est À VÉRIFIER.
  - (3) Le libellé de catégorie est absent du JSON : il faut maintenir une table de nomenclature.
  - (4) Le fichier pèse ≈ 50 Mo gz et contient tous les établissements sanitaires et sociaux. Il faut le parser en streaming, puis filtrer les catégories 620 et 641.
  - (5) Le système de projection de `coordonneeX/Y` n'est pas nommé dans le schéma.
  - Licence : Licence Ouverte / Open Licence 2.0 (Etalab), avec mention de la source.
- **À VÉRIFIER** :
  - Système de projection officiel de `coordonneeX/Y` (Lambert‑93 probable d'après les valeurs) : préférer `directionLatitude/Longitude`.
  - Dictionnaire des valeurs de `etatObjet` (A = actif ; code des fermés ?).
  - Heure de publication du journalier.
  - Nombre exact de pharmacies 620 actives : non compté (il faudrait télécharger le fichier complet). Dans l'ancien CSV, 384 lignes 620 dans les premiers 600 Ko seulement.
  - Valeur faisant foi du libellé 620 dans la version courante de TRE_R66.
- **Recommandation d'usage dans le projet** : FINESS est le **référentiel maître de l'univers « officine »**, avec la clé `numFinessEge` (catégorie 620, et 641 en option). Ingestion : snapshot mensuel pour l'initialisation, journalier pour la mise à jour, diff calculé côté plateforme (hash par EGE + `dateDerniereMaj`). Le `siret` sert de pont vers SIRENE et le RNE, à contrôler (doublons, SIRET périmés). Les champs téléphone, date d'ouverture et date de première autorisation sont utiles au scoring (ancienneté, changement de titulaire via `evenement[]`).

---

### API Recherche d'entreprises (DINUM, annuaire-entreprises)
- **Statut** : ✅ vérifié. Doc OpenAPI lue, limites testées par de vrais appels (anonymes, sans compte).
- **Doc officielle** : https://recherche-entreprises.api.gouv.fr/docs/ ; spécification : https://recherche-entreprises.api.gouv.fr/openapi.json ; fiche : https://www.data.gouv.fr/dataservices/672cf684c3488a0c533f7094 (ancienne URL api.gouv.fr/les-api/api-recherche-entreprises, redirigée en 301).
- **Accès / authentification** : **aucune** (« Ouvert »). Un `User-Agent` explicite est recommandé.
- **Endpoints ou fichiers utiles** :
  - `GET /search` : paramètres `q`, `activite_principale` (ex. `47.73Z`, liste possible ; **s'applique à l'unité légale**), `departement`, `code_postal`, `code_commune`, `region`, `epci`, `etat_administratif` (A/C), `nature_juridique`, `categorie_entreprise`, `tranche_effectif_salarie`, `ca_min/ca_max`, `resultat_net_min/max`, `est_finess`, `id_finess`, `nom_personne`, `type_personne`, `minimal` + `include` (`complements`, `dirigeants`, `finances`, `matching_etablissements`, `siege`, `score`, `tva`).
  - `GET /near_point` : `lat`, `long`, `radius` ≤ 50 km.
- **Pagination** : `page` + `per_page` (**max 25**). **Plafond dur de 10 000 résultats** (`page × per_page ≤ 10 000`). Message d'erreur constaté : « Le nombre total de résultats est restreint à 10 000 ». Pour les ~20 000 officines, il faut donc **découper la requête par `departement`**, voire par `code_postal` (ex. Paris + `47.73Z` = 1 206 résultats).
- **Incrémental** : pas de filtre par date de modification. La réponse expose `date_mise_a_jour`, `date_mise_a_jour_insee` et `date_mise_a_jour_rne` (constatés), mais il n'existe ni curseur ni diff. Il faut re-balayer et comparer.
- **Webhooks** : aucun.
- **Quotas / rate limits** : **7 req/s par IP** (et 30 req/s par ASN). Réponse HTTP 429 avec `Retry-After` en cas de dépassement. La limite peut être abaissée en cas de surcharge et n'est pas garantie.
- **Coût** : gratuit. Le prix n'est pas écrit explicitement, mais l'API est « totalement ouverte d'accès ».
- **Format des données** : JSON.
- **Champs qui nous intéressent** :
  - Identité : `siren`, `nom_complet`, `nature_juridique`, `date_creation`, `etat_administratif`, `tranche_effectif_salarie`, `categorie_entreprise`.
  - Activité : `activite_principale` et **`activite_principale_naf25` (déjà présent, ex. `47.73Y`)**.
  - `dirigeants[]` (source INPI) : `nom`, `prenoms`, `date_de_naissance` (AAAA‑MM), `qualite`, `type_dirigeant`.
  - `finances{AAAA:{ca, resultat_net}}`. Constaté : `{"2024":{"ca":1669120,"resultat_net":58885}}` pour une SAS de pharmacie parisienne.
  - `complements.est_finess` / `id_finess` (pont FINESS). L'existence de ces champs vient de la doc ; leur remplissage pour les pharmacies est À VÉRIFIER.
- **Risques** :
  - Unités non diffusibles exclues.
  - `finances` limité aux comptes non confidentiels (dépend de la source INPI) : CA et résultat seulement, pas de bilan détaillé.
  - Plafond de 10 000 résultats.
  - Service « best effort », sans SLA.
  - CGU : conditions générales du portail et licence Ouverte 2.0 par défaut. Les données personnelles des dirigeants restent soumises au RGPD.
- **À VÉRIFIER** :
  - Taux de remplissage de `finances` et de `id_finess` sur les officines.
  - Fréquence exacte de rafraîchissement de l'index (non documentée sur la fiche).
  - Si `nature_juridique` permet de filtrer les SELARL (code 5385 ?) : le code exact est à confirmer dans la nomenclature INSEE.
- **Recommandation d'usage dans le projet** : **source d'enrichissement principale gratuite** (dirigeants, CA/résultat, NAF, effectifs). Appel unitaire par SIREN (`q=<siren>`) depuis la liste FINESS, plutôt que la recherche par filtres plafonnée à 10 000. Throttling à ≤ 5 req/s avec respect de `Retry-After`. Prévoir le passage `47.73Z` → `47.73Y` au 1er janvier 2027.

---

- **Implémenté (2026-11-30)** : `packages/connectors/src/recherche-entreprises.ts`. Un passage par département sur `activite_principale=47.73Z&etat_administratif=A&minimal=true&include=finances,dirigeants`, à environ 4 req/s. Réponses réelles constatées :
  - `finances` = `{ "2025": { "ca": …, "resultat_net": … } }`, **une seule année**. Un `ca` à 0 = confidentiel, il est ignoré ;
  - `dirigeants[]` = `nom`, `prenoms`, `annee_de_naissance`, `date_de_naissance`, `qualite`, `nationalite`, `type_dirigeant` ;
  - `tranche_effectif_salarie`, avec « NN » = non renseigné.

  Seules sont conservées une **empreinte SHA-256** des dirigeants, pour détecter un changement → signal « Nouveau dirigeant », de la même famille que les cessions, et les valeurs CA et effectif. Ni nom, ni date de naissance, ni nationalité n'est stocké.

### API Sirene (INSEE) + fichiers stock SIRENE
- **Statut** : ⚠️ partiel. Les éléments clés sont confirmés via les pages officielles INSEE et data.gouv. Le portail https://portail-api.insee.fr était indisponible lors de la consultation (« Portal API unreachable »), donc la doc Swagger n'a pas été lue.
- **Doc officielle** :
  - Fiche API : https://www.data.gouv.fr/fr/dataservices/6661e60fda535e9773c510ca (API Sirene open data) ; variante « dont unités à diffusion partielle » : https://www.data.gouv.fr/fr/dataservices/672cf9ca947cdc26893f8a0b
  - Portail : https://portail-api.insee.fr
  - Actualités Sirene sept. 2026 (V4, NAF 2025, maintien 3.11) : https://www.insee.fr/fr/information/9053325
  - Actualités juin 2026 (curseur, quota) : https://www.insee.fr/fr/information/9019311
  - Stock : https://www.data.gouv.fr/datasets/base-sirene-des-entreprises-et-de-leurs-etablissements-siren-siret
  - NAF 2025 : https://www.insee.fr/fr/metadonnees/naf2025/sousClasse/47.73Y ; NAF rév. 2 : https://www.insee.fr/fr/metadonnees/nafr2/sousClasse/47.73Z
- **Accès / authentification** : « Ouvert avec un compte ». Création d'un compte sur portail-api.insee.fr, création d'une application, puis souscription à l'API Sirene, qui délivre une **clé d'API** (plus d'OAuth client_credentials). Le **nom exact du header** (`X-INSEE-Api-Key-Integration` ?) n'a pas été confirmé sur une source officielle.
- **Endpoints ou fichiers utiles** :
  - Base URL : `https://api.insee.fr/api-sirene/3.11`. Services `/siret`, `/siren`, `/informations` (dates de mise à disposition).
  - Exemple de requête multicritère : `/siret?q=activitePrincipaleUniteLegale:47.73Z AND etatAdministratifEtablissement:A`, à adapter.
  - **V4** : bêta publique depuis le 13/10/2026, production envisagée au 1er semestre 2027. Recherches multicritères **uniquement en POST avec corps JSON**, réponses JSON uniquement. La V3.11 est maintenue jusqu'à mi‑2028, mais le GET multicritère ne fonctionnera plus en V4.
  - Stock (alternative sans quota) : `StockEtablissement` (ZIP CSV 2,7 Go / Parquet 2,1 Go), `StockUniteLegale` (939 Mo / Parquet 685 Mo), plus les historiques et liens de succession. **Mensuel**, publié le 1er du mois (état au dernier jour du mois précédent). Les livrables CSV seront arrêtés au 2e semestre 2027, au profit du Parquet seul.
- **Pagination** : par **curseur** (`curseur=*`, puis `curseurSuivant` dans l'en-tête de réponse), **1 000 résultats par page** avec les requêtes multicritères (lettre de juin 2026). Chaque page consomme 1 requête du quota. Il faut éviter plus de 1 000 opérateurs AND/OR par groupe de parenthèses.
- **Incrémental** : oui. Requête `q=dateDernierTraitementEtablissement:[AAAA-MM-JJTHH:MM:SS TO …]` (exemple donné dans une lettre Sirene INSEE de 2019). `dateDernierTraitementUniteLegale/Etablissement` différente de la date du stock signifie que l'enregistrement a été modifié (doc data.gouv). Mise à jour quotidienne des modifications de la veille : l'INSEE recommande d'interroger `dateDerniereMiseADisposition` (service `/informations`) **chaque jour à 10 h** et de lancer les traitements paginés après 10 h.
- **Webhooks** : aucun.
- **Quotas / rate limits** : **30 requêtes/minute** pour l'usage open data (fiche data.gouv publiée pour l'INSEE). La limite peut être modifiée par l'INSEE.
- **Coût** : gratuit (non indiqué explicitement ; open data).
- **Format des données** : JSON (CSV possible en V3.11 ; JSON seulement en V4). Stock en CSV/Parquet.
- **Champs qui nous intéressent** :
  - Identifiants et états : `siret`, `siren`, `etatAdministratifEtablissement`, `dateCreationEtablissement`, `activitePrincipaleEtablissement` / `activitePrincipaleUniteLegale`, `categorieJuridiqueUniteLegale`.
  - Taille et adresse : `trancheEffectifsEtablissement`, `categorieEntreprise` (millésime 2024 depuis le 01/10/2026), `adresseEtablissement` (+ coordonnées Lambert dans le stock), `statutDiffusionEtablissement`.
  - Incrémental : `dateDernierTraitementEtablissement`.
  - Successions : `StockEtablissementLiensSuccession` sert à détecter les **cessions d'officine** (changement de SIRET au même lieu).
- **Risques** :
  - **NAF 2025 au 1er janvier 2027** : `47.73Z` devient **`47.73Y`** (« Commerce de détail de produits pharmaceutiques »). Bascule dans l'API et le stock les 5‑6 janvier 2027, sans rétropolation de l'historique. Les variables `activitePrincipaleNAF25*` disparaîtront de l'API à cette date.
  - Unités à diffusion partielle (`statutDiffusion = P`) : nom et adresse masqués pour les personnes physiques (concerne les **pharmaciens en entreprise individuelle**).
  - Représentants légaux non diffusés.
  - Migration V4 obligatoire avant mi‑2028.
  - Licence Ouverte 2.0.
- **À VÉRIFIER** :
  - Nom exact du header de clé.
  - Maximum de `nombre` (1 000 ?) hors curseur.
  - Valeur actuelle du quota sur le portail.
  - Modalités de la V4 (pagination, quota).
- **Recommandation d'usage dans le projet** : **stock mensuel Parquet** pour l'initialisation et le contrôle d'univers (filtre NAF `47.73Z` / `47.73Y` + état A), et **API 3.11 → V4** en incrémental quotidien par `dateDernierTraitementEtablissement` après 10 h. Coder dès maintenant le filtre NAF « `47.73Z` OU `47.73Y` ». Utiliser les liens de succession comme signal de cession.

---

### RNE / INPI (API Formalités « companies », comptes annuels, actes)
- **Statut** : ✅ vérifié pour les endpoints, l'authentification, les quotas et les champs (doc technique INPI v3.0 de janv. 2024 et comptes annuels v5 de juin 2025). ⚠️ La doc la plus récente (formalités v4.0, actes v4.0) n'a pas été lue en détail, et la page data.inpi.fr renvoie 403 aux robots.
- **Doc officielle** :
  - Accès API / FTP : https://www.inpi.fr/acces-aux-api-et-ftp-data-inpi ; https://www.inpi.fr/ressources/formalites-dentreprises/acces-lapi-formalite-rne
  - Doc technique Formalités v3.0 : https://www.inpi.fr/sites/default/files/documentation%20technique%20API%20formalit%C3%A9s_v3.0.pdf ; v4.0 : https://www.inpi.fr/sites/default/files/2025-06/documentation%20technique%20API%20formalit%C3%A9s_v4.0.pdf
  - **Comptes annuels v5 (juin 2025)** : https://www.inpi.fr/sites/default/files/2025-06/documentation%20technique%20API_comptes_annuels%20v5.pdf (v4.0 : https://www.inpi.fr/sites/default/files/documentation%20technique%20API_comptes_annuels%20v4_0.pdf)
  - Actes v4.0 : https://www.inpi.fr/sites/default/files/2025-06/documentation%20technique%20API%20Actes%20v4.0.pdf
  - Couverture : https://www.inpi.fr/node/6390
  - Pages data.inpi.fr (403 aux robots, non lues) : https://data.inpi.fr/content/editorial/Acces_API_Entreprises, https://data.inpi.fr/content/editorial/Serveur_ftp_entreprises, licence : https://data.inpi.fr/content/editorial/licences_reutilisation_donnees_inpi, création de compte : https://data.inpi.fr/register
  - Règles de confidentialité : https://entreprendre.service-public.gouv.fr/vosdroits/F31214
- **Accès / authentification** :
  - **Création de compte obligatoire** sur data.inpi.fr (compte « E‑procédure »), sans validation d'organisation selon data.gouv.
  - `POST https://registre-national-entreprises.inpi.fr/api/sso/login` avec un corps JSON `{"username": <email>, "password": …}`. Le serveur renvoie `{"token": …}`, à passer ensuite dans `Authorization: Bearer <token>`.
  - Préprod : `registre-national-entreprises-pprod.inpi.fr`.
- **Endpoints ou fichiers utiles** :
  - RNE : `GET /api/companies?siren[]=…&pageSize=…` (filtres `companyName`, `activitySectors`, `codeCategory`, `zipCodes[]`, `submitDateFrom/To`) et `GET /api/companies/{siren}` (option `?date=` pour l'état à une date antérieure).
  - Diff RNE : `GET /api/companies/diff?from=…&to=…` et `GET /api/companies/diff/count`.
  - Documents : `GET /api/companies/{siren}/attachments` → `actes[]`, `bilans[]` (métadonnées des PDF), `bilansSaisis[]` (données saisies).
  - Bilans : `GET /api/bilans-saisis/{id}` (JSON), `GET /api/bilans/{id}` (métadonnées), `GET /api/bilans/{id}/download` (PDF).
  - Diff comptes : `GET /api/bilans?dateFrom=&dateTo=` et `GET /api/bilans-saisis?dateFrom=&dateTo=`.
  - **SFTP/FTP** : un serveur FTP « Entreprises » existe (page data.inpi.fr non lue, À VÉRIFIER : contenu, stock et différentiel, accès sur demande).
- **Pagination** : `pageSize` de 1 à 100 (défaut 20, en nombre de SIREN ou de pièces) et `page`. Pour le diff, curseur **`searchAfter`** (SIREN de reprise), car l'API est techniquement limitée à 10 000 résultats par requête, avec 15 000 à 20 000 formalités par jour. `diff/count` renvoie `isNbResultsOver10000`.
- **Incrémental** : oui. `companies/diff` (formalités intégrées entre `from` et `to`), `bilans` et `bilans-saisis` avec `dateFrom/dateTo` (créations, modifications, suppressions). Les suppressions sont signalées par `deleted: true` : **le rediffuseur doit supprimer le document**.
- **Webhooks** : aucun.
- **Quotas / rate limits** : **quotas journaliers par utilisateur de 10 000 appels API/IHM ou 10 000 Mo** (code 429, doc comptes annuels v5). C'est donc ≈ 10 Go/jour, et non un quota exprimé en « Go/jour » seul.
- **Coût** : gratuit (données « Ouvertes, réutilisables par tous »).
- **Format des données** :
  - RNE : JSON (et XML) ; actes et bilans en PDF.
  - **Comptes annuels saisis : JSON** (`bilanSaisi.bilan.identite` + `detail.pages[].liasses[{code, m1..m4}]`, codes de postes Cerfa).
  - Données saisies seulement pour les comptes déposés depuis 2017. Les PDF sont disponibles en parallèle.
- **Champs qui nous intéressent** :
  - **Date de clôture**, à trois endroits :
    - (a) RNE : `…personneMorale…description.dateClotureExerciceSocial` (format `"JJMM"`, ex. `"3112"`) et `datePremiereCloture`. Doc formalités v3.0, bloc « BlocDetailPersonneMorale ». Le chemin JSON complet est à confirmer.
    - (b) Métadonnées bilans : `dateCloture` (ex. `"2019-09-30"`), `typeBilan` (C = complet, S = simplifié, K = consolidé ? valeurs à confirmer), `dateDepot`, `confidentiality` (`"Public"`), `deleted`.
    - (c) Bilan saisi : `identite.dateClotureExercice`, `dateClotureExerciceNMoins1`, `dureeExerciceN`, `codeTypeBilan`, `codeConfidentialite`, `codeSaisie`.
  - Dirigeants et représentants, forme juridique, `montantCapital` (RNE).
  - Liasses : CA, résultat, total bilan, etc. (codes Cerfa, ex. `FL`, `HN`, à mapper avec l'annexe « Postes transmis »).
- **Risques** :
  - **Confidentialité des comptes** (doc INPI v5, articles L232‑25 et R123‑111‑1 du code de commerce) :
    - `codeConfidentialite = 0` : tout est public.
    - `1` : comptes confidentiels (micro-entreprises), seul le bloc `identite` est diffusé, pas de chiffres.
    - `2` : **compte de résultat confidentiel** (petites entreprises) ; le bilan est diffusé, mais pas les pages 03‑04 (complets) ni la page 02 (simplifiés).
    - `3` : publication simplifiée (moyennes entreprises).
    - `4` : rapport du CAC confidentiel.
    - Les codes de non‑saisie 2 à 24 signalent des PDF illisibles, des dépôts antérieurs à 2017, etc. : on n'a alors que l'identité.
  - Seuils (service-public, vérifié le 11/06/2025) :
    - **Micro** (2 critères sur 3) : bilan ≤ 450 k€, CA ≤ 900 k€, ≤ 10 salariés. Peut rendre **tous** les comptes confidentiels.
    - **Petite** : bilan ≤ 7,5 M€, CA ≤ 15 M€, ≤ 50 salariés. Peut masquer **le compte de résultat** seulement.
    - **Moyenne** : bilan ≤ 25 M€, CA ≤ 50 M€, ≤ 250 salariés. Présentation simplifiée.
  - **Ordre de grandeur** : l'INPI indique ≈ 1,5 M de dépôts par an, dont **≈ 45 % avec déclaration de confidentialité**, tous secteurs confondus (https://www.inpi.fr/node/6390).
  - **Implication pour les pharmacies (estimation, non mesurée)** :
    - Une officine type (CA ~1 à 4 M€, < 50 salariés) est une **petite entreprise** : elle peut masquer le compte de résultat (CA, marge, résultat) ; seul le **bilan reste public**.
    - Les petites officines (CA ≤ 900 k€ et bilan ≤ 450 k€) peuvent être **micro** et tout masquer.
    - Il faut s'attendre à une part de comptes sans CA exploitable **au moins égale, et probablement supérieure, à ~45 %**.
    - Les officines en **entreprise individuelle** ne déposent pas de comptes. Les **SNC** dont les associés sont des personnes physiques ne seraient pas tenues au dépôt (article L232‑21, À VÉRIFIER sur Légifrance). Pour ces deux formes, **aucune donnée financière RNE**.
    - Les SELARL, SELAS et SARL déposent, sous réserve de l'option de confidentialité.
  - Licence INPI homologuée : réutilisation libre, sous réserve du RGPD et de « ne pas induire en erreur » sur la date de mise à jour. Le **téléchargement en masse non autorisé** est explicitement visé. Obligation de supprimer les documents marqués `deleted`.
- **À VÉRIFIER** :
  - Contenu de la doc formalités v4.0 (changements depuis la v3.0).
  - Chemin complet de `dateClotureExerciceSocial`.
  - Valeurs de `typeBilan`.
  - Conditions et contenu du **SFTP** (stock JSON RNE ? comptes ?).
  - Si le quota 10 000 appels s'applique au `login`.
  - Article L232‑21 (SNC et EI).
  - **Mesurer la part réelle des `codeConfidentialite` 1 et 2 sur un échantillon de ~200 SIREN d'officines** (non fait : nécessite un compte).
- **Recommandation d'usage dans le projet** :
  - **Source de vérité pour la date de clôture** (`dateClotureExerciceSocial` du RNE, à défaut `dateCloture` du dernier bilan) et pour les données de bilan détaillées.
  - Initialisation par SIREN : ~20 000 SIREN × 2 à 3 appels = 2 à 6 jours de quota pour un compte. Ensuite, mise à jour quotidienne par `companies/diff` + `bilans-saisis?dateFrom=`.
  - Le scoring doit traiter « comptes confidentiels » comme une modalité explicite, et non comme une valeur manquante.

---

### Annuaire Santé / RPPS (ANS) – extractions libre accès + API FHIR
- **Statut** : ✅ vérifié (structure du fichier constatée via l'en-tête réel et l'API tabulaire data.gouv). ⚠️ L'actualité ANS « Les extractions publiques de l'Annuaire Santé évoluent à partir du 2 novembre 2026 » n'a pas pu être lue (protection anti‑bot esante.gouv.fr).
- **Doc officielle** :
  - Jeu actuel (non zippé, quotidien) : https://www.data.gouv.fr/datasets/69025e6c73d1f9b79ca3c365
  - Ancien jeu ZIP (« sera stoppé fin 2026 ») : https://www.data.gouv.fr/datasets/annuaire-sante-extractions-des-donnees-en-libre-acces-des-professionnels-intervenant-dans-le-systeme-de-sante-rpps-format-zip
  - Spécifications : https://esante.gouv.fr/sites/default/files/media/document/ANS_Description-des-nouvelles-extractions-en-libre-acces_V1.2.pdf ; DSFT v3 : https://industriels.esante.gouv.fr/sites/default/files/media/document/Annuaire_DSFT_Extractions_donnees_libre-acces_v3.pdf (non lue en détail)
  - FAQ SIRET : https://esante.gouv.fr/faq/pour-quelles-structures-le-siret-est-il-present-dans-les-donnees-de-lextraction-publique
  - Actualité nov. 2026 : https://esante.gouv.fr/actualites/les-extractions-publiques-de-l-annuaire-sante-evoluent-partir-du-2-novembre-2026 (non lue)
  - Secteurs d'activité : https://esante.gouv.fr/sites/default/files/media_entity/documents/Tableau_secteurs_activite_RPPS.pdf
  - API FHIR : https://ansforge.github.io/annuaire-sante-fhir-documentation/ ; clé : https://ansforge.github.io/annuaire-sante-fhir-documentation/pages/guide/version-2/getting-started/get-api-key.html ; IG : https://interop.esante.gouv.fr/ig/fhir/annuaire/ ; fiche : https://www.data.gouv.fr/dataservices/api-fhir-annuaire-sante
- **Accès / authentification** :
  - Fichiers : libre, sans compte.
  - API FHIR : compte sur **Gravitee** (https://portal.api.esante.gouv.fr), création d'une application, souscription à « API Annuaire Santé en libre accès », puis clé **`ESANTE-API-KEY`**.
- **Endpoints ou fichiers utiles** :
  - Fichier `ps-libreacces-personne-activite.txt` (≈ 833 Mo, 25/11/2026), URL horodatée : https://static.data.gouv.fr/resources/annuaire-sante-extractions-des-donnees-en-libre-acces-des-professionnels-intervenant-dans-le-systeme-de-sante-rpps/20261125-124751/ps-libreacces-personne-activite.txt (à résoudre via `GET https://www.data.gouv.fr/api/1/datasets/69025e6c73d1f9b79ca3c365/`).
  - Fichiers annexes : `ps-libreacces-dipl-autexerc.txt` et `ps-libreacces-savoirfaire.txt`.
  - **API tabulaire data.gouv** (filtrage sans téléchargement) : `https://tabular-api.data.gouv.fr/api/resources/fffda7e9-0ea2-4c35-bba0-4496f3af935d/data/?Code secteur d'activité__exact=SA33`. Testée, elle renvoie 72 590 lignes.
  - Ressources FHIR : Practitioner, PractitionerRole, Organization. URL de base supposée `https://gateway.api.esante.gouv.fr/fhir/v2` (À VÉRIFIER).
- **Pagination** : sans objet pour les fichiers. API tabulaire : `page` / `page_size`. FHIR : liens `next` standard (`_count`) ; non confirmé dans la doc lue.
- **Incrémental** : aucun diff publié, extraction complète quotidienne. Le diff est à calculer (clé « Identifiant PP » + « Identifiant technique de la structure »). FHIR : `_lastUpdated` est documenté dans un exemple sur Organization ; son support sur PractitionerRole en v2 est À VÉRIFIER.
- **Webhooks** : aucun.
- **Quotas / rate limits** : API FHIR à **17 appels/s par application** (doc ANS). Fichiers : aucun.
- **Coût** : gratuit.
- **Format des données** : fichier texte, **séparateur `|`**, sans guillemets de protection (doc V1.2 : « le séparateur pour la nouvelle extraction publique est le "|" »). UTF‑8 constaté. Une ligne par couple professionnel × activité (structure). L'API FHIR est en JSON FHIR R4.
- **Champs qui nous intéressent** (en-tête réel, 56 colonnes) :
  - Personne : `Identifiant PP`, `Identification nationale PP` (RPPS), `Nom d'exercice`, `Prénom d'exercice`, `Code/Libellé profession`, `Code/Libellé mode exercice`.
  - **Structure** : `Numéro SIRET site`, `Numéro SIREN site`, **`Numéro FINESS site`**, **`Numéro FINESS établissement juridique`**, `Identifiant technique de la structure`, `Raison sociale site`, `Enseigne commerciale site`, adresse complète, `Téléphone`, `Adresse e-mail (coord. structure)`.
  - **Secteur** : `Code secteur d'activité` (**SA33 = Pharmacie d'officine**), `Code/Libellé section tableau pharmaciens` (ex. « Pharmacien titulaire d'officine », « … - OM » pour l'outre‑mer, « Pharmacien adjoint… »).
  - **Rôle** : `Code/Libellé rôle` (constaté : « **Titulaire d'officine** », « **Adjoint** »), `Code/Libellé genre activité`.
  - Constat SA33 (25/11/2026) : 72 590 lignes, dont **24 339 « Titulaire d'officine »** et 26 953 « Adjoint ».
- **Comment relier un pharmacien à son officine** : **par `Numéro FINESS site` = `numFinessEge` de FINESS (catégorie 620)**. Le champ est rempli pour 100 % des lignes SA33 (filtre « isnull » : 0 ligne). Le FINESS EJ est aussi présent. **`Numéro SIRET site` et `Numéro SIREN site` sont vides pour les officines** (0 ligne SA33 non vide via l'API tabulaire, ce qui est cohérent avec la FAQ ANS). Le SIRET se récupère donc **via FINESS**, chaîne RPPS → FINESS ET → SIRET (FINESS) → SIREN (RNE / SIRENE). `Identifiant technique de la structure` a la forme `F` + FINESS + date (ex. `F17001084701102026`).
- **Risques** :
  - **Évolution annoncée des extractions à partir du 2 novembre 2026** (contenu inconnu) et **arrêt de l'ancien ZIP fin 2026** : le schéma peut changer.
  - Fichier volumineux (833 Mo).
  - Données personnelles nominatives : soumises au RGPD même en open data (finalité, information des personnes, droit d'opposition, prospection B2B). À valider avec le DPO.
  - Licence Ouverte 2.0.
  - Plusieurs titulaires par officine (SEL/SNC) : il faut agréger.
- **À VÉRIFIER** :
  - Contenu de l'actualité du 2/11/2026 (nouveaux fichiers ou colonnes ?).
  - Fréquence officielle : quotidienne selon les métadonnées data.gouv (`frequency: daily`) ; heure de publication.
  - URL de base et version de l'API FHIR.
  - Support de `_lastUpdated` sur PractitionerRole.
  - Contenu de l'extraction « Correspondance MSSanté » (non examinée).
  - CGU Gravitee.
- **Recommandation d'usage dans le projet** : utiliser le **fichier `ps-libreacces-personne-activite`** (ou l'API tabulaire pour un test) comme source des **titulaires et adjoints par officine** : nombre de titulaires, nombre d'adjoints (proxy de taille), ancienneté et arrivée de nouveaux titulaires (signal de reprise). Jointure par `Numéro FINESS site`. Ingestion quotidienne avec diff. L'API FHIR n'est pas nécessaire pour le batch ; à garder pour des vérifications unitaires.

---

### Pappers (api.pappers.fr) – fournisseur privé
- **Statut** : ❌ impossible à vérifier sur la doc officielle. https://www.pappers.fr/api, /api/documentation et /api/tarifs renvoient **HTTP 403** aux outils automatisés. Seules la base URL et l'authentification ont été constatées.
- **Doc officielle** : https://www.pappers.fr/api ; https://www.pappers.fr/api/documentation ; https://www.pappers.fr/api/tarifs ; FAQ : https://www.pappers.fr/faq (non lues, 403).
- **Accès / authentification** : compte requis. Constaté : `GET https://api.pappers.fr/v2/entreprise?siren=…` sans jeton renvoie `401 {"message":"Veuillez indiquer votre api_token"}`. Le jeton se passe en paramètre `api_token` (un header est peut-être aussi accepté : À VÉRIFIER).
- **Endpoints ou fichiers utiles** : `/v2/entreprise` (constaté). Recherche, documents (comptes PDF, actes), et surveillance/notifications selon des sources secondaires (À VÉRIFIER).
- **Pagination** : À VÉRIFIER (paramètres de type `par_page` / `curseur` cités par des sources tierces, non confirmés).
- **Incrémental** : À VÉRIFIER (offre « surveillance » visible sur https://www.pappers.fr/surveillance, modalités inconnues).
- **Webhooks** : À VÉRIFIER (la surveillance suggère des notifications).
- **Quotas / rate limits** : À VÉRIFIER.
- **Coût** : À VÉRIFIER. Fonctionnement **par crédits**, avec abonnement mensuel et formule « pay as you go ». Une source secondaire d'octobre 2026 mentionne 100 crédits offerts à l'ouverture et l'arrêt de l'API une fois les crédits épuisés. Aucun prix confirmé.
- **Format des données** : JSON.
- **Champs qui nous intéressent** (À VÉRIFIER, non lus dans la doc) : `date_cloture_exercice`, `finances[]` (CA, résultat, etc.), `representants` / dirigeants, `beneficiaires_effectifs`, comptes et documents.
- **Risques** :
  - Fournisseur privé qui agrège INSEE, INPI et BODACC : **aucune donnée financière au-delà de ce que l'INPI publie** (la confidentialité s'applique pareil).
  - Coût variable selon le volume (~20 000 SIREN × rafraîchissements).
  - CGU de rediffusion à lire : la réutilisation et le stockage des données dans un produit tiers sont potentiellement restreints (À VÉRIFIER).
  - Dépendance commerciale.
- **À VÉRIFIER** : grille tarifaire actuelle, coût en crédits par endpoint, rate limit, champs exacts, webhooks de surveillance, clauses CGU sur le stockage et la revente.
- **Recommandation d'usage dans le projet** : **optionnel / fallback**. Les sources publiques gratuites couvrent l'essentiel : RNE INPI pour les bilans et la date de clôture, Recherche d'entreprises pour les dirigeants et CA/résultat. N'envisager Pappers que pour gagner du temps d'intégration (bilans déjà normalisés, surveillance) après lecture des CGU et un devis. Demander au client s'il a déjà un compte.

---

## B. Événements légaux, emploi et web

> Recherche faite le 2026-11-25. Les points marqués « testé » ont été vérifiés par des appels anonymes à l'API publique ce jour-là, en lecture seule. Aucun compte n'a été créé.
> Légende : ✅ vérifié sur source officielle ou par test · ⚠️ partiel · ❌ impossible / indisponible.

---

### BODACC (DILA) : API Opendatasoft « annonces-commerciales » et fichiers XML DILA
- **Statut** : ✅ vérifié. Les endpoints, champs, limites et filtres ont été testés en direct le 2026-11-25 (dernière parution présente : 2026-11-25, `data_processed` 2026-11-25T00:18Z, 51 527 852 annonces).
- **Doc officielle** :
  - Portail et API : https://bodacc-datadila.opendatasoft.com/explore/dataset/annonces-commerciales/ et la console/doc de l'API sur ce domaine : https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/console
  - Fiche API DILA (27/03/2026) : https://echanges.dila.gouv.fr/OPENDATA/BODACC/DILA_API-BODACC_Presentation_20260327.pdf
  - Fiche données DILA (27/03/2026, licence et périodicité) : https://echanges.dila.gouv.fr/OPENDATA/BODACC/DILA_BODACC_Presentation_20260327.pdf
  - Fichiers bruts : https://echanges.dila.gouv.fr/OPENDATA/BODACC/ (dossiers `FluxAnneeCourante/`, `FluxHistorique/`, `Documentation/`, `Modele/`)
  - Site : https://www.bodacc.fr
- **Accès / authentification** : anonyme, aucune clé requise (testé). Une clé Opendatasoft (`apikey`) n'est utile que pour un quota par compte. Non nécessaire ici.
- **Modifications → « Changement de structure » (ADR 0024, vu en direct le 2026-12-16)** : famille `modification`, champ `modificationsgenerales` (JSON en texte) avec un `descriptif` libre (« Modification survenue sur l'administration, la forme juridique. », « … sur le capital. », « transfert du siège social. »…). Environ 300 annonces par mois pour les pharmacies.
- **Dépôts des comptes → date de clôture d'exercice (ADR 0023, vérifié en direct le 2026-12-16)** : famille `dpc`, champ `depot` (JSON en texte) avec `dateCloture` (AAAA-MM-JJ) et `typeDepot`, SIREN dans `registre`. Lecture par l'endpoint `exports/json` (même filtre `where`, sans la limite des 10 000 résultats de `records`). Filtre plein texte `search('pharmacie') OR search('officine')` : 46 231 dépôts publiés depuis le 01/06/2024, 18 845 SIREN, soit **13 719 des 19 859 officines actives (69 %)**. Les autres sont surtout des entreprises individuelles (pas de dépôt de comptes) ou des sociétés dont l'annonce ne contient pas ces mots. La mention de confidentialité (`descriptif`) n'empêche pas la date de clôture.
- **Endpoints ou fichiers utiles** :
  - `GET https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/annonces-commerciales/records` : paramètres `select`, `where`, `group_by`, `order_by`, `limit`, `offset`, `refine`, `exclude` (testé).
  - `GET .../annonces-commerciales/exports/{json|csv|jsonl|parquet|xlsx…}` : export complet du résultat d'une requête, sans pagination (testé en `json`).
  - Schéma : `GET .../catalog/datasets/annonces-commerciales` (testé).
  - Fichiers DILA : `FluxAnneeCourante/RCS-B_BXB2026NNNN.taz`, un fichier par parution (archive compressée de XML). Les derniers vus sont `RCS-B_BXB20260222.taz` … `RCS-B_BXB20260226.taz`. Le XML est diffusé depuis 2008, avec un stock annuel.
- **Pagination** : `limit` ≤ 100 par appel et `offset + limit` ≤ 10 000. Testé : au-delà, l'API renvoie `InvalidRESTParameterError` (« … 10050 was found but <= 10000 is expected »). Au-delà de 10 000 lignes, utiliser `/exports`, qui n'est pas paginé.
- **Incrémental** : oui, par `dateparution` (type date) ou par `parution` (n° de bulletin `AAAANNNN`, par ex. `20260226`). Filtre `where=dateparution >= date'2026-11-18'` testé. Volume observé : environ 6 500 à 33 000 annonces par date de parution, toutes familles confondues.
- **Webhooks** : aucun mécanisme documenté (ni dans l'API Opendatasoft publique, ni dans les fiches DILA). Il faut interroger l'API (polling).
- **Quotas / rate limits** : en-têtes renvoyés pour un appel anonyme le 2026-11-25 : `X-RateLimit-Limit: 5000000`, `X-RateLimit-Remaining: 2105819`, `X-RateLimit-Reset: 2026-11-26 00:00:00+00:00`. Le quota est donc quotidien et semble partagé à l'échelle du domaine ou du dataset (en-têtes `X-RateLimit-dataset-*` exposés). Aucune page officielle ne précise le quota par IP (voir À VÉRIFIER).
- **Coût** : gratuit. La fiche API DILA indique : « L'API BODACC est utilisable gratuitement ».
- **Format des données** : JSON, CSV, Excel, Parquet via l'API. XML pour les fichiers DILA. Les champs structurés `listepersonnes`, `listeetablissements`, `jugement`, `acte`, `modificationsgenerales`, `radiationaurcs`, `depot`, `listeprecedentexploitant`, `listeprecedentproprietaire` et `divers` sont typés **text** : ce sont des chaînes JSON sérialisées qu'il faut parser côté client (`json.loads`). `registre` est un tableau de chaînes.
- **Champs qui nous intéressent** :
  - Liste complète (testée) : `id`, `publicationavis` (A/B/C), `parution`, `dateparution`, `numeroannonce`, `typeavis`/`typeavis_lib` (avis initial, rectificatif…), `familleavis`/`familleavis_lib`, `numerodepartement`, `departement_nom_officiel`, `region_code`, `region_nom_officiel`, `tribunal`, `commercant`, `ville`, `cp`, `registre`, `listepersonnes`, `listeetablissements`, `jugement`, `acte`, `modificationsgenerales`, `radiationaurcs`, `depot`, `listeprecedentexploitant`, `listeprecedentproprietaire`, `divers`, `parutionavisprecedent`, `url_complete`, `pdf_parution_subfolder`, `ispdf_unitaire`.
  - Valeurs de `familleavis` (agrégation testée, nombre d'annonces) : `vente` « Ventes et cessions » (901 656), `creation` « Créations » (6,7 M), `immatriculation` « Immatriculations » (738 708), `modification` « Modifications diverses » (8,6 M), `radiation` « Radiations » (4,3 M), `dpc` « Dépôts des comptes » (26,8 M), `collective` « Procédures collectives » (3,4 M), `conciliation` « Procédures de conciliation » (4 354), `retablissement_professionnel` (1 312), `divers` « Annonces diverses » (4 962), plus `inconnue` et `null` (résiduels).
  - **SIREN** : il n'existe pas de champ `numero_identification` de premier niveau. Le champ **`registre`** contient, pour chaque personne citée, le SIREN sous deux formes, par ex. `["131246530","131 246 530","451900815","451 900 815"]`. Dans une vente, on y trouve **l'acquéreur et le cédant**. Le détail se trouve dans `listepersonnes.personne.numeroImmatriculation.numeroIdentification` (avec `codeRCS`, `nomGreffeImmat`) et dans `listeprecedentproprietaire` / `listeprecedentexploitant`.
  - Ventes : `acte.vente.categorieVente` (par ex. « Mise en activité d'une société suite à achat »), `acte.dateCommencementActivite`, `acte.vente.dateEffet`, `listeetablissements.etablissement.origineFonds`, qui contient le **prix de cession en texte libre** (par ex. « acquis par achat au prix stipulé de 232000,00 euros »), puis `activite` et `adresse`.
  - Procédures collectives : `jugement.famille`, `jugement.nature`, `jugement.date`, `jugement.complementJugement`.
- **Filtre NAF 47.73Z** : ❌ **impossible.** Aucun champ NAF/APE n'existe dans le schéma (vérifié sur la liste complète des champs). Deux contournements :
  1. **Par SIREN connu** (recommandé) : `where=registre IN ('451900815','842386534')` fonctionne (testé).
  2. **Par texte** : `search(listeetablissements,'pharmacie')` (champ ciblé) ou `search('pharmacie')` (plein texte sur tous les champs). Testé sur 12 mois glissants, en plein texte « pharmacie » OU « officine » : vente 895, creation 818, immatriculation 121, modification 2 843, radiation 826, collective 706, conciliation 1, **dpc 18 735**. Les procédures collectives et les dépôts de comptes n'ont souvent pas de `listeetablissements`, donc pas d'activité : seul le nom (`commercant`) ou le SIREN permet de les rattacher. Le plein texte génère du bruit (par ex. « parapharmacie », fournisseurs, SCI dont le nom contient « pharmacie »).
- **Fréquence de publication** : la fiche DILA indique 5 parutions par semaine (« lundi-mardi, mercredi, jeudi, vendredi et samedi-dimanche »). C'est cohérent avec les dates observées (par ex. 17, 18, 19, 20, 22, 24, 25/11/2026). Bulletins : A (ventes, créations, immatriculations, procédures collectives, avis divers), B (modifications, radiations), C (dépôts des comptes). Attention : la fiche *API* indique « mise à jour hebdomadaire », ce qui contredit l'observation (données du jour présentes le jour même). Voir À VÉRIFIER.
- **Risques** (CGU, licence, fiabilité) :
  - Licence : **Licence Ouverte v2.0** (fiche DILA). Mention obligatoire de la paternité (« bodacc.fr/DILA »), de l'URL longue de téléchargement, ainsi que du nom et de la date du fichier. Le champ `license` des métadonnées Opendatasoft est vide ; c'est la fiche DILA qui fait foi.
  - Données personnelles : les noms de gérants et de personnes physiques sont présents (`administration`, entrepreneurs individuels). La fiche DILA rappelle que le réutilisateur reste soumis à la loi Informatique et Libertés / RGPD (document « Avertissement »). Il faut donc faire une analyse d'intérêt légitime et minimiser les données.
  - Fiabilité : les champs imbriqués sont du texte libre. Le prix de vente n'est pas normalisé. Des avis rectificatifs existent (`typeavis`, `parutionavisprecedent`). Les dates de `dateparution` sont « décalées » (samedi-dimanche).
- **À VÉRIFIER** :
  - Quota anonyme exact par IP/jour. Seul le compteur global 5 000 000/jour a été observé dans les en-têtes ; aucune doc DILA ne le précise.
  - Contradiction entre la fiche API (« hebdomadaire ») et l'observation (quotidien les jours de parution).
  - Contenu exact et XSD des fichiers `.taz` (dossiers `Documentation/` et `Modele/` non ouverts).
  - Syntaxe ODSQL officielle : la doc Opendatasoft (désormais « Huwise », https://help.opendatasoft.com/apis/ods-explore-v2/) n'a pas pu être lue (page JS). La syntaxe ci-dessous a été validée par les tests, pas par la doc.
- **Exemple de requête ODSQL** (testé le 2026-11-25, 16 résultats) : ventes et cessions des 7 derniers jours dont l'établissement mentionne pharmacie ou officine.
  ```
  GET https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/annonces-commerciales/records
    ?where=familleavis='vente' AND dateparution>=date'2026-11-18' AND (search(listeetablissements,'pharmacie') OR search(listeetablissements,'officine'))
    &select=id,dateparution,commercant,registre,cp,ville,listeetablissements,acte,listeprecedentproprietaire
    &order_by=dateparution desc
    &limit=100
  ```
  En version relative, sans date en dur : `dateparution >= now(days=-7)`. Cette syntaxe n'a pas été testée ici, donc à vérifier ; à défaut, calculer la date côté client.
  Pour un volume plus important : même `where` sur `/exports/jsonl`.
  Suivi des officines connues : `where=registre IN ('<siren1>','<siren2>',…) AND dateparution>=date'…'`, par lots d'environ 200 SIREN à cause de la longueur d'URL.
- **Stratégie de rattachement annonce → SIREN → officine** :
  1. **Référentiel maître** : les ~20 000 officines, avec SIREN/SIRET (SIRENE, NAF 47.73Z) et n° FINESS. Le SIREN est la clé de jointure.
  2. **Ingestion quotidienne exhaustive** : télécharger chaque jour, via `/exports/jsonl`, toutes les annonces de la dernière `dateparution` (≈ 7 000 à 33 000 lignes). On évite ainsi la limite d'URL des `IN (…)` et le plafond de 10 000. Le curseur est `max(dateparution)` déjà ingéré, avec un recouvrement de 7 jours pour capter les rectificatifs. Dédoublonnage par `id`.
  3. **Jointure locale** : pour chaque SIREN du tableau `registre` (normaliser en gardant les éléments de 9 chiffres sans espace), faire la correspondance avec le référentiel.
     - Vente : le **cédant** (`listeprecedentproprietaire`) correspond en général à une officine connue, ce qui signale un « changement de titulaire ». L'**acquéreur** est souvent un SIREN nouveau (SELARL/SELAS créée pour l'achat), à ajouter au référentiel puis à confirmer via SIRENE (NAF 47.73Z, SIRET de l'établissement à l'adresse du fonds).
     - Création / immatriculation d'un SIREN inconnu : candidat « nouvelle officine ou reprise », à valider par le texte de `activite` et l'adresse.
  4. **Repli si aucun SIREN connu** : filtre textuel (`pharmacie|officine|pharmacien` dans `listeetablissements.etablissement.activite` ou dans `commercant`), puis géocodage de l'adresse de l'établissement (BAN, voir plus bas) et rapprochement spatial et textuel avec l'officine la plus proche (même `citycode`, distance < 30 m). Le résultat est marqué « à confirmer ».
  5. **Typage des événements pour le scoring** : `vente` (cession, avec prix si présent), `collective` (redressement/liquidation selon `jugement.nature`), `conciliation`, `radiation`, `modification` (transfert, changement de gérant), `dpc` (simple signal d'activité ; à ne pas sur-pondérer).
- **Implémenté (2026-11-30)** : `packages/connectors/src/bodacc.ts`. Requête plein texte « pharmacie » / « officine » sur les familles `vente` et `collective`, 90 jours d'historique au premier passage, puis curseur par `dateparution` avec 7 jours de recouvrement. Rattachement par SIREN (`registre`). Premier passage réel : 412 annonces, **210 cessions sur 199 officines**, 20 redressements, 39 officines en procédure collective. Limite connue : une procédure collective dont l'annonce ne contient ni « pharmacie » ni « officine » (par ex. « SELARL DUPONT ») n'est pas vue. Le contournement prévu, `registre IN (…)` par lots de SIREN connus, reste à faire.
- **Recommandation d'usage dans le projet** : source n°1 pour les événements légaux (cessions, procédures). Utiliser l'API Opendatasoft `/exports` en job quotidien (lundi au samedi), avec jointure par SIREN. Garder les fichiers `.taz` DILA uniquement pour un rechargement historique massif (depuis 2008), si nécessaire. Afficher la mention de licence (bodacc.fr/DILA).

---

### France Travail : API Offres d'emploi v2
- **Statut** : ❌ impossible en l'état (non accessible en libre-service). La fiche officielle data.gouv.fr de France Travail indique : « L'API Offre d'emploi de France Travail n'est actuellement plus exposée sur www.francetravail.io le temps d'une analyse des modalités de distribution et de réutilisation du service ». Motif invoqué : des « usages automatisés massifs par certaines solutions d'intelligence artificielle ». L'accès se fait uniquement sur demande via le formulaire de contact.
- **Doc officielle** :
  - Fiche dataservice (France Travail sur data.gouv.fr) : https://www.data.gouv.fr/dataservices/api-offres-demploi (API JSON : https://www.data.gouv.fr/api/1/dataservices/?q=offres%20d%27emploi)
  - Portail : https://francetravail.io (SPA JavaScript, non lisible sans navigateur) ; contact : https://francetravail.io/contact
  - Alternative open data (fichier, trimestriel, Licence Ouverte, dernière mise à jour 03/07/2026) : https://www.data.gouv.fr/datasets/offres-demploi-diffusees-a-france-travail
- **Accès / authentification** : accès « restricted » selon data.gouv.fr. Historiquement, l'authentification se fait en OAuth2 `client_credentials` sur une application francetravail.io. Le scope (`api_offresdemploiv2 o2dsoffre`) et l'URL du token ne sont pas confirmables aujourd'hui (doc non publiée). L'endpoint répond toujours `401` sans jeton (testé : `https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search`).
- **Endpoints ou fichiers utiles** : `GET https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search` (existe, renvoie 401), `/offres/{id}` et les référentiels (`/referentiel/...`), d'après la description data.gouv : recherche paginée, détail d'une offre, référentiels lieux, secteurs, contrats, formations et métiers.
- **Pagination** : historiquement `range=0-149` (150 par appel), avec un plafond d'index autour de 3 149. **Non confirmé** sur une doc officielle à jour.
- **Incrémental** : historiquement `minCreationDate`/`maxCreationDate` ou `publieeDepuis`. **Non confirmé.**
- **Webhooks** : aucun documenté.
- **Quotas / rate limits** : « 10 appels / seconde » (fiche data.gouv.fr). Disponibilité affichée : 99,8 %.
- **Coût** : historiquement gratuit sous contrat de licence. Aucun tarif publié. À confirmer avec France Travail.
- **Format des données** : JSON.
- **Champs qui nous intéressent** : intitulé, `romeCode`, lieu (commune/département), `entreprise.nom`, `codeNAF`, `secteurActivite`, `dateCreation`, type de contrat, et peut-être `entreprise.siret`. **Non confirmés.** La présence du SIRET était partielle dans la v2 (souvent absent pour les offres de partenaires ou les employeurs anonymes).
- **Filtres métier** : codes ROME **J1202** (Pharmacie / pharmacien) et **J1307** (Préparation en pharmacie). Ils existent dans les fiches ROME reprises par des tiers (ADEM : https://rome.adem.etat.lu/pdf/modified/J1202_ADEM.pdf, https://rome.adem.etat.lu/pdf/modified/J1307_ADEM.pdf). Leur validité dans le référentiel **ROME 4.0** n'est pas confirmée sur une page France Travail. Le filtre `codeNAF=47.73Z` (paramètre historique de la v2) n'est pas non plus confirmable.
- **Risques** (CGU, licence, fiabilité) : service suspendu, et l'accès dépend d'un accord explicite de France Travail. Les conditions de réutilisation sont durcies, avec un risque de refus pour un usage commercial de lead scoring. Le SIRET étant souvent absent, le rattachement à l'officine demandera un rapprochement nom + commune.
- **À VÉRIFIER** : tout le contrat technique (scope, token, `range`, plafond 3 149, filtres `codeNAF`/`codeROME`, présence de `entreprise.siret`), les CGU et le coût. Tout cela ne peut être confirmé que si France Travail rouvre l'accès ou répond au formulaire de contact. Vérifier aussi la correspondance J1202/J1307 dans le ROME 4.0.
- **Recommandation d'usage dans le projet** : ne pas mettre l'API dans le chemin critique du MVP. Demander l'accès via https://francetravail.io/contact (c'est au client de décider et d'envoyer la demande). En attendant, utiliser éventuellement le fichier trimestriel data.gouv.fr comme signal « recrute » (granularité et champs à examiner). Le signal « l'officine recrute un pharmacien ou un préparateur » reste intéressant mais secondaire.

---

### Google Places API (New)
- **Statut** : ✅ vérifié (endpoints, SKU par champ, prix, politiques de stockage, CGU), avec un **risque CGU bloquant** pour un affichage sur MapLibre (voir Risques).
- **Doc officielle** :
  - Text Search : https://developers.google.com/maps/documentation/places/web-service/text-search
  - Place Details : https://developers.google.com/maps/documentation/places/web-service/place-details
  - Tarifs : https://developers.google.com/maps/billing-and-pricing/pricing
  - Politiques (cache, attribution) : https://developers.google.com/maps/documentation/places/web-service/policies
  - CGU : https://cloud.google.com/maps-platform/terms (versions récentes listées : 26/08/2026, 23/06/2026…)
- **Accès / authentification** : clé API dans l'en-tête `X-Goog-Api-Key`, plus un **compte Google Cloud avec facturation activée**. L'en-tête `X-Goog-FieldMask` est obligatoire (pas de masque par défaut ; `*` déconseillé en production).
- **Endpoints ou fichiers utiles** :
  - `POST https://places.googleapis.com/v1/places:searchText` (`textQuery`, `includedType:"pharmacy"` + `strictTypeFiltering`, `regionCode:"FR"`, `languageCode:"fr"`, `locationBias` cercle ≤ 50 000 m ou rectangle).
  - `GET https://places.googleapis.com/v1/places/{PLACE_ID}`.
- **Pagination** : Text Search renvoie 20 résultats max par page (`pageSize` 1 à 20), avec **60 résultats max au total** via `pageToken`. Il ne sert donc pas d'énumérateur. Il faut faire une requête par officine (nom + adresse).
- **Incrémental** : aucun. Il faut ré-interroger Place Details par `place_id`. Les champs `movedPlace`/`movedPlaceId` (SKU IDs Only) signalent un déménagement.
- **Webhooks** : aucun.
- **Quotas / rate limits** : quotas par minute configurables dans la console Cloud (valeur par défaut non relevée, voir À VÉRIFIER). Les plafonds gratuits sont **mensuels par SKU** (voir Coût).
- **Coût** (grille officielle, tranche 0 à 100 000 événements/mois, USD pour 1 000) :

  | SKU | Gratuit / mois | Prix /1000 |
  |---|---|---|
  | Text Search Essentials (IDs Only) | illimité | 0 |
  | Text Search Pro | 5 000 | 32 $ |
  | Text Search Enterprise | 1 000 | 35 $ |
  | Place Details Essentials (IDs Only) | illimité | 0 |
  | Place Details Essentials | 10 000 | 5 $ |
  | Place Details Pro | 5 000 | 17 $ |
  | Place Details Enterprise | 1 000 | 20 $ |
  | Place Details Enterprise + Atmosphere | 1 000 | 25 $ |

  La facturation se fait **au SKU le plus élevé déclenché par le field mask**.
  - SKU par champ : `id` → IDs Only. `formattedAddress`, `location` → Essentials. **`displayName`, `businessStatus`, `googleMapsUri`, `primaryType` → Pro.** **`regularOpeningHours`, `currentOpeningHours`, `nationalPhoneNumber`, `websiteUri`, `rating`, `userRatingCount` → Enterprise.**
  - Côté Text Search, IDs Only ne renvoie que `places.id`, `places.name`, `places.attributions`, `places.movedPlace(Id)` et `nextPageToken`.

  **Estimation pour 20 000 officines** (hypothèses : un seul compte de facturation, tranche 0 à 100 000, hors TVA et change) :
  - *Lookup initial, option A* : Text Search **Pro** (`places.id,places.displayName,places.formattedAddress,places.businessStatus`) pour contrôler la correspondance. (20 000 − 5 000) × 32 $/1000 = **≈ 480 $ une fois.**
  - *Lookup initial, option B* : Text Search IDs Only (gratuit), puis Place Details Pro pour vérifier. (20 000 − 5 000) × 17 $/1000 = **≈ 255 $**. Ce coût se confond avec le premier rafraîchissement mensuel, car le plafond gratuit de 5 000 est partagé par SKU et par mois.
  - *Rafraîchissement mensuel de `businessStatus`* : Place Details **Pro** (`id,businessStatus`). 15 000 appels facturés × 17 $/1000 = **≈ 255 $/mois (≈ 3 060 $/an)**.
  - *Si on ajoute `regularOpeningHours`* : bascule en Enterprise. (20 000 − 1 000) × 20 $/1000 = **≈ 380 $/mois**.
  - *Ordre de grandeur total, première année* : ≈ 3 300 à 3 550 $ (Pro seul), ou ≈ 4 600 à 4 800 $ avec les horaires.
- **Format des données** : JSON (REST).
- **Champs qui nous intéressent** : `id` (place_id), `businessStatus` (`OPERATIONAL`, `CLOSED_TEMPORARILY`, `CLOSED_PERMANENTLY`), `displayName`, `formattedAddress`, `location`, `regularOpeningHours`, `movedPlaceId`, `googleMapsUri`.
- **Risques** (CGU, licence, fiabilité) :
  - **Stockage** : seul le **place ID** est exempté (« You can therefore store place ID values indefinitely »). Les lat/lng peuvent être mis en cache **30 jours consécutifs maximum**. Tout le reste est interdit au stockage. CGU §3.2.3(a) « No Scraping » : interdiction de « pre-fetch, index, store… » et de « copy and save business names, addresses ». **Stocker `businessStatus` ou les horaires dans notre base de scoring n'est pas autorisé tel quel.** Seul un usage à la volée (ou une donnée dérivée) est possible, avec avis juridique.
  - **Carte** : CGU §3.2.3(e) « No Use With Non-Google Maps ». Exemple cité : ne pas « display or use Places content on a non-Google Map ». **Afficher des données Places sur une carte MapLibre est interdit.**
  - Attribution « Google Maps » obligatoire partout où le contenu est affiché.
  - Fiabilité : le statut est déclaratif et participatif. Une officine fermée peut rester `OPERATIONAL`, et le taux de correspondance nom/adresse n'est pas garanti.
- **À VÉRIFIER** :
  - Quotas QPM par défaut de Places API (New).
  - Interprétation juridique : l'utilisation de `businessStatus` comme feature de scoring, stockée ou dérivée, est-elle permise ?
  - Le plafond gratuit « par SKU » est-il cumulé au niveau du compte de facturation ou par projet ? Les prix sont en USD et facturés selon la devise du compte.
- **Recommandation d'usage dans le projet** : à utiliser **en option et de manière limitée**. Stocker uniquement le `place_id`. Interroger `businessStatus` à la volée, ou en batch uniquement pour générer une alerte « fermeture probable à vérifier » sans persister la valeur Google, après validation juridique. Ne jamais afficher de contenu Places sur la carte MapLibre. Pour l'ouverture/fermeture, privilégier les sources ouvertes (SIRENE état administratif, FINESS, BODACC radiations/procédures).

---

### Contours géographiques et géocodage (geo.api.gouv.fr, IGN Admin Express, france-geojson, Géoplateforme / BAN)
- **Statut** : ⚠️ partiel. Les endpoints, millésimes, tailles et limites de débit ont été vérifiés. Il manque la licence explicite de geo.api.gouv.fr et la date de décommissionnement effective d'api-adresse.
- **Doc officielle** :
  - geo.api.gouv.fr : https://geo.api.gouv.fr/decoupage-administratif/communes
  - IGN Admin Express (fiche redirigée vers cartes.gouv.fr) : https://cartes.gouv.fr/rechercher-une-donnee/dataset/IGNF_ADMIN-EXPRESS ; téléchargement : https://data.geopf.fr/telechargement/resource/ADMIN-EXPRESS-COG-CARTO-PE
  - france-geojson : https://github.com/gregoiredavid/france-geojson
  - Géocodage Géoplateforme : https://cartes.gouv.fr/aide/fr/guides-utilisateur/utiliser-les-services-de-la-geoplateforme/geocodage/ ; capacités : https://data.geopf.fr/geocodage/getcapabilities
  - Ancienne API Adresse (annonce de migration) : https://adresse.data.gouv.fr/outils/api-doc/adresse
- **Accès / authentification** : tous ces services sont anonymes, sans clé.
- **Endpoints ou fichiers utiles** :
  - geo.api.gouv.fr : `/communes?codePostal=…&fields=…&format=geojson&geometry=contour|centre|mairie|bbox`, `/departements/{code}/communes`, `/epcis/{code}/communes`. Testé : **`/departements/{code}` ne renvoie pas de contour** (seulement `nom`, `code`, `codeRegion`). Les contours ne sont disponibles qu'au niveau commune. Paris (communes avec contour) pèse environ 11,5 Ko.
  - IGN **ADMIN EXPRESS COG-CARTO PE** (petite échelle, généralisé pour la cartographie) édition **4.0, millésime 2026-01-01**, disponible en `GEOPARQUET_WGS84G_FRA`, `FLATGEOBUF_WGS84G_FRA` et `GPKG_LAMB93_FXX` (listé le 2026-11-25 sur data.geopf.fr). Les variantes COG-CARTO (pleine précision) et COG existent aussi.
  - france-geojson (fichiers à la racine, tailles relevées via l'API GitHub) : `departements-version-simplifiee.geojson` 569 Ko, `regions-version-simplifiee.geojson` 225 Ko, `communes-version-simplifiee.geojson` 19,3 Mo, `communes.geojson` 45 Mo, `departements.geojson` 3,4 Mo.
  - Géocodage : `GET https://data.geopf.fr/geocodage/search?q=…&index=address` (testé : renvoie un GeoJSON avec `banId`, `citycode`, `score`), `/reverse`, et `POST https://data.geopf.fr/geocodage/search/csv` (l'endpoint existe : HTTP 400 sans fichier).
- **Pagination** : sans objet (`limit` sur la recherche, 10 par défaut).
- **Incrémental** : Admin Express est millésimé (une édition par an pour PE, au 1er janvier). Le moteur de géocodage est mis à jour depuis la BAN « deux fois par semaine » (adresse.data.gouv.fr).
- **Webhooks** : aucun.
- **Quotas / rate limits** : géocodage **50 requêtes/s par IP** (Géoplateforme et adresse.data.gouv.fr). Dépassement → HTTP 429 avec blocage de 5 s (`retry-after`). En CSV synchrone : fichiers UTF-8 de **moins de 50 Mo ou 200 000 lignes**. Géocodage asynchrone (« projets ») : jusqu'à 1 Go. geo.api.gouv.fr : limite non documentée sur la page consultée.
- **Coût** : gratuit.
- **Format des données** : GeoJSON (geo.api, france-geojson, géocodage). GeoParquet, FlatGeobuf, GPKG et SHP (Admin Express).
- **Champs qui nous intéressent** : codes INSEE commune/département/région, contour. Pour le géocodage : `label`, `score`, `banId`, `citycode`, `postcode` et les coordonnées.
- **Risques** (CGU, licence, fiabilité) :
  - Admin Express et géocodage : licence Etalab 2.0 (« contenu du site sous licence etalab-2.0 » pour cartes.gouv.fr ; Admin Express est sous Licence Ouverte selon le README de france-geojson).
  - **france-geojson est figé** : millésime IGN/INSEE **2018**, dernier push le 2022-12-02, aucune licence déclarée dans les métadonnées GitHub. Les fusions de communes depuis 2018 ne sont donc pas prises en compte.
  - api-adresse.data.gouv.fr : la page indique « sera décommissionnée fin janvier 2026 ». Elle répondait **encore 200** le 2026-11-25, mais il ne faut pas s'appuyer dessus.
- **À VÉRIFIER** :
  - Licence et source des contours de geo.api.gouv.fr (non indiquées sur la page).
  - Tailles exactes des fichiers Admin Express PE 2026.
  - Paramètres du POST CSV (colonnes, `columns`, `citycode`) dans le Swagger Géoplateforme.
- **Recommandation d'usage dans le projet** :
  - **Carte MapLibre** : partir d'**ADMIN EXPRESS COG-CARTO PE 2026** (GeoParquet ou FlatGeobuf WGS84), simplifier avec mapshaper ou tippecanoe, puis servir en **PMTiles / vector tiles** (départements et régions en GeoJSON léger, communes en tuiles). france-geojson convient seulement pour un prototype (2018, risque de codes INSEE obsolètes).
  - geo.api.gouv.fr sert au lookup à la volée (code postal → communes).
  - **Géocodage et normalisation des adresses** : `data.geopf.fr/geocodage/search/csv` en batch (20 000 lignes, sous la limite de 200 000), puis conserver `banId`, `citycode` et `score`, avec revue manuelle quand le score est inférieur à 0,7.

---

### Agents de veille web (presse locale : « reprise de pharmacie », « nouvelle pharmacie »)
- **Statut** : ⚠️ partiel. Les statuts de Google CSE, Bing et Brave ont été vérifiés. Les flux RSS Google Alertes ne sont pas confirmés sur la page d'aide officielle.
- **Doc officielle** :
  - Google Custom Search JSON API : https://developers.google.com/custom-search/v1/overview
  - Bing Search APIs (retrait) : https://learn.microsoft.com/en-us/lifecycle/announcements/bing-search-api-retirement
  - Brave Search API : https://brave.com/search/api/
  - Google Alertes (aide) : https://support.google.com/websearch/answer/4815696?hl=fr
- **Accès / authentification** :
  - Google CSE : **fermée aux nouveaux clients** ; les clients existants ont jusqu'au **1er janvier 2027** pour migrer. Google oriente vers Vertex AI Search (jusqu'à 50 domaines ; recherche web complète « contacter Google »).
  - Bing Search API v7 : **retirée le 11 août 2025**. Le remplaçant, « Grounding with Bing Search », passe par Azure AI Agents et ne renvoie pas de résultats bruts exploitables.
  - Brave : clé API avec crédits prépayés (carte bancaire demandée). Création de compte requise ; non faite.
- **Endpoints ou fichiers utiles** : Brave Search API (web + news inclus dans le plan « Search »). Google Alertes n'a pas d'API.
- **Pagination** : non vérifiée.
- **Incrémental** : par requête datée et dédoublonnage par URL côté client.
- **Webhooks** : aucun.
- **Quotas / rate limits** : Brave « Search » 50 requêtes/s. Google CSE (clients existants) : 100 requêtes/jour gratuites, puis jusqu'à 10 000/jour.
- **Coût** : Brave « Search » 5 $/1000 requêtes, avec 5 $ de crédits gratuits par mois. La page affiche aussi « Up to $20 in free calls every month », une incohérence à vérifier. Brave « Answers » : 4 $/1000 + 5 $/M tokens. Google CSE : 5 $/1000 (clients existants uniquement, jusqu'à fin 2026). Ordre de grandeur pour nous : 20 requêtes/jour (mots-clés × régions) ≈ 600/mois ≈ 3 $/mois sur Brave.
- **Format des données** : JSON.
- **Champs qui nous intéressent** : titre, URL, extrait, date, source. Ensuite extraction (LLM) du nom de l'officine et de la commune, puis rapprochement avec le référentiel.
- **Risques** (CGU, licence, fiabilité) :
  - Brave : stocker les résultats n'est autorisé qu'avec un plan sur mesure (FAQ : « contact sales »). Il faut donc conserver uniquement nos extractions dérivées et l'URL, sous réserve d'avis juridique.
  - Presse : droit voisin des éditeurs. Ne stocker ni republier les articles ; lien et faits seulement.
  - Bruit élevé : homonymes, annonces de cabinets de transaction.
- **À VÉRIFIER** :
  - Livraison des Google Alertes en flux RSS : l'option existe dans l'UI selon l'usage courant, mais la page d'aide consultée ne mentionne que l'e-mail.
  - Couverture FR et presse locale de Brave News.
  - Conditions exactes de stockage chez Brave.
  - Tarifs Vertex AI Search.
- **Recommandation d'usage dans le projet** : traiter ce signal comme faible et complémentaire. MVP : Brave Search API (requêtes FR datées, par exemple « reprise pharmacie » + département), avec un budget de quelques $/mois. Ne pas démarrer sur Google CSE (fermée) ni sur Bing (retirée). Les annonces de cession étant légalement publiées au BODACC (et dans les JAL cités dans `acte.vente.publiciteLegale`), BODACC reste la source de vérité ; la veille web sert surtout aux « nouvelles pharmacies » (transferts, ouvertures) et au contexte.

---

## C. CRM et outils internes

> Recherche documentaire du 2026-11-25. Sources : documentation officielle des éditeurs (developers.hubspot.com, developers.brevo.com, developer.calendly.com, airtable.com/developers, support.airtable.com) et, quand c'est indiqué, une publication d'un employé sur le forum communautaire officiel de Calendly. Aucune connexion à un compte. Tout point non confirmé sur une page officielle est marqué « À VÉRIFIER ».

---

### HubSpot
- **Statut** : ⚠️ partiel. Auth, rate limits, Search, webhooks et scopes CRM sont confirmés. La plateforme développeur est en pleine transition (Service Keys en bêta, projets versionnés, API datées 2026-03), et l'accès aux visites de pages reste flou côté abonnement et scopes.
- **Doc officielle** :
  - Private apps (legacy) : https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/overview
  - Fin de création des private apps legacy : https://developers.hubspot.com/changelog/legacy-private-app-creation-sunset
  - Service Keys (bêta publique) : https://developers.hubspot.com/changelog/service-keys
  - Nouvelle plateforme développeur : https://developers.hubspot.com/docs/apps/developer-platform/overview
  - Migration d'une private app vers un projet : https://developers.hubspot.com/docs/apps/developer-platform/build-apps/migrate-an-app/migrate-an-existing-private-app
  - Limites d'usage : https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines
  - CRM Search : https://developers.hubspot.com/docs/api-reference/search/guide
  - Webhooks (legacy) : https://developers.hubspot.com/docs/api-reference/legacy/webhooks/guide
  - Validation des signatures : https://developers.hubspot.com/docs/apps/legacy-apps/authentication/validating-requests
  - Scopes : https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/scopes
  - Events API (visites de pages) : https://developers.hubspot.com/docs/api-reference/event-analytics/guide
  - Soumissions de formulaires (v1 legacy) : https://developers.hubspot.com/docs/api-reference/legacy/marketing/forms/v1/get-form-integrations-v1-submissions-forms-form_guid
  - API legacy et versionnage daté : https://developers.hubspot.com/docs/api-reference/legacy/overview
- **Accès / authentification** :
  - Jeton dans l'en-tête `Authorization: Bearer <token>`. HubSpot recommande une rotation tous les 6 mois (page des private apps).
  - **Private apps legacy** : on ne peut plus en créer depuis le **26/10/2026** pour les comptes existants et depuis le **28/09/2026** pour les comptes créés à partir de cette date. Les apps existantes continuent de fonctionner, mais n'ont pas accès aux nouvelles fonctionnalités.
  - **Service Keys** : en bêta publique depuis le 10/02/2026, elles sont présentées comme le remplaçant des private apps legacy pour les intégrations système à système d'un seul compte (BI, entrepôt de données, reporting interne). On les crée dans Paramètres > Intégrations > Service Keys. Elles sont liées aux projets **2026.09 ou ultérieurs**. Elles offrent une rotation avec 7 jours de grâce et une journalisation intégrée. **Elles ne prennent pas en charge les webhooks** (« Service Keys do not support webhooks »).
  - **Apps de projet** (CLI `hs project create --distribution private --auth static`) : versions de plateforme 2025.2, 2026.03 et 2026.09. Le token est statique et l'app installée sur un seul compte. Les webhooks y sont pris en charge.
  - **API datées** : HubSpot recommande les API **2026-03** pour toute nouvelle intégration (chemin du type `/crm/objects/2026-03/contacts`). Les API v1 à v4 sont « legacy » et « will be deprecated in a future release », sans date annoncée.
- **Scopes minimum (moindre privilège)** :
  - **Lecture** :
    - `crm.objects.contacts.read`, `crm.objects.companies.read`, `crm.objects.deals.read` (tous comptes).
    - `crm.schemas.contacts.read`, `crm.schemas.companies.read` et `crm.schemas.deals.read`, pour lire les propriétés. `crm.schemas.custom.read` est réservé à Enterprise.
    - `crm.objects.owners.read`.
    - `forms`, qui couvre les API forms legacy et v3.
    - `crm.objects.meetings.read`, cité par une page de référence des meetings mais pas vérifié page par page.
  - **Écriture optionnelle (derrière le flag)** : `crm.objects.contacts.write`, plus `crm.objects.companies.write` et `crm.objects.deals.write` selon le besoin. Les scopes d'écriture ne doivent être ajoutés que si le flag est activé, idéalement avec un token distinct.
  - Ne pas utiliser `crm.objects.appointments.read` pour les rendez-vous commerciaux : ce scope couvre les « appointments », un autre objet que les meetings.
  - Le scope de l'Events API (visites de pages) n'est pas documenté : la section est vide sur la page.
- **Endpoints de lecture utiles** :
  - Objets : `GET /crm/v3/objects/{contacts|companies|deals|meetings}` (liste et lecture unitaire), `POST /crm/v3/objects/{type}/batch/read`. Équivalent daté : `/crm/objects/2026-03/{type}`.
  - Recherche : `POST /crm/v3/objects/{type}/search`.
  - Associations v4 : `GET /crm/v4/objects/{from}/{id}/associations/{to}` et `POST /crm/v4/associations/{from}/{to}/batch/read`. Les chemins viennent de la référence v4 ; les limites spécifiques aux associations, signalées comme « plus strictes », sont À VÉRIFIER.
  - Propriétés : `GET /crm/v3/properties/{objectType}` pour découvrir dynamiquement les propriétés.
  - Visites de pages : `GET /events/v3/events?objectType=contact&objectId={id}&eventType=e_visited_page`, avec les filtres `occurredAfter`/`occurredBefore` et `properties=hs_url…`. `GET /events/v3/events/event-types` liste les types.
  - Formulaires : `GET /form-integrations/v1/submissions/forms/{form_guid}` (legacy v1, `limit` de 50 au maximum, pagination `after`, ordre antichronologique). L'API Forms v3 gère les formulaires mais pas la lecture des soumissions.
  - Propriétés agrégées de contact `hs_analytics_*` (nombre de pages vues, première et dernière visite, source) : lisibles comme toute propriété de contact.
- **Pagination** :
  - Listes : curseur `after` (`paging.next.after`).
  - Search : `limit` de 10 par défaut et 200 au maximum, curseur `after`, **10 000 résultats au maximum par requête** (au-delà, erreur 400).
- **Incrémental** :
  - Search filtré sur la date de modification (`GTE`/`BETWEEN`, timestamps en ms). Pour les contacts, la propriété par défaut est `lastmodifieddate` ; pour les autres objets, c'est `hs_lastmodifieddate`.
  - Trier par date de modification et découper en fenêtres temporelles pour rester sous 10 000 résultats par fenêtre.
  - Délai d'indexation : « It may take a few moments » avant qu'un objet modifié apparaisse. Prévoir un recouvrement de fenêtre.
  - Les objets archivés n'apparaissent pas dans Search.
  - Events API : `occurredAt` est la date de l'action, pas celle de sa disponibilité. Des événements rétroactifs peuvent donc arriver. Il faut réinterroger par contact plutôt qu'avec une fenêtre glissante.
- **Webhooks** (événements, signature, plan requis) :
  - Événements v3 : `contact|company|deal.creation`, `.deletion`, `.propertyChange` (une seule propriété par abonnement), `.associationChange`, `.merge`, `.restore`, ainsi que `contact.privacyDeletion`. **Aucun type `meeting.*`** sur la page legacy. Le format générique (`object.propertyChange`) est utilisé par les apps de projet.
  - Le scope de lecture de l'objet concerné est requis.
  - Disponibilité :
    - **Private apps legacy** : oui, mais configurables uniquement dans l'interface de l'app, pas par API.
    - **Apps de projet** : oui (v3 et v4).
    - **Service Keys** : non.
  - Livraison : lots de 100 événements au maximum, 10 requêtes concurrentes par défaut, jusqu'à 10 nouvelles tentatives sur 24 h (erreurs de connexion, réponse au-delà de 5 s, codes 4xx/5xx). Limite de 1 000 abonnements par app.
  - Signature v3 : en-têtes `X-HubSpot-Signature-v3` et `X-HubSpot-Request-Timestamp`. HMAC-SHA256 (clé : secret de l'app) de `method + uri + body + timestamp`, encodé en Base64. Rejeter les requêtes de plus de 5 minutes et comparer en temps constant. La page précise que cette procédure vaut pour les apps legacy ; les apps de la nouvelle plateforme suivent un autre article.
  - Aucune exigence d'abonnement payant n'est mentionnée pour les webhooks.
- **Quotas / rate limits** (private apps legacy et apps 2025.2/2026.03 en distribution `private` ; la limite par 10 s s'applique à chaque app, la limite journalière au compte) :

  | Abonnement | Par 10 s (par app) | Par jour (par compte) |
  |---|---|---|
  | Free et Starter | 100 | 250 000 |
  | Professional | 190 | 625 000 |
  | Enterprise | 190 | 1 000 000 |
  | Avec l'option API Limit Increase | 250 (la page des private apps indique 200) | +1 000 000 par extension, 2 extensions au maximum |

  - CRM Search : **5 requêtes/s par compte**. Les réponses Search ne contiennent pas d'en-têtes de rate limit.
  - Les erreurs (429 comprises) doivent rester sous 5 % des appels quotidiens. Le compteur journalier repart à minuit, fuseau horaire du compte.
- **Coût / plan nécessaire** :
  - L'API CRM est accessible sur tous les abonnements, Free compris. Seul le quota varie.
  - `crm.schemas.custom.read` (objets personnalisés) est réservé à Enterprise.
  - L'abonnement nécessaire pour lire les événements `e_visited_page` n'est pas documenté. La doc précise que la liste des types d'événements est renvoyée même pour ceux que le compte ne peut pas recevoir.
- **Format des données** :
  - JSON. Les propriétés sont des chaînes dans `properties` (dates en ISO 8601 ou en ms selon le contexte).
  - Les identifiants sont numériques mais transmis sous forme de chaînes.
  - Les associations ont un `associationTypeId` et un label (v4).
- **Champs / données qui nous intéressent** :
  - Contact : `email`, `lifecyclestage`, `hs_lead_status`, `hubspot_owner_id`, `createdate`, `lastmodifieddate`, `hs_analytics_source`, `hs_analytics_num_page_views`, `hs_analytics_num_visits`, `hs_analytics_last_visit_timestamp`, `hs_analytics_first_url`, `num_conversion_events` et `recent_conversion_date`. Les noms exacts sont à confirmer avec `GET /crm/v3/properties/contacts`.
  - Company : `domain`, `industry`, `numberofemployees`, `annualrevenue`.
  - Deal : `dealstage`, `pipeline`, `amount`, `closedate`.
  - Meetings : `hs_meeting_start_time` et `hs_meeting_outcome`.
  - Événements `e_visited_page` (`hs_url`…).
  - Soumissions de formulaires (valeurs, `submittedAt`, `pageUrl`).
- **Risques** :
  - **Fin de création des private apps legacy** (effective depuis octobre 2026). Une nouvelle intégration doit choisir entre une Service Key (bêta, **sans webhooks**) et une app de projet (CLI, avec webhooks).
  - Les API v3 sont « legacy » face aux API datées 2026-03 : risque de dépréciation à moyen terme.
  - Le plafond de 10 000 résultats et les 5 req/s de Search imposent de découper par fenêtres.
  - L'Events API et les soumissions v1 ne sont pas garanties dans la durée (API legacy).
  - Les données de visite dépendent du code de suivi HubSpot et du consentement cookies (RGPD).
  - Un jeton statique à large portée stocké sur le serveur auto-hébergé est un secret sensible.
- **À VÉRIFIER** :
  - Choix final entre Service Key et app de projet 2026.09 (statut bêta ou GA des Service Keys au moment du build).
  - Procédure exacte de signature des webhooks pour les apps de la nouvelle plateforme (article distinct de la v3 legacy).
  - Scope et abonnement requis pour `GET /events/v3/events` (`e_visited_page`) : Marketing Hub Pro/Enterprise ?
  - Limites spécifiques des associations v4.
  - Scope exact des meetings (`crm.objects.meetings.read` ?) et éventuels webhooks sur les meetings (format générique ?).
  - Scope requis pour `form-integrations/v1/submissions` (probablement `forms`).
  - Écart 200 / 250 req/10 s pour l'option API Limit Increase entre deux pages officielles.
  - Calendrier de dépréciation des API v3.
- **Recommandation d'usage dans le projet** :
  - **Mode par défaut en lecture seule.** Si le client a déjà une private app legacy, la réutiliser, avec webhooks et scopes `*.read` uniquement.
  - Sinon, faire un choix assumé :
    - (a) **Service Key** en lecture seule et polling Search incrémental, toutes les 5 à 15 min, sans webhooks ;
    - (b) **app de projet** à distribution `private` et auth `static`, si l'on veut des webhooks quasi temps réel.
  - Encapsuler les chemins d'API derrière un adaptateur pour migrer vers `/2026-03/`.
  - Découvrir les propriétés dynamiquement.
  - Lire les visites via les propriétés `hs_analytics_*`, toujours disponibles, et n'utiliser l'Events API qu'en option, si elle répond sur le compte client.
  - Pour l'écriture derrière le flag, utiliser un token distinct avec les scopes `*.write`, désactivé par défaut.

---

- **Écriture (ADR 0020, « Envoyer vers HubSpot » depuis Cross-sell)** : vérifié sur developers.hubspot.com le 08/12/2026.
  - Utilisé : `POST /crm/v3/objects/tasks` et `POST /crm/v3/objects/notes`, une ligne par appel : `{ properties, associations: [{ to: { id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId }] }] }` → 201 avec l'`id`.
  - Écarté (vérifié le 08/12/2026) : `batch/create`. La doc ne garantit ni l'ordre de `results[]` ni à quel input se rapporte une erreur 207 (`errors[]` sans index). `objectWriteTraceId` existe en entrée et dans les résultats, mais son renvoi n'est pas documenté. Le nombre maximal d'inputs n'est pas documenté.
  - Limites (doc « usage guidelines ») : app privée, 100 requêtes / 10 s (Free/Starter), 190 (Pro/Enterprise). En-têtes `X-HubSpot-RateLimit-*`, pas de `Retry-After` documenté.
  - Tâche : `hs_timestamp` (échéance, obligatoire), `hs_task_subject`, `hs_task_body`, `hs_task_type` (`CALL` | `EMAIL` | `TODO`), `hs_task_priority` (`LOW` | `MEDIUM` | `HIGH`), `hs_task_status` (`NOT_STARTED`), `hubspot_owner_id` (l'`id` du propriétaire, pas son `userId`). Note : `hs_timestamp`, `hs_note_body` (≤ 65 536 caractères).
  - Types d'association : tâche→contact 204, tâche→entreprise 192, note→contact 202, note→entreprise 190.
  - Propriétaires : `GET /crm/v3/owners?limit=100&after=…`, scope `crm.objects.owners.read`.
  - Scopes (vérifié le 14/12/2026, encadré « Scope requirements » des guides Tasks et Notes) : créer une tâche ou une note demande **`crm.objects.contacts.write`** ; il n'existe pas de scope `crm.objects.tasks.write` ni `crm.objects.notes.write` sélectionnable. Lire les utilisateurs : `crm.objects.owners.read`. En cas de 403, l'outil affiche le message de HubSpot, qui nomme le droit manquant.
  - Garde-fou : rien n'est écrit tant que `HUBSPOT_WRITE_DRY_RUN` n'est pas à `false`.

### Brevo
- **Séquence de relance du simulateur (lue le 27/11/2026, automation n°5 « Simulateur – relance (3 emails) »)** : déclenchée par l'ajout à la liste 30 ; email 1 à +10 min, email 2 à +2 j, email 3 à +5 j, soit **7 j 10 min**. L'outil applique une blacklist absolue `sequence_simulateur` pendant 8 j (réglable dans Connecteurs → Brevo). L'API publique ne dit pas où en est un contact dans l'automation : la durée est donc calculée depuis la soumission (Webflow) ou l'entrée dans la liste (Brevo). Si l'automation change, ajuster la durée.
- **Statut** : ⚠️ partiel. Auth, contacts, événements transactionnels, statistiques par contact, webhooks et rate limits sont confirmés. La sécurisation des webhooks, les retries, le suivi des emails d'automation et le plan requis pour l'API ne sont pas documentés clairement.
- **Doc officielle** :
  - Authentification par clé API : https://developers.brevo.com/docs/api-key-authentication
  - Schémas d'authentification : https://developers.brevo.com/docs/authentication-schemes
  - OAuth M2M : https://developers.brevo.com/docs/oauth-m2m-authentication
  - Scopes OAuth : https://developers.brevo.com/docs/oauth-scopes
  - Rate limits : https://developers.brevo.com/docs/api-limits
  - Liste des contacts : https://developers.brevo.com/reference/getcontacts-1
  - Statistiques de campagne d'un contact : https://developers.brevo.com/reference/get-contact-stats
  - Événements transactionnels : https://developers.brevo.com/reference/getemaileventreport-1
  - Webhooks (vue d'ensemble) : https://developers.brevo.com/docs/how-to-use-webhooks
  - Webhooks marketing : https://developers.brevo.com/docs/marketing-webhooks
  - Webhooks transactionnels : https://developers.brevo.com/docs/transactional-webhooks
  - Création d'un webhook : https://developers.brevo.com/reference/create-webhook
  - Plages IP Brevo : https://help.brevo.com/hc/en-us/articles/15127404548498-Brevo-IP-ranges-List-of-publicly-exposed-services
- **Accès / authentification** :
  - En-tête `api-key: <clé>`, générée dans les paramètres du compte.
  - Alternative recommandée par Brevo pour le serveur à serveur : **OAuth 2.0 M2M (client_credentials)**. Appel `POST https://api.brevo.com/realms/partner/oauth/token`. Le token dure environ 1 h, sans refresh token, et s'utilise en `Authorization: Bearer`. Une app M2M ne peut avoir qu'une distribution privée.
  - Les clés API classiques continuent de fonctionner.
- **Scopes minimum (moindre privilège)** :
  - La **clé API classique n'a pas de scopes documentés** : elle donne accès à tout le compte.
  - Avec M2M :
    - **Lecture** : `contacts:read`, `campaigns.email:read`, `webhooks:read`. Toujours passer `scope` explicitement : sans ce paramètre, le token reçoit tous les scopes accordés à l'app.
    - **Écriture optionnelle** : `contacts:write` (`:write` n'implique pas `:read`).
  - Aucun scope de lecture dédié aux événements transactionnels ni aux automations n'est documenté.
- **Endpoints de lecture utiles** :
  - `GET /v3/contacts` (`limit` de 1 000 au maximum, `offset`, `modifiedSince`, `createdSince`, `listIds`/`segmentId`, `filter=equals(ATTR,"x")`).
  - `GET /v3/contacts/{email|id}`.
  - `GET /v3/contacts/{identifier}/campaignStats` : envois, ouvertures, clics, bounces, désinscriptions et plaintes par campagne. Fenêtre de 90 jours au maximum, par défaut les 90 derniers jours.
  - `GET /v3/smtp/statistics/events` : activité transactionnelle. Filtres `email`, `event`, `messageId`, `templateId`, `tags` ; `days` jusqu'à 90 ou `startDate`/`endDate` ; `limit` de 2 500 par défaut. Événements disponibles : delivered, opened, clicks, hardBounces, softBounces, spam, unsubscribed, blocked, invalid, deferred, error, loadedByProxy.
  - `GET /v3/emailCampaigns` et `GET /v3/emailCampaigns/{id}` : rapports de campagne.
  - `GET /v3/smtp/blockedContacts`.
- **Pagination** : `limit` et `offset` (contacts : 50 par défaut, 1 000 au maximum ; événements SMTP : 2 500 par défaut).
- **Incrémental** :
  - `GET /contacts?modifiedSince=YYYY-MM-DDTHH:mm:ss.SSSZ` (UTC, encodé dans l'URL). Le tri porte sur la date de création.
  - Événements SMTP : fenêtre glissante par `startDate`/`endDate`, 90 jours au maximum.
  - Brevo recommande les webhooks plutôt que le polling des statistiques.
- **Webhooks** (événements, signature, plan requis) :
  - **Transactionnels** : `sent`/`request`, `delivered`, `hardBounce`, `softBounce`, `blocked`, `spam`, `invalid`, `deferred`, `click`, `opened`, `uniqueOpened`, `unsubscribed`.
  - **Marketing** : `spam`, `opened`, `click`, `hardBounce`, `softBounce`, `unsubscribed`, `listAddition`, `delivered`, `contactUpdated`, `contactDeleted`. L'interface ajoute « Proxy Open ».
  - 40 webhooks au maximum (marketing et transactionnels confondus).
  - Création : `POST /v3/webhooks` avec `type`, `events`, `url`, `batched`, `headers` personnalisés et un objet `auth` (`type`, `token`). Les valeurs possibles de `auth.type` ne sont pas détaillées.
  - **Pas de signature HMAC documentée.** Sécurisation possible par token d'authentification, en-tête secret personnalisé et liste blanche des IP publiées par Brevo.
  - Payload marketing : `camp_id`, `email`, `campaign_name`, `ts_event` (UTC), `date_event` (heure locale), `tag`, `URL` pour les clics.
  - Payload transactionnel : `message-id`, `email`, `event`, `ts_event`, `tags`/`tag`, `template_id`.
- **Quotas / rate limits** (en-têtes de rate limit présents dans toutes les réponses, code 429 en cas de dépassement) :

  | Endpoint | Général (tous plans) | Avancé (Professional/Enterprise) | Étendu (Enterprise) |
  |---|---|---|---|
  | `/v3/contacts/*` | 10 req/s (36 000/h) | 20 req/s | 60 req/s |
  | `GET /v3/smtp/emails` | 2 req/s | 3 req/s | — |
  | Autres `/v3/smtp/*` (dont statistics/events) | 300 req/h | 600 req/h | 1 800 req/h |
  | « Autres endpoints » (campagnes probablement) | 100 req/h | 200 req/h | 600 req/h |

- **Coût / plan nécessaire** :
  - Le niveau « général » de rate limit est disponible pour tous les types de comptes, Free compris. L'accès API semble donc ouvert à tous les plans.
  - Le plan requis pour les webhooks n'est pas indiqué.
- **Format des données** :
  - JSON. Contact : `id`, `email`, `emailBlacklisted`, `smsBlacklisted`, `createdAt`, `modifiedAt`, `attributes` (attributs majuscules personnalisés), `listIds`, `listUnsubscribed`.
  - Dates en UTC, sauf certains champs `date`/`date_event` des webhooks (CET/CEST ou heure locale).
- **Champs / données qui nous intéressent** :
  - `emailBlacklisted` (désinscription globale), `listUnsubscribed`, `modifiedAt`, attributs (société, fonction…).
  - Ouvertures et clics par campagne (`campaignStats`).
  - Événements `click`/`opened`/`unsubscribed`/`hardBounce` reçus en webhook.
  - Ouvertures par proxy (`loadedByProxy` / Proxy Open), à exclure du scoring.
- **Risques** :
  - Une clé API non scopée donne un accès total en écriture : il faut préférer M2M avec des scopes `:read`.
  - Pas de signature des webhooks : risque d'usurpation sans token ni filtrage IP.
  - Le quota de 300 req/h sur `/smtp/*` et de 100 req/h sur les « autres endpoints » interdit le polling massif.
  - Fenêtre de 90 jours sur les statistiques : historiser localement.
  - Les ouvertures sont gonflées par Apple MPP (proxy).
  - Champs de date dans des fuseaux hétérogènes.
- **À VÉRIFIER** :
  - **Événements email des automations/workflows** : ne sont-ils pas exposés via `/smtp/statistics/events`, `campaignStats` ou les webhooks ? Rien n'est documenté.
  - Valeurs exactes de `auth.type` des webhooks (basic, bearer ?).
  - Politique de retry et d'idempotence des webhooks email.
  - Rattachement des endpoints de campagnes au palier « autres endpoints ».
  - Accès API et webhooks sur le plan Free.
  - Possibilité de restreindre une clé API classique.
  - Catalogue complet des scopes (`brevo app available-scopes`).
- **Recommandation d'usage dans le projet** :
  - Utiliser l'auth M2M avec `contacts:read`, `campaigns.email:read` et `webhooks:read` si le client accepte de créer une app. Sinon, une clé API dédiée et stockée chiffrée.
  - Synchroniser les contacts par `modifiedSince` (1 000 par page).
  - Signaux d'engagement :
    - temps réel via **webhooks marketing et transactionnels** (`click`, `opened`, `unsubscribed`, `hardBounce`, `spam`), protégés par un token et un en-tête secret, avec un filtrage IP si possible ;
    - rattrapage via `campaignStats` par contact, dans la limite de 10 req/s.
  - Traiter `emailBlacklisted` et `unsubscribed` comme **signaux bloquants** (exclusion et conformité).
  - Ne rien écrire dans Brevo sauf flag explicite.

---

### Webflow (formulaires du site pharmagreen.fr) — statut : **vérifié (2026-11-27)**

- Doc : developers.webflow.com/data/reference/forms (API Data v2).
- Auth : `Authorization: Bearer <jeton de site>`, scope **`forms:read`** uniquement (lecture).
- Endpoints utilisés : `GET /v2/sites/{site_id}/forms` (liste, champ `formElementId` commun à toutes les instances
  d'un même formulaire) et `GET /v2/sites/{site_id}/form_submissions?elementId=…&limit=100&offset=…`
  → `{ formSubmissions: [{ id, displayName, dateSubmitted, formResponse }], pagination: { total } }`.
- Quotas : 60 requêtes/min (plan CMS/Business : 120). L'adaptateur fait une pause entre pages.
- Coût : inclus dans l'abonnement Webflow.
- Usage : simulateur terminé → signal `simulator_completed` ; formulaire de contact → `contact_form` ;
  les deux → exclusion lemlist 30 j (`inbound_actif`). Rattachement par email ; sinon revue d'identité.
  Le texte libre des messages n'est jamais copié (seul l'email et la date sont conservés).

### Calendly
- **Statut** : ✅ vérifié. Auth, scopes, endpoints, webhooks, signature et rate limits sont confirmés sur developer.calendly.com. Le changement de plan pour les webhooks est confirmé par la FAQ développeur et par un message d'employé de novembre 2026.
- **Doc officielle** :
  - FAQ développeur : https://developer.calendly.com/frequently-asked-questions
  - Rate limits : https://developer.calendly.com/api-docs/overview/rate-limits.md
  - Scopes : https://developer.calendly.com/docs/authentication/scopes.md
  - Personal Access Tokens : https://developer.calendly.com/docs/authentication/how-to-authenticate-with-personal-access-tokens.md
  - Signature des webhooks : https://developer.calendly.com/api-docs/overview/webhooks/webhook-signatures.md
  - Création d'un abonnement webhook : https://developer.calendly.com/api-docs/calendly-api/webhooks/create-webhook-subscription.md
  - Liste des événements planifiés : https://developer.calendly.com/api-docs/calendly-api/scheduled-events/list-scheduled-events.md
  - Liste des invités : https://developer.calendly.com/api-docs/calendly-api/scheduled-events/list-event-invitees.md
  - Lecture d'un no-show : https://developer.calendly.com/api-docs/calendly-api/scheduled-events/get-invitee-no-show.md
  - Spécification OpenAPI : https://developer.calendly.com/openapi/calendly-api.yaml
  - Annonce « Free plan » (employé Calendly, 06/11/2026) : https://community.calendly.com/developer-faq-62/scheduling-api-post-invitees-and-webhooks-now-available-on-the-free-plan-6162
- **Accès / authentification** :
  - Personal Access Token ou OAuth 2.0, tous deux en `Authorization: Bearer`. Le PAT suffit pour un usage mono-compte.
  - Tokens révoqués automatiquement si l'email, le mot de passe ou la méthode de connexion du compte change.
  - Créer un webhook de portée organisation nécessite le rôle admin ou owner.
- **Scopes minimum (moindre privilège)** :
  - Calendly a introduit des **scopes**, y compris pour les PAT. Un nouveau PAT n'a **aucun accès** tant que des scopes ne sont pas demandés. Les tokens antérieurs gardent un accès complet.
  - **Lecture** : `scheduled_events:read` (events, invitees, lecture des no-shows), `users:read`, `organizations:read`, `webhooks:read`, `webhooks:write` (nécessaire pour créer l'abonnement, même dans un projet en lecture seule), `routing_forms:read` en option.
  - **Écriture optionnelle** : `scheduled_events:write` (marquer ou retirer un no-show). `:write` inclut `:read`.
  - La date d'introduction des scopes n'est pas précisée.
- **Endpoints de lecture utiles** :
  - `GET /users/me` (URI de l'utilisateur et de l'organisation).
  - `GET /scheduled_events` : paramètres `user`, `organization` ou `group`, `status`, `invitee_email`, `min_start_time`/`max_start_time`, `sort=start_time:asc|desc`, `count`, `page_token`.
  - `GET /scheduled_events/{uuid}/invitees` : paramètres `email`, `status`, `sort=created_at`.
  - `GET /invitee_no_shows/{uuid}`.
  - `GET /webhook_subscriptions`.
- **Pagination** : `count` (20 par défaut, maximum non documenté) et `page_token` (`next_page_token` vaut null en fin de liste).
- **Incrémental** :
  - **Aucun filtre `updated_at`.** Il faut une fenêtre glissante sur `min_start_time`/`max_start_time` (par exemple de J-30 à J+60) et comparer `updated_at`.
  - Les webhooks restent le mécanisme principal.
- **Webhooks** (événements, signature, plan requis) :
  - Événements :
    - `invitee.created`, `invitee.canceled` ;
    - `invitee_no_show.created`, `invitee_no_show.deleted` ;
    - `event_type.*` ;
    - `routing_form_submission.created` (portée organisation uniquement) ;
    - `contact.created|updated|deleted` ;
    - `meeting_recap.*` (portée user uniquement).
  - Portées possibles : `organization`, `user` ou `group`.
  - **Plan** : la FAQ développeur indique que les webhooks sont disponibles sur tous les plans, y compris Free. Le message de l'équipe développeur du 06/11/2026 précise qu'ils l'ont été « with no paid plan required » ; auparavant, le plan Free recevait une erreur 403. Exceptions : `routing_form_submission.created` et `meeting_recap.*` exigent la fonctionnalité correspondante (sinon 403 « upgrade to a paid Calendly account »).
  - Signature : en-tête `Calendly-Webhook-Signature: t=<unix>,v1=<hex>`. Calculer un HMAC-SHA256 de `t + "." + corps` avec la `signing_key`. Avec un PAT, la clé est facultative et à fournir à la création : **la fournir systématiquement**. Avec OAuth, elle est générée automatiquement. Tolérance anti-rejeu à fixer côté application (3 min dans les exemples).
  - Il faut aussi les scopes `:read` du domaine concerné.
- **Quotas / rate limits** :
  - Plans payants : 500 req/min par utilisateur. Plan Free : 50 req/min par utilisateur.
  - 8 tokens OAuth par utilisateur et par minute.
  - En-têtes `X-RateLimit-Limit`, `X-RateLimit-Remaining` et `X-RateLimit-Reset` ; code 429 en cas de dépassement.
- **Coût / plan nécessaire** :
  - Lecture API et webhooks standard : **tous plans, Free compris** (état documenté au 25/11/2026).
  - Activity log et suppression de données : Enterprise.
  - Routing forms et meeting recaps : fonctionnalité payante.
- **Format des données** : JSON. Les ressources sont identifiées par des URI complètes (`https://api.calendly.com/scheduled_events/{uuid}`). Dates ISO 8601 en UTC.
- **Champs / données qui nous intéressent** :
  - Event : `status`, `start_time`, `event_type`, `created_at`, `updated_at`, `cancellation` (`canceler_type`, `reason`).
  - Invitee : `email`, `name`, `status`, `questions_and_answers`, `tracking.utm_*`, `no_show`, `rescheduled`, `routing_form_submission`, `cancellation`.
- **Risques** :
  - Le PAT est lié à un utilisateur : départ du collaborateur ou changement de mot de passe entraîne une révocation et casse l'intégration.
  - Dans l'exemple Node.js de Calendly, la signature est calculée sur `JSON.stringify(req.body)` : vérifier plutôt sur le **corps brut**.
  - La politique de retry des webhooks n'est pas documentée (seulement un champ `retry_started_at`, et l'état `disabled` possible).
  - Les anciens PAT non scopés donnent un accès complet.
- **À VÉRIFIER** :
  - Politique de retry et de désactivation des webhooks.
  - Maximum de `count`.
  - Date d'entrée en vigueur des scopes PAT.
  - Plan Calendly réel du client et présence d'une organisation à plusieurs membres (portée `organization` → rôle admin requis).
- **Recommandation d'usage dans le projet** :
  - Créer un PAT neuf, scopé `scheduled_events:read`, `users:read`, `organizations:read` et `webhooks:read/write`, idéalement sur un compte admin « technique ».
  - Abonnement webhook `invitee.created`, `invitee.canceled` et `invitee_no_show.created`, avec une `signing_key` obligatoire.
  - Rattrapage quotidien par `GET /scheduled_events` sur une fenêtre glissante.
  - Rapprocher les données par l'email de l'invité.
  - N'utiliser `scheduled_events:write` (no-show) que derrière le flag.
- **Implémentation (2026-11-27, ADR 0008)** :
  - Adaptateur `packages/connectors/src/calendly.ts`, **lecture seule** (GET uniquement) : `GET /users/me`, `GET /scheduled_events` (portée organisation, repli sur l'utilisateur si le jeton n'est pas admin), `GET /scheduled_events/{uuid}/invitees`, et `GET /event_types` pour l'écran de configuration (facultatif).
  - Relu **toutes les 5 minutes** sur une fenêtre `min_start_time` = J-90. Les invités ne sont relus que si l'événement est nouveau, si son `updated_at` a changé, ou s'il a lieu à ± 3 jours (le no-show est marqué après le RDV). Cela économise le quota Free (50 req/min).
  - Webhook `POST /api/webhooks/calendly` : signature vérifiée sur le **corps brut** (HMAC-SHA256, tolérance 3 min). Il ne fait que déclencher la même relecture : la charge utile n'est ni stockée ni utilisée.
  - Données conservées : nom et email de l'invité, téléphone et nom de pharmacie (questions personnalisées), créneau, statut, no-show, UTM. **Les réponses libres ne sont jamais copiées.**
  - Effets : table `meetings` → écran « Rendez-vous », blacklist `rdv_planifie` (jusqu'à RDV + 30 j, retirée si annulé), signaux `meeting_booked`, `meeting_canceled` (sauf reprogrammation) et `meeting_no_show`.
  - Comptes vus le 27/11/2026 (via le connecteur Calendly de Claude, en lecture) : 2 types de RDV actifs, « Donateur - Prise de RDV » et « Equipe - Prise de RDV Donateur », avec les questions « Numéro de téléphone » et « Quel est le nom de votre pharmacie ? ».

---

### Résultats growth (ADR 0018)
- **HubSpot (contacts)** : propriétés de workflow vérifiées le 07/12/2026 : `apporteur_rdv` (énumération, `celien`), `segment_rdv` (`pharmacie` / `association`), `date_rdv_celien` (datetime, minuit heure de Paris), `canal_dacquisition` (`site_seo`, `site_direct`, `site_referent`, `site_geo`, `relance_email`, `reseaux_sociaux`, `outbound`, `partenaire`, `non_tracke`), `calendly_utm_source|medium|campaign|content|term`, `rdv_planifie_par`, `closedate`. Elles sont lues avec `GET /crm/v3/objects/contacts?properties=…`, dans la pagination déjà en place.
- **lemlist (statistiques par campagne)** :
  - `GET https://api.lemlist.com/api/v2/campaigns/{campaignId}/stats?startDate=<ISO>&endDate=<ISO>`, avec une authentification Basic (identifiant vide, clé API en mot de passe) ;
  - champs utilisés : `nbLeadsLaunched`, `nbLeadsReached`, `delivered`, `opened`, `clicked`, `replied`, `nbLeadsInterested`, `meetingBooked`, `messagesBounced`, `nbLeadsUnsubscribed` ;
  - liste des campagnes : `GET /api/campaigns?version=v2&limit=100&offset=…` ;
  - limite : 20 requêtes / 2 s par clé ;
  - vérifié le 07/12/2026 sur developer.lemlist.com (`/api-reference/endpoints/campaigns/get-campaign-stats.md`).
  
  La variante groupée (`POST …/stats/batch`) n'est pas utilisée, car les connecteurs sont en lecture seule (GET uniquement).
- **Calendly × 2** : `calendly` (donateurs) et `calendly_asso` (associations), même API que la section Calendly. Il faut un jeton personnel par compte.

### Airtable
- **Santé des groupements (2026-11-30, ADR 0016)** : lecture seule de `Groupements` (`tblE0cVEK5tJc703F`), `Contrats RFA` (`tble597FhIMaTDGNR`), `pharmacies partenaires et donatrices` et `Dons` dans la base vivante. Identifiants de champs vérifiés sur le schéma le 30/11/2026. La lecture complète (17 000 dons) prend environ 100 s, en restant sous la limite de 5 requêtes par seconde.
- **OAuth (2026-12-01)** : alternative au jeton personnel (Personal Access Token), voir l'ADR 0014. L'intégration se crée sur `airtable.com/create/oauth`, en lecture seule (`data.records:read`, `schema.bases:read`). Pour autoriser des personnes hors de l'espace de développement, Airtable exige une URL de conditions d'utilisation, un email de support et une URL de politique de confidentialité.
- **Statut** : ✅ vérifié, avec des réserves mineures. PAT, scopes, list records, rate limits, webhooks et quotas mensuels sont confirmés sur les docs officielles. L'incrémental par `LAST_MODIFIED_TIME()` repose sur la doc des formules et sur des retours de la communauté.
- **Doc officielle** :
  - Scopes : https://airtable.com/developers/web/api/scopes
  - List records : https://airtable.com/developers/web/api/list-records
  - Rate limits : https://airtable.com/developers/web/api/rate-limits
  - Webhooks (vue d'ensemble) : https://airtable.com/developers/web/api/webhooks-overview
  - List webhook payloads : https://airtable.com/developers/web/api/list-webhook-payloads
  - Limites mensuelles d'appels : https://support.airtable.com/docs/managing-api-call-limits-in-airtable
  - Référence des fonctions de formule : https://support.airtable.com/articles/7330071120-airtable-formula-field-functions-reference
- **Accès / authentification** :
  - Personal Access Token (ou OAuth) en `Authorization: Bearer`.
  - Un PAT est limité à ses scopes **et aux bases explicitement ajoutées**.
  - Les clés API utilisateur legacy ne permettent plus de créer de webhooks.
- **Scopes minimum (moindre privilège)** :
  - **Lecture** : `data.records:read` et `schema.bases:read`. Ajouter `webhook:manage` si l'on utilise les webhooks : ce scope ne s'obtient pas sans droit de création et de suppression de webhooks.
  - **Écriture optionnelle** : `data.records:write`, sur un token séparé.
  - Restreindre le token aux seules bases utiles.
- **Endpoints de lecture utiles** :
  - `GET /v0/{baseId}/{tableIdOrName}`, ou `POST …/listRecords` si l'URL dépasse 16 000 caractères. Paramètres `pageSize` (100 au maximum), `offset`, `filterByFormula`, `fields`, `view`, `sort`, `returnFieldsByFieldId`, `cellFormat`.
  - `GET /v0/meta/bases/{baseId}/tables` (schéma, avec `schema.bases:read`).
  - `GET /v0/bases/{baseId}/webhooks/{id}/payloads`.
- **Pagination** :
  - `offset` renvoyé tant qu'il reste des pages, 100 enregistrements par page au maximum.
  - L'itérateur peut expirer (erreur 422 `LIST_RECORDS_ITERATOR_NOT_AVAILABLE`) : il faut alors reprendre depuis le début.
- **Incrémental** :
  - `filterByFormula=IS_AFTER(LAST_MODIFIED_TIME(), DATETIME_PARSE('<iso>'))`, ou mieux un champ « Last modified time » dédié.
  - Attention : `LAST_MODIFIED_TIME()` ne tient pas compte des changements des champs calculés. Fuseaux horaires à surveiller.
  - Alternative : les webhooks, avec curseur de transaction.
- **Webhooks** (événements, signature, plan requis) :
  - La notification est un simple « ping » (baseId, webhookId, timestamp) sans les données. Le récepteur doit répondre 200 ou 204, puis appeler `list webhook payloads` avec `cursor` (50 payloads par appel au maximum, `mightHaveMore`).
  - Livraison « at-least-once » : dédupliquer par numéro de transaction.
  - **Expiration après 7 jours** : prolongée de 7 jours par `refresh` ou par la lecture des payloads. Les payloads sont supprimés au bout de 1 semaine.
  - Signature : en-tête `X-Airtable-Content-MAC: hmac-sha256=<hex>`. HMAC-SHA256 du corps avec `macSecretBase64` décodé.
  - Scopes : `webhook:manage`, plus `data.records:read` et/ou `schema.bases:read` selon les données suivies.
  - Aucun plan spécifique n'est indiqué pour les webhooks créés avec un PAT.
- **Quotas / rate limits** :
  - **5 req/s par base**, et **50 req/s pour l'ensemble des PAT d'un même utilisateur**. Après un 429, attendre **30 s**.
  - Quotas mensuels par workspace :
    - **Free** : 1 000 appels par mois, puis 30 jours de grâce (une seule fois), puis blocage.
    - **Team** : 100 000 appels par mois, puis ralentissement à 2 req/s.
    - **Business/Enterprise** : pas de plafond mensuel.
- **Coût / plan nécessaire** : Free est utilisable pour des tests, mais 1 000 appels par mois sont insuffisants pour un polling régulier. **Team au minimum** pour un usage continu.
- **Format des données** :
  - JSON. Chaque enregistrement contient `{ id, createdTime, fields }`. Les clés de `fields` sont les noms de champs, ou leurs ID avec `returnFieldsByFieldId=true`, à préférer car stables.
  - Les champs vides sont absents de la réponse.
- **Champs / données qui nous intéressent** : dépend des bases du client (à cartographier via le schéma). Probablement : leads saisis à la main, statut de qualification, source, notes commerciales et horodatage de dernière modification.
- **Risques** :
  - Quota mensuel bas sur Free/Team. Polling trop fréquent → blocage ou ralentissement.
  - Schéma libre et renommable : utiliser les ID de champs.
  - Les webhooks expirent si on oublie de les rafraîchir.
  - `LAST_MODIFIED_TIME()` est incomplet sur les champs calculés.
  - La limite de 5 req/s est partagée avec les autres intégrations du client sur la même base.
- **À VÉRIFIER** :
  - Nombre maximal de webhooks par base (non indiqué).
  - Durée de vie et expiration des PAT.
  - Plan Airtable du client et consommation API actuelle du workspace (autres intégrations : Zapier, Make…).
  - Comportement exact des fuseaux horaires dans `IS_AFTER`.
- **Recommandation d'usage dans le projet** :
  - PAT dédié, scopes `data.records:read` et `schema.bases:read`, restreint aux bases concernées.
  - Synchronisation incrémentale par un champ « Last modified time » dédié, interrogé toutes les 15 à 60 min selon le plan, pour tenir le quota mensuel.
  - Webhooks seulement si le plan est Team ou supérieur et que la fraîcheur est critique, avec un job de `refresh` quotidien.
  - Utiliser les `returnFieldsByFieldId` et cartographier le schéma au démarrage.
  - Écriture (`data.records:write`) uniquement via un token séparé, derrière le flag.

---

## D. Outbound, enrichissement et LLM

> Recherche documentaire du 2026-11-25. Sources : documentation officielle des éditeurs, lue en ligne sans se connecter à aucun compte. Tout ce qui n'a pas pu être confirmé dans une source officielle est marqué **À VÉRIFIER**. Les chiffres tirés de sites tiers sont signalés comme tels.

---

### lemlist (API REST + webhooks + Signal Agents / Watch Lists)

- **Statut** : ✅ vérifié. La doc développeur officielle couvre tous les points demandés. Restent à confirmer : la taille max des variables, la politique de retry des webhooks, les CGU, et la lecture des labels par conversation.
- **Doc officielle** :
  - Index complet : https://developer.lemlist.com/llms.txt (chaque page existe en `.md`)
  - Vue d'ensemble : https://developer.lemlist.com/api-reference/getting-started/overview.md
  - Authentification : https://developer.lemlist.com/api-reference/getting-started/authentication.md
  - Rate limits : https://developer.lemlist.com/api-reference/getting-started/rate-limits.md
  - Erreurs : https://developer.lemlist.com/api-reference/getting-started/errors.md
  - Créer un lead dans une campagne : https://developer.lemlist.com/api-reference/endpoints/leads/create-lead-in-campaign.md
  - Mettre à jour un lead : https://developer.lemlist.com/api-reference/endpoints/leads/update-lead.md
  - Variables : https://developer.lemlist.com/api-reference/endpoints/leads/add-lead-variables.md, https://developer.lemlist.com/api-reference/endpoints/leads/update-lead-variables.md
  - Pause : https://developer.lemlist.com/api-reference/endpoints/leads/pause-lead.md ; « interested » : https://developer.lemlist.com/api-reference/endpoints/leads/mark-lead-as-interested-in-campaign.md
  - Sortie de campagne : https://developer.lemlist.com/api-reference/endpoints/leads/unsubscribe-lead-from-campaign.md, https://developer.lemlist.com/api-reference/endpoints/leads/delete-lead.md
  - Campagnes : https://developer.lemlist.com/api-reference/endpoints/campaigns/get-many-campaigns.md, https://developer.lemlist.com/api-reference/endpoints/campaigns/get-campaign.md
  - Leads d'une campagne : https://developer.lemlist.com/api-reference/endpoints/leads/get-campaign-leads.md ; export : https://developer.lemlist.com/api-reference/endpoints/campaigns/export-campaign-leads-v2.md
  - Lead par email : https://developer.lemlist.com/api-reference/endpoints/leads/get-lead-by-email.md, https://developer.lemlist.com/api-reference/endpoints/leads/get-lead-by-email-or-id.md
  - Activités : https://developer.lemlist.com/api-reference/endpoints/activities/get-many-activities.md
  - Désinscriptions : https://developer.lemlist.com/api-reference/endpoints/unsubscribes/list-unsubscribed-variables.md, https://developer.lemlist.com/api-reference/endpoints/unsubscribes/get-unsubscribed-variable.md, https://developer.lemlist.com/api-reference/endpoints/unsubscribes/unsubscribe-variable.md, https://developer.lemlist.com/api-reference/endpoints/unsubscribes/get-contact-subscription-status.md, https://developer.lemlist.com/api-reference/endpoints/unsubscribes/unsubscribe-contact.md
  - Webhooks : https://developer.lemlist.com/api-reference/endpoints/webhooks/add-webhook.md, https://developer.lemlist.com/api-reference/endpoints/webhooks/get-many-webhooks.md, https://developer.lemlist.com/api-reference/objects-definitions/webhook.md
  - Signal Agents / Watch Lists : https://developer.lemlist.com/api-reference/endpoints/watch-list/list-watch-lists.md, https://developer.lemlist.com/api-reference/endpoints/watch-list/get-signals.md, https://developer.lemlist.com/api-reference/endpoints/watch-list/mark-signals.md, https://developer.lemlist.com/api-reference/endpoints/watch-list/get-history.md, https://developer.lemlist.com/api-reference/endpoints/watch-list/push-external-signals.md, https://developer.lemlist.com/api-reference/endpoints/campaigns/add-watch-list-trigger.md, https://developer.lemlist.com/api-reference/objects-definitions/signal.md
  - Inbox / labels : https://developer.lemlist.com/api-reference/endpoints/inbox/get-many-labels.md, https://developer.lemlist.com/api-reference/endpoints/inbox/get-many-inboxes.md, https://developer.lemlist.com/api-reference/endpoints/inbox/get-contact-messages.md, https://developer.lemlist.com/api-reference/endpoints/inbox/attach-labels-to-conversations.md
  - Tarifs : https://www.lemlist.com/pricing
- **Accès / authentification** :
  - Base URL : `https://api.lemlist.com/api`.
  - Auth : **HTTP Basic, pas Bearer**. Le login est vide et le mot de passe est la clé API. Header : `Authorization: Basic base64(":" + API_KEY)` (avec le deux-points en tête).
  - Clé générée dans Settings > Integrations. Elle n'est affichée qu'une fois.
  - La clé **agit au nom de l'utilisateur qui l'a créée**. Il lui faut les permissions « Create contacts » / « Create companies » pour créer un lead (sinon `403`), et « Edit integrations » pour créer un webhook.
  - Versionnement : OpenAPI `version: 1.0.0`. Plusieurs endpoints exigent `?version=v2` (`GET /campaigns`, `GET /leads/{email}`, `GET /activities` où v2 est obligatoire). Les désinscriptions et l'export sont sous `/v2/...`.
- **Endpoints utiles** :
  - Campagnes :
    - `GET /campaigns?version=v2`, avec les filtres `status` (`running|draft|archived|ended|paused|errors`), `createdBy`, `folderId`, `sortBy=createdAt`, `sortOrder`.
    - `GET /campaigns/{campaignId}` pour l'état d'une campagne.
  - **Ajout d'un lead** :
    - `POST /campaigns/{campaignId}/leads/` (email dans le body). La variante `POST /campaigns/{campaignId}/leads/{leadIdOrEmail}` « behaves the same ».
    - Body : champs standard `email, firstName, lastName, companyName, jobTitle, linkedinUrl, picture, phone, companyDomain, icebreaker, timezone, contactOwner, crmId`, **plus n'importe quelle clé/valeur supplémentaire, stockée comme variable custom** et utilisable via `{{nomVariable}}`.
    - Noms de variables : seuls les caractères `[A-Za-z0-9_- #]` sont conservés, les autres deviennent `_`. Les valeurs sont stockées en texte.
    - Query params : `deduplicate` (défaut false), `findEmail`, `verifyEmail`, `linkedinEnrichment`, `findPhone` (tous défaut false), `updateStrategy=overwrite|overwriteIgnoreEmpty|fillEmptyOnly`.
    - ⚠️ Les clés `company*` écrivent sur la **fiche société partagée** par tous les leads de cette société.
  - Mise à jour :
    - `PATCH /campaigns/{campaignId}/leads/{leadId}` met à jour un lead existant (avec `updateStrategy`).
    - `PATCH /leads/{leadId}/variables` modifie la valeur de variables existantes.
    - `POST /leads/{leadId}/variables` crée de nouvelles variables, et renvoie une erreur si le nom existe déjà.
  - Contrôle du lead :
    - `POST /leads/pause/{leadId}?campaignId=…` (pause ; sans `campaignId`, pause dans toutes les campagnes).
    - Reprise et lancement : pages `resume-paused-lead` et `launch-lead`.
    - `POST /campaigns/{campaignId}/leads/{leadIdOrEmail}/interested` (et `/notinterested`, voir la page dédiée).
    - Arrêt : `DELETE /campaigns/{campaignId}/leads/{email}` (Unsubscribe Lead from Campaign) ou `DELETE /campaigns/{campaignId}/leads/{leadId}` (Delete or Unsubscribe Lead).
  - Lecture :
    - `GET /leads/{email}?version=v2`. Statuts possibles : `notInterested, interested, unsubscribed, review, scanning, running, paused, done`.
    - `GET /leads?id=|email=`.
    - `GET /campaigns/{campaignId}/leads/?state=…` (filtre par état).
    - `GET /v2/campaigns/{campaignId}/export/leads?state=all|…&format=csv|json`. États globaux : `imported, scanned, contacted, hooked, attracted, warmed, interested, notInterested, emailsBounced, emailsUnsubscribed, meetingBooked, paused…`. Les états détaillés `emails*` et `linkedin*` existent aussi. L'ancien `/campaigns/{id}/export/leads` est marqué legacy.
  - Activités : `GET /activities?version=v2`, avec les filtres `type` (enum `ActivityType`, par ex. `emailsOpened`, `emailsClicked`, `emailsReplied`, `emailsBounced`, `emailsUnsubscribed`, `linkedinReplied`…), `campaignId`, `leadId`, `isFirst`, `minDate`/`maxDate` (alias `startDate`/`endDate`, en timestamp Unix ou ISO 8601). Un `type` inconnu renvoie `400`.
  - **Désinscriptions (v2)** :
    - `GET /v2/unsubscribes/variables` liste les emails, **domaines**, URLs LinkedIn et téléphones désinscrits, avec offset/limit.
    - `GET /v2/unsubscribes/variables/{value}` renvoie `404` si la valeur n'est pas désinscrite.
    - `POST /v2/unsubscribes/variables/{value}` est idempotent. La valeur peut être un email, un **domaine**, une URL LinkedIn ou un téléphone, ce qui permet la désinscription par domaine.
    - Endpoints bulk, resubscribe et export : voir l'index.
    - Au niveau contact : `GET|POST /v2/unsubscribes/contacts/{contactId}` (do-not-contact).
    - Les anciens chemins `GET /api/unsubscribes` ne figurent plus dans l'index actuel. **À VÉRIFIER** s'ils répondent encore.
  - **Webhooks** : `POST /hooks` (body `targetUrl`, `type` optionnel, `secret` optionnel ; query `campaignId`, `isFirst`, `zapId`), `GET /hooks`, `DELETE /hooks/{id}`.
  - **Signal Agents (= Watch Lists)** :
    - `GET /watchlist` : liste paginée, filtres `type` et `status`.
    - `GET /watchlist/signals` : lecture des signaux.
    - `PUT /watchlist/signals` : passe jusqu'à 1000 signaux en `handled` ou `ignored`.
    - `GET /watchlist/history` : historique de configuration.
    - `POST /watchlist/{watchListId}/external-signals` : pousse un signal externe (contact ou société). La doc indique que c'est gratuit.
    - Rattachement d'un agent comme déclencheur d'une campagne : pages `add-watch-list-trigger` et `remove-watch-list-trigger`.
    - Les pages `create`, `update` et `delete` existent aussi.
  - Inbox / labels :
    - `GET /inbox/labels` liste les labels de l'équipe, donc les labels custom comme « RENDEZ VOUS ».
    - `GET /inbox` liste les conversations (page, limit, userId).
    - `GET /inbox/{contactId}` renvoie les messages d'un contact.
    - `POST /inbox/conversations/labels/{contactId}` attache des labels.
    - Webhook `inboxLabelUpdated`.
- **Pagination** :
  - `GET /campaigns` : `offset`/`limit` (max 100) ou `page`.
  - `GET /campaigns/{id}/leads/` : `offset`/`limit` (défaut 100, **max 500**), tri du plus récent au plus ancien.
  - `GET /activities` : `offset`/`limit` (**max 100**), sans curseur. On incrémente l'offset de `limit` à chaque appel.
  - `GET /watchlist`, `GET /watchlist/signals`, `GET /watchlist/history` : `page`/`limit` (max 100). La réponse contient `page`, `limit`, `totalRecords`, `totalPages`.
  - `GET /inbox` : `page`/`limit`.
  - `GET /v2/unsubscribes/variables` : `offset`/`limit`.
- **Incrémental** :
  - `GET /activities` : filtre `minDate`/`maxDate` sur `createdAt`. C'est un vrai incrémental temporel.
  - `GET /watchlist/signals` : `receivedAtFrom`/`receivedAtTo`, `sortBy=receivedAt|createdAt`, et `status` (`new|old|handled|ignored`) pour ne lire que les nouveaux signaux. On peut ensuite les marquer `handled` via `PUT`.
  - Pour le reste (leads, campagnes, désinscriptions), on fait un balayage complet ou on s'appuie sur les webhooks.
- **Webhooks** :
  - Plafond : **200 webhooks par workspace**, désactivés compris. Un `targetUrl` ne peut être enregistré qu'une fois, quel que soit le `type`. Les deux cas renvoient `409`.
  - Un webhook peut cibler un seul `type` ou tous les événements (sans `type`). Le filtre par campagne passe par `?campaignId=`.
  - Événements :
    - Groupes d'état : `contacted, hooked, attracted, warmed, interested, notInterested`.
    - Email : `emailsSent/Opened/Clicked/Replied/Bounced/Failed/Interested/NotInterested`.
    - Désinscription : `entityUnsubscribed`, `variableUnsubscribed` et `emailsUnsubscribed`. Depuis le 30/03/2026, une désinscription émet les deux premiers et non plus `emailsUnsubscribed`.
    - LinkedIn : `linkedinSent/Opened/Replied/Interested/InviteAccepted/VisitDone…`.
    - WhatsApp, SMS, appels, `apiDone`, `manualInterested`.
    - `paused/resumed/stopped`, `campaignComplete`, `inboxLabelUpdated`, **`signalRegistered`** (nouveau signal d'un Signal Agent), `enrichmentDone/Error`, `contactSourcingDone/Failed`, `deliverabilityAlertTriggered`.
  - Payload : JSON calqué sur l'activité. Il contient `_id` (act_…), `type`, `createdAt`, `campaignId`, `leadId`, `contactId`, `stepId`, `sequenceStep`, les champs `lead*` et les champs du contact courant.
  - **Sécurisation : pas de signature HMAC documentée.** Le seul mécanisme est un `secret` optionnel fourni à la création. Il est chiffré au repos, jamais renvoyé par `GET` et immuable (rotation = supprimer puis recréer le webhook). Il est **renvoyé en clair dans le body JSON** (champ `secret`) à chaque appel. C'est un mot de passe partagé, pas une signature.
  - Si l'endpoint répond `404`/`410` ou si le DNS ne résout pas, lemlist **désactive** le webhook (`disabled: true`, `disabledReason: "deliveryError"`). Il n'est pas réactivé automatiquement.
  - Politique de retry sur les autres erreurs (5xx, timeout) : **non documentée, À VÉRIFIER**.
- **Quotas / rate limits** :
  - **20 requêtes / 2 secondes par clé API**, sur toutes les routes.
  - Headers : `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`. Ce dernier est au format date lisible, pas en epoch.
  - Au-delà, `429`. Le code `503` signifie « service temporairement en pause, réessayer ».
  - Campagnes ABM : 199 leads au maximum.
- **Coût / plan** :
  - Page tarifs officielle : « Developer tools (API, CLI & MCP) » est coché pour les 3 plans (Email, Multichannel, Enterprise). Prix affichés par utilisateur et par mois : Email 69 $ (55 $ en annuel), Multichannel 109 $ (87 $ en annuel), Enterprise sur devis.
  - « Intent signal agents » est listé dans tous les plans. Add-on « Buying intent signals » : 29 $ (21 $ en annuel), avec 100 signaux/mois.
  - Les crédits d'enrichissement (findEmail, findPhone…) se consomment sur le solde de crédits de l'équipe (add-on 2k crédits/mois).
  - Un site tiers (pricingsaas) signale que l'API, auparavant réservée à Enterprise, a été étendue à tous les plans en juillet 2026. **À VÉRIFIER** avec le compte du client.
- **Format des données** :
  - JSON, sauf l'export CSV par défaut (`format=json` possible). Certaines erreurs `400` sont en `text/plain`.
  - Identifiants préfixés : `cam_`, `lea_`, `ctc_`, `act_`, `usr_`, `tea_`.
  - Dates ISO 8601.
- **Champs qui nous intéressent** :
  - Lead : `_id`, `contactId`, `campaignId`, `email`, `firstName`, `lastName`, `companyName`, `companyDomain`, `jobTitle`, `linkedinUrl`, `phone`, `icebreaker`, variables custom, `isPaused`, statut (`interested`, `unsubscribed`…), `warnings[]`.
  - Activité : `type`, `createdAt`, `campaignId`, `leadId`, `stepId`, `sequenceStep`, `isThirdPartyReply`.
  - Signal : `_id`, `watchListId`, `watchListName`, `type` (dont `jobChange`, `newHire`, `promotion`, `linkedinPeopleProfile`, `linkedinCompanyProfile`, `linkedinKeywords`, `competitorReactions`, `linkedinProfileViews`, `companyIsHiring`, `companyRaisedFunds`, `companyEmployeeVisitedMyWebsite`, `buyingIntent`, `personBuyingIntent`, `technologyChange`…), `status`, `receivedAt`, `contact{firstName,lastName,email,jobTitle,linkedinUrl}`, `company{name,domain,linkedinUrl,industry}`.
  - `signalData` : par ex. `startDate`, `previousCompany` (changement de poste), `linkedinPeopleProfilePostUrl` / `PostContent`, `competitorReactionsEngagementType`, `linkedinProfileViewsJobTitle`, `fundingAmountUsd`…
- **Risques** (CGU, fiabilité) :
  - **Changement cassant au 1er décembre 2026** : « lead déjà dans la campagne » passera de `400 LEAD_ALREADY_IN_CAMPAIGN` à **`409`**, avec le même message. Il faut gérer les deux codes.
  - Le paramètre `deduplicate=true` est le **seul** contrôle « déjà dans une autre campagne ». Le réglage « remove duplicates » de la campagne ne s'applique pas aux ajouts via l'API.
  - L'écriture sur la fiche société partagée peut modifier des données vues par d'autres leads.
  - La clé API est liée à un utilisateur : si cet utilisateur quitte l'équipe, `403 API_USER_NOT_IN_TEAM`.
  - Le secret du webhook circule dans le body, d'où l'obligation de HTTPS.
  - Le webhook est désactivé silencieusement sur `404`/`410`, et les webhooks désactivés occupent toujours un des 200 emplacements.
  - Pagination par offset : risque de doublons ou de trous si les données bougent pendant le balayage.
  - CGU lemlist relatives à l'API et à l'usage des données LinkedIn : **À VÉRIFIER** (non lues).
- **À VÉRIFIER** :
  1. **Limite de taille des variables custom** (longueur max d'une valeur, nombre max de variables par lead) : non documentée.
  2. Politique de retry des webhooks sur 5xx ou timeout.
  3. Que se passe-t-il à l'ajout d'un lead dont l'email ou le domaine est déjà désinscrit ? La doc ne mentionne que « Email address is in the graveyard » (`400`). Le comportement exact face à la liste de désinscription n'est pas écrit.
  4. Lecture des labels **par conversation** : `GET /inbox` ne montre pas de champ `labels` dans le schéma. Alternatives : le webhook `inboxLabelUpdated`, ou l'état `interested` du lead.
  5. Quota de signaux réellement inclus dans le plan du client, et types de Signal Agents disponibles selon le plan.
  6. Plan exact du client (l'API est-elle bien active ?), et CGU.
- **Recommandation d'usage dans le projet** :
  - lemlist est la cible de push et la source principale de retours d'engagement :
    - webhooks `emailsReplied`, `linkedinReplied`, `interested`, `emailsBounced`, `entityUnsubscribed`, `variableUnsubscribed` vers notre endpoint HTTPS, avec contrôle du `secret` en temps constant et idempotence sur `_id` ;
    - en filet de sécurité, une réconciliation périodique via `GET /activities?version=v2&minDate=…`.
  - **Les Watch Lists sont lisibles par API** : il faut consommer `GET /watchlist/signals?status=new&receivedAtFrom=…` ou le webhook `signalRegistered` comme source de signaux pour le scoring, puis `PUT /watchlist/signals` (`handled`) une fois les signaux ingérés.
  - Les signaux internes (posts, visites…) peuvent être réinjectés via `external-signals`.
  - Limiter le client HTTP à 10 req/s avec un back-off qui respecte `Retry-After`.

#### Séquence de push recommandée (fondée uniquement sur la doc)

1. **Pré-vol (contrôle de dernière minute, juste avant l'appel)** :
   1. `GET /campaigns/{campaignId}` : la campagne existe et son statut convient (`running` ou `paused` selon la stratégie). Sinon, on abandonne.
   2. `GET /v2/unsubscribes/variables/{email}` puis `GET /v2/unsubscribes/variables/{domaine}` : un `200` signifie désinscrit, on n'envoie pas. Un `404` signifie non désinscrit, on continue. Si le `contactId` est connu : `GET /v2/unsubscribes/contacts/{contactId}`.
   3. Optionnel : `GET /leads?email=…&version=v2` pour connaître les campagnes ou statuts existants (`interested`, `unsubscribed`…) et appliquer nos règles métier.
   4. Contrôle interne : validation humaine toujours valide et score toujours au-dessus du seuil.
2. **Ajout idempotent** : `POST /campaigns/{campaignId}/leads/?deduplicate=true&updateStrategy=fillEmptyOnly` (ou `overwriteIgnoreEmpty`).
   - Body : `email`, `firstName`, `lastName`, `companyName`, `companyDomain`, `jobTitle`, `linkedinUrl`, `phone`, `icebreaker`, plus les variables custom (`accroche`, `scoreBucket`, `signalSource`…), avec des noms limités à `[A-Za-z0-9_- ]`.
   - Garder `findEmail` / `verifyEmail` à `false` si l'email est déjà vérifié en amont (Dropcontact), pour ne pas consommer de crédits.
   - Ne pas envoyer de clés `company*` autres que le nom et le domaine, pour ne pas écraser la fiche société partagée.
   - Le endpoint « never updates » : un rejeu ne crée jamais de doublon dans la même campagne.
3. **Gestion des réponses** :
   - `200` : stocker `_id` (lead), `contactId` et `warnings[]` (`FIELDS_KEPT`, `COMPANY_DOMAIN_IGNORED`…).
   - `400 "Lead already in the campaign"` ou `409` avec le même message (à partir du 01/12/2026) : traiter comme un succès idempotent, puis faire `GET /leads?email=` pour récupérer `_id`. Si les variables doivent changer : `PATCH /leads/{leadId}/variables`.
   - `409 "Lead already in other campaign"` : le lead est déjà engagé ailleurs. Statut « bloqué : autre campagne », pas de retry, revue humaine.
   - `409` « identifier already belongs to another contact » : conflit d'identité, revue humaine.
   - `400` autres (email invalide, graveyard, URL LinkedIn invalide) : erreur de données, pas de retry.
   - `403` (permissions ou utilisateur hors équipe) : alerte de configuration, file d'attente bloquée.
   - `404` (campagne introuvable) : alerte.
   - `429` / `503` / `5xx` : retry avec back-off exponentiel qui respecte `Retry-After`. Le rejeu est sûr grâce au « never updates ».
4. **Après le push** : abonnement par webhook (`contacted`, `emailsBounced`, `emailsReplied`, `interested`, désinscriptions), et réconciliation quotidienne via `GET /activities?campaignId=…&minDate=…`. Si besoin, `POST /leads/pause/{leadId}?campaignId=…` ou `POST /campaigns/{id}/leads/{leadIdOrEmail}/interested`.

---

### LinkedIn — engagement sur nos posts via Apify (ADR 0022) — statut : **vérifié (2026-12-15)**
- Doc : https://apify.com/harvestapi/linkedin-profile-posts, https://apify.com/harvestapi/linkedin-post-reactions, https://apify.com/harvestapi/linkedin-post-comments (schémas d'entrée lus via le MCP Apify, essai réel sur la page Pharmagreen).
- Appel : `POST https://api.apify.com/v2/acts/{acteur}/run-sync-get-dataset-items?timeout=280`, en-tête `Authorization: Bearer <jeton>`, entrée JSON.
- Sans compte ni cookie LinkedIn (pages publiques). Prix (offre gratuite) : 0,002 $ par post, réaction ou commentaire ; 5 $ offerts par mois.
- Limites : LinkedIn ne charge pas plus d'environ 1 200 réactions par post ; un outil tiers peut casser si LinkedIn change ses pages.

### Phantombuster (API v2)

- **Statut** : ⚠️ partiel. L'API v2 (launch, fetch-output, webhooks) est vérifiée dans la doc officielle. Les tarifs viennent d'un article du centre d'aide officiel daté de mai 2026, la page pricing n'ayant pas pu être lue. Les rate limits ne sont pas documentés.
- **Doc officielle** :
  - https://hub.phantombuster.com/docs/api
  - https://hub.phantombuster.com/llms.txt
  - https://hub.phantombuster.com/reference/post_agents-launch.md
  - https://hub.phantombuster.com/reference/get_agents-fetch-output.md
  - https://hub.phantombuster.com/reference/get_containers-fetch-result-object.md
  - https://hub.phantombuster.com/reference/get_containers-fetch-output.md
  - https://hub.phantombuster.com/docs/using-webhooks.md
  - Plans : https://support.phantombuster.com/hc/en-us/articles/4494623647250
- **Accès / authentification** :
  - Base : `https://api.phantombuster.com/api/v2`.
  - Header `X-Phantombuster-Key` (la page d'aperçu montre aussi `X-Phantombuster-Key-1`). Le passage de la clé en query `key=` est déconseillé par la doc.
  - Header optionnel `X-Phantombuster-Org`.
  - La clé se crée dans les Workspace settings et n'est affichée qu'une fois.
- **Endpoints utiles** :
  - `POST /agents/launch` : body `id`, `argument`/`arguments` (JSON), `bonusArgument` (usage unique), `saveArgument`, `maxInstanceCount`…
  - `POST /agents/launch-sync` : flux NDJSON du statut.
  - `GET /agents/fetch-output?id=…` : sortie du dernier container, « designed so that it's easy to get incremental data ». Paramètres `fromOutputPos`, `prevContainerId`, `prevStatus`.
  - `GET /containers/fetch-result-object` : `resultObject` (résultats JSON).
  - `GET /containers/fetch-output`.
- **Pagination** : sans objet. Les résultats sont des objets par container. La reprise de sortie se fait via `fromOutputPos`.
- **Incrémental** : `fetch-output` avec `prevContainerId` et `fromOutputPos`. Côté métier, l'incrémental dépend du Phantom lui-même (par ex. les « new results only »). **À VÉRIFIER** pour chaque Phantom.
- **Webhooks** :
  - Webhook personnalisé appelé **en fin d'exécution** d'un agent. Payload : `agentId`, `agentName`, `containerId`, `script`, `launchDuration`, `runDuration`, `exitCode`, `exitMessage` (`finished|killed|global timeout|org timeout|agent timeout|unknown`), `resultObject`.
  - Pas de signature. La doc conseille de passer un secret dans la query string de l'URL.
  - Configuration dans l'interface : Advanced Notification Settings.
- **Quotas / rate limits** : non documentés dans les pages lues (**À VÉRIFIER**). La consommation est mesurée en **heures d'exécution** par mois.
- **Coût / plan** (article d'aide officiel, « current as of May 2026 ») :

  | Plan | Prix /mois (annuel) | Exécution | Slots | Crédits IA | API |
  |---|---|---|---|---|---|
  | Start | 69 $ (56 $) | 20 h/mois | 5 | 10 000 | oui |
  | Grow | 159 $ (128 $) | 80 h/mois | 15 | 30 000 | oui |
  | Scale | 439 $ (352 $) | 300 h/mois | 50 | 90 000 | oui |

  Des sites tiers indiquent que les heures non consommées ne sont pas reportées (**À VÉRIFIER**).
- **Format des données** : JSON (`resultObject` sous forme de chaîne JSON). Les Phantoms produisent aussi des CSV/JSON téléchargeables.
- **Champs qui nous intéressent** : selon le Phantom, par exemple posts LinkedIn (URL, texte, auteur, date) ou engagers (profil, type de réaction). Il n'existe pas de schéma commun : **À VÉRIFIER** pour chaque Phantom retenu.
- **Risques** (CGU, fiabilité) :
  - **Risque principal : la CGU LinkedIn.** L'aide officielle LinkedIn (https://www.linkedin.com/help/linkedin/answer/a1341387) interdit les crawlers, bots et extensions qui scrapent ou automatisent l'activité. Les membres concernés « risk having their accounts restricted or shut down ».
  - Les Phantoms LinkedIn utilisent le cookie de session (`li_at`) d'un compte réel, avec un risque de restriction ou de bannissement de ce compte.
  - Fiabilité : les outils « may become non-operational without notice » (même source). Les sélecteurs cassent, les timeouts consomment des heures.
  - Données personnelles scrapées : il faut une base légale RGPD et informer les personnes (**À VÉRIFIER** avec le DPO).
- **À VÉRIFIER** :
  1. Les rate limits de l'API.
  2. Les tarifs actuels (https://phantombuster.com/pricing n'a pas pu être lue).
  3. Les Phantoms précis à utiliser et leur schéma de sortie.
  4. Le compte LinkedIn utilisé : dédié ou personnel, et l'acceptation du risque par le client.
- **Recommandation d'usage dans le projet** :
  - Utiliser Phantombuster en **source optionnelle et isolée** (connecteur désactivable) : collecte des posts et engagers pour la classification LLM, lancée par `agents/launch`, déclenchée par le webhook de fin puis `fetch-result-object`.
  - Ne jamais lier le pipeline critique à Phantombuster.
  - Privilégier les signaux natifs lemlist (Signal Agents `linkedinPeopleProfile`, `competitorReactions`, `linkedinKeywords`…), qui sont lisibles par API sans que le client n'opère lui-même de scraping.
  - Faire valider le risque CGU LinkedIn par écrit par le client.

---

### Dropcontact (API REST v1)

- **Statut** : ✅ vérifié. Doc développeur officielle complète. Les tarifs sont partiels (page pricing officielle lue, mais seuls les prix d'entrée sont affichés).
- **Doc officielle** :
  - https://developer.dropcontact.com/en/
  - Index et doc complète : https://developer.dropcontact.com/llms.txt, https://developer.dropcontact.com/llms-full-en.txt
  - OpenAPI : https://developer.dropcontact.com/openapi.json
  - Quickstart et référence : https://developer.dropcontact.com/en/quickstart/, https://developer.dropcontact.com/en/reference/
  - Format des enregistrements : https://developer.dropcontact.com/en/reference/input-record/, https://developer.dropcontact.com/en/reference/enriched-record/
  - Fonctionnement : https://developer.dropcontact.com/en/webhooks/, https://developer.dropcontact.com/en/credits/, https://developer.dropcontact.com/en/rate-limits/, https://developer.dropcontact.com/en/errors/
  - Tarifs : https://dropcontact.com/pricing
- **Accès / authentification** :
  - Base : `https://api.dropcontact.com`.
  - Header `X-Access-Token: <API_KEY>`. La clé se crée sur app.dropcontact.com/api.
- **Endpoints utiles** (⚠️ les chemins réels ne sont pas `/batch`) :
  - `POST /v1/enrich/all` : body `{"data":[…≤250 records], "siren": true, "language": "fr"|"en", "custom_callback_url": "…"}`. La réponse renvoie `request_id`, `credits_left`, `success`, `error`.
  - `GET /v1/enrich/all/{request_id}` : si `success:false` avec « Request not ready yet, try again in 30 seconds », on relance. `forceResults=true` renvoie les enregistrements déjà traités, avec un `status` `ready|in_progress`.
  - Webhook par défaut : `PUT`, `GET` et `DELETE /v1/enrich/webhook`.
  - `GET /v1/account/credits` : renvoie `credits`, sans consommer de crédit.
- **Pagination** : aucune. Une requête porte au plus 250 enregistrements et les résultats reviennent dans l'ordre d'envoi.
- **Incrémental** : sans objet (traitement à la demande). On corrèle par `request_id` et `custom_fields` (renvoyé tel quel, utile pour porter notre `lead_id` interne).
- **Webhooks** :
  - `custom_callback_url` dans la requête (recommandé) ou URL par défaut.
  - POST d'une liste `[{id, version:1, event_type:"enrich_api_result", occurred_at, data:{request_id, data:[…]}}]`.
  - Il faut répondre en moins de 400 en moins de 5 s.
  - Retries : 4 essais rapides, puis 10 essais espacés (de 16 s jusqu'à environ 2 h 15), soit 14 essais au total.
  - Doublons et désordre possibles : dédoublonner par `request_id`.
  - **Pas de signature.** Les IPs sources sont fixes : `18.202.84.106`, `52.48.65.147`, `54.74.141.102` (allowlist possible).
- **Quotas / rate limits** : **60 requêtes/s**, **250 contacts par requête**, **15 kB par enregistrement** (`custom_fields` compris), `429` en cas de dépassement. Polling toutes les 30 s ou webhook.
- **Coût / plan** :
  - Modèle « Pay on Success » :
    - Enrichissement : 1 crédit seulement si un email vérifié est trouvé. Il est réservé à l'envoi et restitué si rien n'est trouvé.
    - **Vérification d'un email fourni : 1 crédit consommé et non restitué.**
    - Crédits insuffisants pour toute la requête : **`403` pour toute la requête**.
  - Page pricing : Starter **dès 79 €/mois**, Growth **dès 120 €/mois** (ajoute « Credits carry over »), de 500 à 150 000 crédits/mois selon le palier, -20 % en annuel. Enterprise « From 200,000 credits / month ». « API & MCP access » est inclus dès Starter.
  - Prix exact par palier de crédits : **À VÉRIFIER** (les sites tiers se contredisent).
- **Format des données** : JSON. Qualification d'email composite `localpart@domaine`, localisée selon `language`. Partie locale : `nominatif`/`nominative`, `catch-all`, `generique`/`generic`, `Ne_Pas_Contacter`/`Do_Not_Contact`, `non_validé`/`non_validated`, `invalide`/`invalid`. Domaine : `pro`, `perso`, `school`, `jetable`/`disposable`, `domaine invalide`/`invalid domain`. Exemple : `nominatif@pro`.
- **Champs qui nous intéressent** :
  - En entrée : `first_name`, `last_name`, `full_name`, `email`, `linkedin`, `company`, `website`, `company_linkedin`, `num_siren`, `custom_fields`. Il faut au moins un identifiant société, un email ou une URL LinkedIn.
  - En sortie : `civility`, `email[] {email, qualification}`, `linkedin`, `job`, `mobile_phone`, `phone` (standard de la société), `company`, `website`, `company_linkedin`, `nb_employees`, `siren`, `siret`, `siret_address/zip/city`, `naf5_code`, `naf5_des`, `vat`, `country`, `custom_fields`.
- **Risques** (CGU, fiabilité) :
  - Conformité RGPD revendiquée : « 100% GDPR compliant », la FAQ affirme qu'il « does not use any contact databases » (algorithmes en temps réel), et le traitement CRM se fait « on EU-based servers ». Ce sont des **affirmations de l'éditeur** : DPA et sous-traitants **À VÉRIFIER**.
  - La vérification d'un email fourni coûte toujours 1 crédit.
  - `catch-all` signifie délivrabilité incertaine.
  - Le webhook n'est pas signé.
- **À VÉRIFIER** :
  1. Le palier de crédits et le prix exacts du client.
  2. Le DPA / contrat de sous-traitance RGPD.
  3. Le comportement de `siren=true` hors France.
  4. La signification de `employee_count`, qui n'est « Only available on the Free and Growth plans ».
- **Recommandation d'usage dans le projet** :
  - Utiliser Dropcontact comme **enrichisseur principal avant validation humaine** : lots de 250 au maximum, `siren=true`, `language=fr`, `custom_callback_url` vers notre endpoint (filtré sur les 3 IPs et dédoublonné par `request_id`), notre `lead_id` dans `custom_fields`.
  - Ne pousser vers lemlist que les emails `nominatif@pro`. Mettre les `catch-all` en revue humaine.
  - Ne pas soumettre d'email déjà vérifié, pour éviter un crédit non remboursé.
  - Vérifier le solde via `/v1/account/credits` avant chaque lot.

---

### Kaspr

- **Statut** : ⚠️ partiel. Une API publique officielle existe (page développeurs, article d'aide mis à jour le 09/03/2026, référence hébergée sur Stoplight), mais la référence n'a pas pu être lue (rendu JavaScript). Endpoints et rate limits sont donc à confirmer.
- **Doc officielle** :
  - https://www.kaspr.io/developers-api
  - Référence : https://kaspr.stoplight.io/docs/kaspr-api/branches/main/2ptd62aajjv62-introduction
  - Aide : https://help.kaspr.io/en/articles/8857583-how-to-setup-kaspr-api
  - Tarifs : https://www.kaspr.io/pricing
- **Accès / authentification** :
  - Clé API sur https://app.kaspr.io/settings/api.
  - L'exemple de l'aide envoie la clé dans le header `Authorization`, avec `Content-Type: application/json`.
  - La FAQ indique qu'un header doit préciser la **v2** de l'API (nom exact du header **À VÉRIFIER**).
  - L'accès API est **« available only upon request »** selon la page pricing.
- **Endpoints utiles** :
  - Seul endpoint montré dans l'aide officielle : `POST https://api.developers.kaspr.io/profile/linkedin`, body `{ "name": …, "id": … }` (id ou slug LinkedIn). La FAQ mentionne un champ `dataToGet`.
  - Un blog tiers cite `api.kaspr.io/v2/person/enrich` (non confirmé).
  - Les URLs Sales Navigator ne sont pas acceptées, selon un site tiers (**À VÉRIFIER**).
- **Pagination** : sans objet (une requête par profil).
- **Incrémental** : sans objet.
- **Webhooks** : aucun trouvé dans les sources officielles (**À VÉRIFIER**).
- **Quotas / rate limits** : l'aide officielle indique des limites « par heure ou par jour selon le plan », sans chiffres. Des sites tiers citent 20 ou 60 req/min (**À VÉRIFIER**).
- **Coût / plan** (page pricing officielle, par utilisateur et par mois) :
  - Free : 0 €, **pas d'API**.
  - Starter : 45 / 59 € (mensuel ou annuel non précisé sur la page), « Limited API access », sur demande. Emails B2B illimités, 100 téléphones/mois, 3 000 exports/an.
  - Business : 79 / 99 €, API sur demande. 200 téléphones et 200 emails directs/mois, 12 000 exports/an.
  - Organization : annuel uniquement, 5 utilisateurs minimum, API incluse.
  - Consommation : crédits par type de donnée (téléphone, email direct, email B2B), plus **1 crédit d'export par appel réussi**. Selon l'aide, « Each successful request costs one credit », même pour un contact déjà demandé.
- **Format des données** : JSON (**À VÉRIFIER** dans la référence Stoplight).
- **Champs qui nous intéressent** : emails pro et directs, téléphones mobiles, intitulé de poste, société, à partir d'une URL LinkedIn (description marketing officielle). Le schéma exact est **À VÉRIFIER**.
- **Risques** (CGU, fiabilité) :
  - L'accès est accordé sur demande : délai et refus possibles.
  - La refacturation des appels répétés oblige à mettre en cache de notre côté.
  - Données issues d'une base de contacts : base légale RGPD et information des personnes **À VÉRIFIER** (Kaspr est une base de données, à la différence de Dropcontact).
  - Le statut 2026 de l'API est confirmé par l'article d'aide mis à jour le 09/03/2026.
- **À VÉRIFIER** :
  1. La référence Stoplight complète : endpoints, header de version, rate limits.
  2. Le plan du client et si l'API est activée sur son compte.
  3. Le DPA.
- **Recommandation d'usage dans le projet** : à utiliser en **complément optionnel** (téléphone mobile, ou email quand Dropcontact échoue), seulement si le client a un plan Business ou Organization avec API activée. À appeler après validation humaine uniquement, pour économiser les crédits, avec un cache local par URL LinkedIn.

---

### API Anthropic (Claude) : Haiku et Sonnet

- **Statut** : ✅ vérifié. Page de tarification officielle lue le 2026-11-25.
- **Doc officielle** :
  - Tarifs : https://platform.claude.com/docs/en/about-claude/pricing (et https://claude.com/pricing)
  - Sorties structurées : https://platform.claude.com/docs/en/build-with-claude/structured-outputs
  - Batch : https://platform.claude.com/docs/en/build-with-claude/batch-processing
  - Prompt caching : https://platform.claude.com/docs/en/build-with-claude/prompt-caching
  - Rate limits : https://platform.claude.com/docs/en/api/rate-limits
- **Accès / authentification** :
  - Clé API de la Claude Console, header `x-api-key`, SDK officiel `@anthropic-ai/sdk` (TypeScript).
  - Endpoint `POST /v1/messages`. Batch : `POST /v1/messages/batches`.
- **Endpoints utiles** :
  - Messages API pour la classification et la génération.
  - Message Batches pour l'asynchrone : -50 %, résultats dans un ordre quelconque, à indexer par `custom_id`.
  - `POST /v1/messages/count_tokens` pour mesurer les tokens.
- **Pagination** : sans objet (les résultats de batch se lisent en flux).
- **Incrémental** : sans objet.
- **Webhooks** : non utilisés. Pour les batches, on interroge `processing_status` jusqu'à `ended`.
- **Quotas / rate limits** : par tier d'usage (Start / Build / Scale), voir la page rate limits.
- **Coût / plan** (USD par million de tokens, page officielle) :

  | Modèle | Input | Cache write 5 min | Cache hit | Output | Batch in/out |
  |---|---|---|---|---|---|
  | **Claude Haiku 5.5** (`claude-haiku-5-5`, prompts ≤ 100k tokens) | 0,10 | 0,125 | 0,01 | 0,50 | 0,05 / 0,25 |
  | Claude Haiku 5.5 (prompts > 100k tokens) | 0,50 | 0,625 | 0,05 | 2,50 | 0,25 / 1,25 |
  | Claude Haiku 4.5 | 1 | 1,25 | 0,10 | 5 | 0,50 / 2,50 |
  | **Claude Sonnet 5.5** (`claude-sonnet-5-5`) | 2 | 2,50 | 0,10 | 10 | 1 / 5 |
  | Claude Sonnet 5 | 2 | 2,50 | 0,20 | 10 | 1 / 5 |
  | Claude Sonnet 4.6 | 3 | 3,75 | 0,30 | 15 | 1,50 / 7,50 |

  - Batch API : **-50 %** sur l'input et l'output. Les remises batch et cache se cumulent.
  - Cache : écriture à 1,25× (5 min) ou 2× (1 h), lecture à 0,1× (0,05× sur Sonnet 5.5).
- **Format des données** :
  - JSON. **Structured outputs** (stable) : `output_config: { format: { type: "json_schema", … } }`, ou `client.messages.parse()` avec Zod en TypeScript. Supporté par Haiku 5.5 et Sonnet 5.5.
  - Limites du schéma : pas de `minLength`/`maxLength`/`minimum`, pas de `oneOf`, `additionalProperties: false` obligatoire.
  - Tool use avec `strict: true`. ⚠️ Sur Sonnet 5.5, `tool_choice` forcé (`any`/`tool`) renvoie un `400` : il faut utiliser structured outputs.
- **Champs qui nous intéressent** :
  - `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens` (suivi de coût).
  - `stop_reason` : vérifier `refusal` et `max_tokens` avant de parser.
  - `custom_id` (batch).
- **Risques** (CGU, fiabilité) :
  - Coûts cachés :
    - Haiku 5.5 et Sonnet 5.5 ont la **réflexion adaptative activée par défaut**, et les tokens de réflexion sont facturés en output. Il faut régler l'effort (`output_config.effort: "low"` pour la classification).
    - Les définitions d'outils ajoutent environ 286 tokens par requête.
    - Le tokenizer des modèles récents produit environ 30 % de tokens de plus que les anciens modèles pour le même texte.
  - Données personnelles envoyées au LLM : le DPA Anthropic et la rétention sont **À VÉRIFIER** côté client.
- **Estimation de coût** (tarifs ci-dessus, hors réflexion et hors overhead d'outils) :
  - **(a) Classification de 5 000 posts/mois avec Haiku 5.5** (800 tokens in, 150 out) :
    - Input : 4,0 M × 0,10 $ = 0,40 $. Output : 0,75 M × 0,50 $ = 0,375 $.
    - **≈ 0,78 $/mois**, soit **≈ 0,39 $/mois en Batch**.
    - Pour comparaison, Haiku 4.5 coûterait ≈ 7,75 $/mois (3,88 $ en Batch).
    - Même avec 3× plus de tokens réels (réflexion, prompt système), on reste sous 3 $/mois.
  - **(b) Icebreaker + accroche pour 2 000 contacts/mois avec Sonnet 5.5** (2 500 tokens in, 250 out) :
    - Input : 5,0 M × 2 $ = 10 $. Output : 0,5 M × 10 $ = 5 $.
    - **≈ 15 $/mois**, soit **≈ 7,50 $/mois en Batch**.
    - Si environ 1 500 des 2 500 tokens forment un prompt système commun mis en cache (lecture à 0,10 $/M), l'input tombe à environ 5,3 $, soit **≈ 10 $/mois** en temps réel.
    - La réflexion à l'effort par défaut (`high`) peut doubler ou tripler l'output (+5 à 10 $). À mesurer sur un échantillon avec `count_tokens` et `usage`.
  - **Total LLM ordre de grandeur : 10 à 30 $/mois.** Négligeable devant lemlist, Dropcontact et Phantombuster.
- **À VÉRIFIER** :
  1. Le nombre réel de tokens par appel, sur un échantillon et avec le tokenizer des modèles visés.
  2. La taille minimale de préfixe cacheable pour Haiku 5.5 et Sonnet 5.5 (512 à 4 096 tokens selon le modèle).
  3. Le tier de rate limit du compte.
  4. Les exigences RGPD et DPA du client.
- **Recommandation d'usage dans le projet** :
  - **Haiku 5.5** pour la classification des posts : structured outputs (enum de catégories, score, justification courte), `effort: "low"`, traitement nocturne en Batch.
  - **Sonnet 5.5** pour la génération d'icebreaker et d'accroche : structured outputs `{icebreaker, accroche}`, prompt système stable mis en cache, Batch si la génération précède la file de validation humaine.
  - Journaliser `usage` pour suivre le coût réel.


### Claude (Anthropic) — enrichissement (ADR 0010)
- **Statut** : ✅ vérifié le 27/11/2026 sur platform.claude.com (pages pricing, web-search-tool, web-fetch-tool).
- **Accès** : clé API (console Anthropic), saisie chiffrée dans Connecteurs → Claude. Test de la clé par `GET /v1/models`, gratuit et en lecture seule.
- **SDK** : `@anthropic-ai/sdk` 1.8.0 (épinglé).
- **Outils serveur** : `web_search_20250305` (`max_uses`, `blocked_domains: linkedin.com`, `user_location` FR) et `web_fetch_20250910` (`max_uses` 3, même blocage). Les versions `_20260209` et suivantes ajoutent le filtrage dynamique ; la documentation ne donne pas de tableau des versions par modèle (À VÉRIFIER avant d'en changer).
- **Tarifs** (27/11/2026) :
  - Haiku 5.5 : 0,10 $ / 0,50 $ par million de tokens, puis 0,50 $ / 2,50 $ au-delà de 100 000 tokens en entrée ;
  - Sonnet 5.5 : 2 $ / 10 $ ;
  - Opus 5.5 : 4 $ / 20 $ ;
  - recherche web : **10 $ pour 1 000 recherches**, plus les tokens des résultats ;
  - web fetch : **aucun frais d'outil**, seulement les tokens.
- **Batch API** : compatible avec ces outils, mais la remise de 50 % sur les frais de recherche n'est pas documentée (non utilisé pour l'instant).
- **Garde-fous** : faits sans URL réellement consultée écartés, budget mensuel, cache de 90 jours, contenu web traité comme une donnée.
