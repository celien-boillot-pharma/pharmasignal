# ADR 0022 — Engagement LinkedIn par Apify (page Pharmagreen et profils de l'équipe)

Date : 15/12/2026 · Statut : accepté

## Contexte
Le signal « Engagement sur un post Pharmagreen » (+15, demi-vie 14 j) existait dans le scoring sans aucune source.
L'agent lemlist équivalent coûte 50 crédits (≈ 0,50 $) par personne. Apify (Actors harvestapi, sans compte ni cookie
LinkedIn, pages publiques) coûte 0,002 $ par post, réaction ou commentaire lu. Essai du 15/12/2026 sur les 5 derniers
posts de la page : 138 éléments (≈ 0,28 $), 78 personnes, dont 1 officine de la base (déjà cliente). Célien veut suivre la
page et les posts de Laurent, plus vus par des pharmaciens.

## Décision
- Connecteur `linkedin_apify` (catalogue « Prospection »), lancé au passage de 7 h. Secret : jeton API Apify. Config :
  `targets` (adresses de pages / profils), `maxPostAgeDays` (21), `maxPostsPerTarget` (10), `maxItemsPerRun` (400).
- Trois appels : la liste des posts (sans réactions), puis réactions et commentaires **seulement** pour les posts nouveaux
  ou dont les compteurs ont augmenté (≥ 2 et ≥ 10 %), dans la limite de `maxItemsPerRun`. Compteurs gardés dans le curseur.
- Sont ignorés : les pages entreprises, les personnes dont l'intitulé contient « Pharmagreen », les noms d'un seul mot.
- Rattachement par **nom** : nouvelle étape, la dernière, de la résolution d'identité (`personName` sur un signal) :
  « prénom nom » du contact, sans accents, casse ni ponctuation. Un nom porté par des contacts de plusieurs officines est
  ignoré (homonymes). Confiance 0,7.
- Non rattachés : file de revue (une entrée par personne et par passage) si l'intitulé évoque l'officine (pharmacien,
  officine, titulaire, préparateur) sans évoquer l'industrie (délégué, commercial, marketing, fondateur, groupement…), sinon ignorés.
- Les profils de l'équipe ne publient souvent que des repartages des posts de la page : ils sont ignorés (`includeReposts:false`),
  la page étant déjà suivie.
- L'appel POST lance un job chez Apify : rien n'est écrit dans un outil Pharmagreen ni sur LinkedIn.

## Conséquences
- Coût attendu : quelques dollars par mois (offre gratuite Apify : 5 $/mois). Plafond par passage réglable.
- Le rattachement par nom peut se tromper sur un homonyme unique dans la base : la preuve (post et profil LinkedIn)
  est dans le signal, et le signal ne pèse que +15 (2 occurrences au plus).
- Les vues de profil restent hors périmètre (seul le propriétaire du compte les voit ; lemlist jugé trop cher).
