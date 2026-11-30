import { createHash, randomBytes } from 'node:crypto';
import type { OAuthStore } from './mcp-oauth.js';

/**
 * OAuth 2.0 authorization code + PKCE (S256) with a PRE-REGISTERED client (no dynamic registration), e.g. Airtable.
 * Airtable (verified 2026-12-01, airtable.com/developers/web/api/oauth-reference):
 *   - authorize https://airtable.com/oauth2/v1/authorize, token https://airtable.com/oauth2/v1/token (form-encoded);
 *   - state 16-1024 chars and code_verifier 43-128 chars in [A-Za-z0-9._-]; code single use, valid 10 min;
 *   - client secret optional: with one, HTTP Basic is REQUIRED; without, client_id goes in the body (Basic forbidden);
 *   - access token 60 min, refresh token 60 days and ROTATED at each refresh (the old pair is invalidated);
 *   - 409 = the token was refreshed concurrently: re-read the store instead of refreshing again.
 */

export interface OAuth2Provider {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
}

export const AIRTABLE_OAUTH: OAuth2Provider = {
  authorizeUrl: 'https://airtable.com/oauth2/v1/authorize',
  tokenUrl: 'https://airtable.com/oauth2/v1/token',
  scopes: ['data.records:read', 'schema.bases:read'], // read only: records and base structure
};

export interface OAuth2Client {
  clientId: string;
  clientSecret?: string | null;
  redirectUrl: string;
}

interface StoredTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number; // epoch ms
  refresh_expires_at?: number;
  scope?: string;
}

const b64url = (b: Buffer) => b.toString('base64url');
export const newPkce = () => {
  const verifier = b64url(randomBytes(48)); // 64 chars, [A-Za-z0-9_-]
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
};

export async function startOAuth2(p: OAuth2Provider, c: OAuth2Client, store: OAuthStore, state: string): Promise<string> {
  const { verifier, challenge } = newPkce();
  await store.set('oauth_verifier', verifier);
  const u = new URL(p.authorizeUrl);
  u.search = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: c.redirectUrl,
    response_type: 'code',
    scope: p.scopes.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return u.toString();
}

async function tokenRequest(p: OAuth2Provider, c: OAuth2Client, params: Record<string, string>, fetchFn: typeof fetch): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  const body = new URLSearchParams(params);
  if (c.clientSecret) headers.authorization = `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`;
  else body.set('client_id', c.clientId);
  return fetchFn(p.tokenUrl, { method: 'POST', headers, body: body.toString() });
}

async function saveTokens(store: OAuthStore, j: Record<string, unknown>, now: number): Promise<StoredTokens> {
  const t: StoredTokens = {
    access_token: String(j.access_token),
    refresh_token: typeof j.refresh_token === 'string' ? j.refresh_token : undefined,
    expires_at: now + Number(j.expires_in ?? 3600) * 1000,
    refresh_expires_at: j.refresh_expires_in ? now + Number(j.refresh_expires_in) * 1000 : undefined,
    scope: typeof j.scope === 'string' ? j.scope : undefined,
  };
  await store.set('oauth_tokens', JSON.stringify(t));
  return t;
}

const oauthError = async (r: Response) => {
  const j = (await r.json().catch(() => ({}))) as { error?: string; error_description?: string };
  return new Error(`OAuth ${r.status} : ${j.error_description ?? j.error ?? 'erreur inconnue'}`);
};

export async function finishOAuth2(p: OAuth2Provider, c: OAuth2Client, store: OAuthStore, code: string, fetchFn: typeof fetch = fetch): Promise<void> {
  const verifier = await store.get('oauth_verifier');
  if (!verifier) throw new Error('Vérificateur PKCE introuvable : relancez la connexion.');
  const r = await tokenRequest(p, c, { grant_type: 'authorization_code', code, redirect_uri: c.redirectUrl, code_verifier: verifier }, fetchFn);
  await store.set('oauth_verifier', null); // the code and its verifier are single use, even on failure
  if (!r.ok) throw await oauthError(r);
  await saveTokens(store, (await r.json()) as Record<string, unknown>, Date.now());
}

/** A valid access token, refreshed (and rotated) when it expires within 2 minutes. Null when never authorized. */
export async function oauth2AccessToken(p: OAuth2Provider, c: OAuth2Client, store: OAuthStore, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<string | null> {
  const raw = await store.get('oauth_tokens');
  if (!raw) return null;
  const t = JSON.parse(raw) as StoredTokens;
  if (t.expires_at - now > 120_000) return t.access_token;
  if (!t.refresh_token) throw new Error('Autorisation expirée : cliquez « Se connecter avec mon compte ».');
  const r = await tokenRequest(p, c, { grant_type: 'refresh_token', refresh_token: t.refresh_token }, fetchFn);
  if (r.status === 409) {
    // Refreshed concurrently by another process: use what it stored.
    const again = JSON.parse((await store.get('oauth_tokens')) ?? '{}') as StoredTokens;
    if (again.access_token && again.access_token !== t.access_token) return again.access_token;
  }
  if (!r.ok) {
    const e = await oauthError(r);
    if (r.status === 400 || r.status === 401) await store.set('oauth_tokens', null); // revoked or 60 days unused
    throw new Error(`${e.message}. Reconnectez-vous avec « Se connecter avec mon compte ».`);
  }
  return (await saveTokens(store, (await r.json()) as Record<string, unknown>, now)).access_token;
}
