# ADR 0014 — Connexion OAuth aux outils internes (MCP)

- Statut : accepté (2026-11-30). Demande de Célien : certains outils internes (Pharmacall, et Pharmagreen-Prosect sur Lovable) authentifient avec un OAuth standard lié aux comptes. L'outil doit demander l'autorisation, sans jeton à copier.

## Constat (vérifié en direct sur `pharmagreen-prospect.lovable.app/mcp`)

- `401` avec `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource`.
- Serveur d'autorisation Supabase Auth : `registration_endpoint` (enregistrement dynamique), PKCE `S256`, `authorization_code` + `refresh_token`, client public (`none`).

C'est le parcours standard de la spécification d'autorisation MCP.

## Décision

- Le SDK MCP officiel (`auth()`, `OAuthClientProvider`) gère la découverte, l'enregistrement dynamique, PKCE et le renouvellement. La plateforme fournit `StoredOAuthProvider`. Le client enregistré, les jetons et le vérificateur PKCE sont stockés **chiffrés** dans `credentials` (`<connecteur>:oauth_*`), et ne sont jamais renvoyés au front.
- Parcours :
  1. « Se connecter avec mon compte » (Admin) appelle `POST /api/connectors/:key/oauth/start`, qui renvoie l'URL d'autorisation ;
  2. la personne autorise avec son propre compte ;
  3. le serveur d'autorisation redirige vers `GET /api/connectors/oauth/callback` ;
  4. l'outil échange le code, teste la connexion et renvoie vers `/connecteurs`.
- Route de retour publique : la preuve est le `state`, aléatoire, à usage unique et valable 15 minutes. La décision est tracée dans `audit_log`.
- Un jeton collé reste prioritaire, pour les outils qui en donnent un. « Déconnecter » efface les jetons et désactive le connecteur.
- Rien ne change sur la sécurité MCP : seuls les outils **de lecture**, cochés un par un, sont appelés.

## Conséquences

- L'adresse de retour doit être joignable par le navigateur de la personne : `API_PUBLIC_URL`, par défaut l’adresse de l’interface (`WEB_ORIGIN`, qui relaie `/api`) : `http://localhost:5173` en local. Sur le serveur Medigreen, ce sera l'URL HTTPS publique.
- Si le serveur d'autorisation refuse une adresse de retour `http://localhost`, la connexion ne sera possible qu'une fois l'outil installé en HTTPS.

## Complément (2026-12-01) : Airtable en OAuth, en lecture

- Airtable n'a pas d'enregistrement dynamique. Une intégration est créée **une fois** sur `airtable.com/create/oauth`, avec uniquement les scopes `data.records:read` et `schema.bases:read` et l'URL de retour de l'outil ; `http://localhost` est accepté, sinon HTTPS. On colle son Client ID, plus le secret s'il a été généré.
- Client `oauth2.ts`, conforme à la référence officielle :
  - autorisation `https://airtable.com/oauth2/v1/authorize` et jeton `…/token`, en `x-www-form-urlencoded` ;
  - PKCE S256 ; `client_id` dans le corps sans secret, HTTP Basic obligatoire avec un secret ;
  - jeton d'accès de 60 minutes, renouvelé 2 minutes avant expiration ;
  - jeton de renouvellement **changé à chaque renouvellement** (l'ancien est invalidé) et valable 60 jours ;
  - un 409 (renouvellement en concurrence) relit le stockage ; un 400 ou 401 au renouvellement efface l'autorisation et demande de se reconnecter.
- Un Personal Access Token collé reste prioritaire. Les tables Airtable supplémentaires réutilisent l'autorisation principale.
