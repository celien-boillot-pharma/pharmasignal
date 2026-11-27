import { LEMLIST_BASE, lemlistAuth } from './lemlist.js';

/**
 * THE ONLY WRITE PATH TO AN EXTERNAL TOOL IN THE WHOLE CODEBASE (CLAUDE.md §0.5, §9.3).
 * Not exported through the connector registry: only the push worker of an APPROVED batch may call it,
 * and only when LEMLIST_DRY_RUN is explicitly 'false'. Both guards are re-checked here.
 *
 * POST /api/campaigns/{campaignId}/leads/?deduplicate=true — body: email + lemlist variables.
 * 409 = lead already in this campaign (or in another one with deduplicate=true) → treated as « déjà présent ».
 */

export interface PushGuard {
  batchStatus: string;
  dryRunEnv: string | undefined;
}

export class PushRefused extends Error {}

export function assertPushAllowed(g: PushGuard): void {
  if (g.batchStatus !== 'approved' && g.batchStatus !== 'pushing') throw new PushRefused('Refusé : le lot n’a pas été validé par un humain.');
  if (g.dryRunEnv !== 'false') throw new PushRefused('Refusé : LEMLIST_DRY_RUN n’est pas désactivé explicitement.');
}

export type PushResult = { status: 'pushed'; leadId: string | null } | { status: 'duplicate'; message: string } | { status: 'failed'; message: string; retryable: boolean };

export async function pushLeadToLemlist(
  apiKey: string,
  campaignId: string,
  variables: Record<string, string>,
  guard: PushGuard,
  fetchImpl: typeof fetch = fetch,
): Promise<PushResult> {
  assertPushAllowed(guard);
  const email = variables.email;
  if (!email) return { status: 'failed', message: 'Email manquant', retryable: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetchImpl(`${LEMLIST_BASE}/campaigns/${encodeURIComponent(campaignId)}/leads/?deduplicate=true`, {
      method: 'POST',
      headers: { ...lemlistAuth(apiKey), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(variables),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (res.ok) {
      let id: string | null = null;
      try {
        const j = JSON.parse(text) as { _id?: string; id?: string };
        id = j._id ?? j.id ?? null;
      } catch {
        /* non-JSON success body */
      }
      return { status: 'pushed', leadId: id };
    }
    // Until 2026-12-01 lemlist answers 400 for "already in campaign", 409 afterwards (docs/SOURCES.md).
    if (res.status === 409 || (res.status === 400 && /already/i.test(text))) return { status: 'duplicate', message: text.slice(0, 200) || 'Déjà dans une campagne' };
    return { status: 'failed', message: `HTTP ${res.status} ${text.slice(0, 200)}`, retryable: res.status === 429 || res.status >= 500 };
  } catch (e) {
    return { status: 'failed', message: (e as Error).message, retryable: true };
  } finally {
    clearTimeout(timer);
  }
}
