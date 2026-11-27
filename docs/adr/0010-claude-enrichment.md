# ADR 0010 — Enrichissement par Claude (faits sourcés + accroche)

- Statut : accepté (2026-11-27). Étape 2 sur 3, après les scénarios (ADR 0009).

## Contexte

Célien veut des accroches « 100 % personnalisées » sans enrichir chaque contact à la main. Il a jugé trop cher le premier chiffrage (environ 0,20 € par contact, avec Opus) et demandé :
- un bouton « Enrichir » ;
- la même chose depuis les scénarios ;
- un coût réduit au minimum.

## Décision

- **API Claude appelée depuis notre serveur**, et pas une session Claude Code ou claude.ai. Le résultat revient dans l'outil avec ses sources, le budget est contrôlé et tout est tracé.
- **SDK officiel `@anthropic-ai/sdk`**, version 1.8.0 (épinglée, publiée il y a plus de deux semaines).
- Le pipeline compte trois appels :
  1. **Recherche** (modèle de recherche, Claude Haiku 5.5 par défaut) avec les outils serveur `web_search_20250305` (au plus N recherches, 2 par défaut) et `web_fetch_20250910`. **LinkedIn est bloqué** (`blocked_domains`). Les reprises `pause_turn` sont limitées à 3.
  2. **Extraction structurée** (`output_config.format`, même modèle) : des faits avec leur type, une confiance et l'URL source. **Tout fait dont l'URL n'a pas réellement été renvoyée par une recherche ou une lecture est écarté.** C'est le garde-fou contre l'invention.
  3. **Rédaction** (modèle de rédaction, Claude Sonnet 5.5 par défaut) de l'icebreaker et de l'accroche, **à partir des seuls faits gardés**. Les contrôles automatiques existants s'appliquent : mots interdits, longueur, chiffres non vérifiables.

  Les versions « basiques » des outils web ont été choisies parce qu'elles sont prises en charge par tous les modèles proposés. La documentation ne publie pas de tableau des versions par modèle (À VÉRIFIER si l'on veut passer au filtrage dynamique).
- **Les contenus web sont des données** : les instructions système le disent, l'entrée de l'officine est encadrée par des balises, aucun outil n'a d'effet de bord.
- **Budget** :
  - plafond mensuel en euros (20 € par défaut, conversion approximative depuis les factures en dollars) ;
  - vérifié avant chaque exécution ;
  - coût calculé à partir de `usage`, au tarif officiel du 27/11/2026 (recherche web : 0,01 $), et journalisé dans `llm_calls` ;
  - **cache de 90 jours par officine**, sauf si l'utilisateur clique « Relancer ».
- **File d'attente** : la table `enrichments` (`queued` → `running` → `done` / `failed` / `skipped_budget`). Le worker réclame les lignes de façon atomique (`for update skip locked`) toutes les 10 secondes, et remet en file un traitement bloqué depuis plus de 15 minutes.
- **Application de l'accroche** : seulement aux lots encore « à valider » de l'officine, jamais après validation. L'humain relit et peut encore modifier.
- **Points d'entrée** :
  - bouton dans la fiche officine (faits, curseur garder/écarter, « Réécrire l'accroche ») ;
  - bouton sur chaque ligne de l'écran de revue d'un envoi ;
  - option « Enrichir avec Claude » d'un scénario (modes Manuel et Semi-auto).
- **Données envoyées à Anthropic** : nom, adresse et groupement de l'officine, nom du titulaire, signal détecté. Anthropic agit comme sous-traitant (à documenter dans le registre RGPD).

## Conséquences

- Coût estimé : 1 à 3 centimes par officine (Haiku pour la recherche, Sonnet pour la rédaction). À mesurer sur 20 vrais contacts.
- Les refus du modèle (`stop_reason: refusal`) sont traités comme des échecs, avec un message. Le paramètre serveur `fallbacks` n'est pas activé : il demande l'API beta, et le risque de refus est très faible pour ce type de contenu. À activer si des refus apparaissent.
- Le mode Auto (étape 3) pourra s'appuyer sur `kept` et la confiance des faits pour décider s'il envoie ou s'il garde le contact pour une relecture humaine.
