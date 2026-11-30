import { randomBytes } from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';

/**
 * OAuth for MCP servers (MCP authorization spec): protected-resource discovery → authorization server metadata →
 * dynamic client registration → authorization code + PKCE (S256) → access / refresh tokens.
 * The person authorizes with their own account in the browser: nobody copies a token. Everything the flow needs to
 * remember (registered client, PKCE verifier, tokens) goes through an `OAuthStore`, encrypted by the platform.
 */

export interface OAuthStore {
  get(field: string): Promise<string | null>;
  set(field: string, value: string | null): Promise<void>;
}

export const OAUTH_FIELDS = { client: 'oauth_client', tokens: 'oauth_tokens', verifier: 'oauth_verifier' } as const;

export class StoredOAuthProvider implements OAuthClientProvider {
  /** Set by the SDK when the person must authorize in the browser. */
  authorizationUrl?: URL;

  constructor(
    private readonly store: OAuthStore,
    private readonly redirect: string,
    private readonly stateValue?: string,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Pharmagreen Signals (lecture seule)',
      redirect_uris: [this.redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    return this.stateValue ?? randomBytes(24).toString('base64url');
  }

  private async json<T>(field: string): Promise<T | undefined> {
    const v = await this.store.get(field);
    if (!v) return undefined;
    try {
      return JSON.parse(v) as T;
    } catch {
      return undefined;
    }
  }

  clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    return this.json<OAuthClientInformationMixed>(OAUTH_FIELDS.client);
  }
  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    await this.store.set(OAUTH_FIELDS.client, JSON.stringify(info));
  }
  tokens(): Promise<OAuthTokens | undefined> {
    return this.json<OAuthTokens>(OAUTH_FIELDS.tokens);
  }
  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.store.set(OAUTH_FIELDS.tokens, JSON.stringify(tokens));
  }
  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url;
  }
  async saveCodeVerifier(v: string): Promise<void> {
    await this.store.set(OAUTH_FIELDS.verifier, v);
  }
  async codeVerifier(): Promise<string> {
    const v = await this.store.get(OAUTH_FIELDS.verifier);
    if (!v) throw new Error('Vérificateur PKCE introuvable : relancez la connexion.');
    return v;
  }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    if (scope === 'all' || scope === 'client') await this.store.set(OAUTH_FIELDS.client, null);
    if (scope === 'all' || scope === 'tokens') await this.store.set(OAUTH_FIELDS.tokens, null);
    if (scope === 'all' || scope === 'verifier') await this.store.set(OAUTH_FIELDS.verifier, null);
  }
}

/** Step 1: registers the platform if needed and returns the URL where the person authorizes (or « already authorized »). */
export async function startMcpOAuth(serverUrl: string, store: OAuthStore, redirectUrl: string, state: string, fetchFn?: typeof fetch): Promise<{ authorized: true } | { authorizeUrl: string }> {
  const provider = new StoredOAuthProvider(store, redirectUrl, state);
  const r = await auth(provider, { serverUrl, ...(fetchFn ? { fetchFn } : {}) });
  if (r === 'AUTHORIZED') return { authorized: true };
  if (!provider.authorizationUrl) throw new Error('Le serveur n’a pas fourni d’adresse d’autorisation.');
  return { authorizeUrl: provider.authorizationUrl.toString() };
}

/** Step 2 (callback): exchanges the code for tokens (PKCE verifier from step 1). */
export async function finishMcpOAuth(serverUrl: string, store: OAuthStore, redirectUrl: string, code: string, fetchFn?: typeof fetch): Promise<void> {
  const provider = new StoredOAuthProvider(store, redirectUrl);
  const r = await auth(provider, { serverUrl, authorizationCode: code, ...(fetchFn ? { fetchFn } : {}) });
  if (r !== 'AUTHORIZED') throw new Error('Autorisation non finalisée.');
  await store.set(OAUTH_FIELDS.verifier, null);
}
