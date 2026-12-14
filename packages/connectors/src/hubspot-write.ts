/**
 * HubSpot WRITE client (ADR 0020). Not exported through the connector registry: import '@pg/connectors/hubspot-write'
 * explicitly. It only ADDS activities (tasks, notes); it never updates nor deletes a HubSpot record.
 * Every call re-checks the guard: HUBSPOT_WRITE_DRY_RUN must be explicitly 'false'.
 *
 * Verified on developers.hubspot.com (08/12/2026, docs/SOURCES.md):
 * - POST /crm/v3/objects/tasks and /crm/v3/objects/notes, body { properties, associations: [{ to: { id }, types: [{ associationCategory:
 *   'HUBSPOT_DEFINED', associationTypeId }] }] } → 201 with the object `id`. We do NOT use batch/create: its docs guarantee neither
 *   the order of results nor which input a 207 error belongs to.
 * - Rate limit: 100 requests / 10 s per private app on the smallest plans; 429 = not processed (retried with backoff + jitter).
 * - Task: hs_timestamp (due date, ISO or ms, required), hs_task_subject, hs_task_body, hs_task_type (EMAIL | CALL | TODO),
 *   hs_task_priority (LOW | MEDIUM | HIGH), hs_task_status (NOT_STARTED), hubspot_owner_id (owner `id`, not `userId`).
 * - Note: hs_timestamp (required), hs_note_body (≤ 65 536 chars), hubspot_owner_id.
 * - Association type ids: task→contact 204, task→company 192, note→contact 202, note→company 190.
 * - GET /crm/v3/owners?limit=100&after=… → results[] { id, email, firstName, lastName, archived } (scope crm.objects.owners.read).
 * Scopes (tasks and notes guides, 14/12/2026): crm.objects.contacts.write creates tasks and notes; owners need crm.objects.owners.read.
 */

const BASE = 'https://api.hubapi.com';

export const ASSOC = {
  task: { contact: 204, company: 192 },
  note: { contact: 202, company: 190 },
} as const;

export class HubspotWriteRefused extends Error {}

export function assertHubspotWriteAllowed(dryRunEnv: string | undefined): void {
  if (dryRunEnv !== 'false') throw new HubspotWriteRefused('Refusé : HUBSPOT_WRITE_DRY_RUN n’est pas désactivé explicitement.');
}

export interface ActivityTarget {
  /** Caller's own key, echoed back in the results. */
  ref: string;
  contactId: string | null;
  companyId: string | null;
}

export interface TaskInput extends ActivityTarget {
  subject: string;
  body: string;
  type: 'CALL' | 'EMAIL' | 'TODO';
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  dueAt: Date;
  ownerId: string | null;
}

export interface NoteInput extends ActivityTarget {
  body: string;
  at: Date;
  ownerId: string | null;
}

const assoc = (kind: 'task' | 'note', t: ActivityTarget) =>
  [
    t.contactId ? { to: { id: t.contactId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: ASSOC[kind].contact }] } : null,
    t.companyId ? { to: { id: t.companyId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: ASSOC[kind].company }] } : null,
  ].filter(Boolean);

export const taskPayload = (t: TaskInput) => ({
  properties: {
    hs_timestamp: t.dueAt.toISOString(),
    hs_task_subject: t.subject.slice(0, 250),
    hs_task_body: t.body.slice(0, 60_000),
    hs_task_type: t.type,
    hs_task_priority: t.priority,
    hs_task_status: 'NOT_STARTED',
    ...(t.ownerId ? { hubspot_owner_id: t.ownerId } : {}),
  },
  associations: assoc('task', t),
});

export const notePayload = (n: NoteInput) => ({
  properties: { hs_timestamp: n.at.toISOString(), hs_note_body: n.body.slice(0, 60_000), ...(n.ownerId ? { hubspot_owner_id: n.ownerId } : {}) },
  associations: assoc('note', n),
});

/** A readable reason for a refused call (403 names the missing scope in HubSpot's message). */
function explain(status: number, text: string): string {
  let msg = text.slice(0, 300);
  try {
    const j = JSON.parse(text) as { message?: string };
    if (j.message) msg = j.message;
  } catch {
    /* not JSON */
  }
  if (status === 401) return 'Jeton HubSpot refusé (401).';
  if (status === 403) return `Droit manquant sur la clé HubSpot (403) : ${msg}`;
  if (status === 429) return 'Limite de débit HubSpot atteinte (429) : réessayez dans une minute.';
  return `HubSpot ${status} : ${msg}`;
}

export const REQUEST_TIMEOUT_MS = 20_000;
/** Pause between two creations: ~8/s, under the 100 requests / 10 s of the smallest private-app plan. */
export const MIN_SPACING_MS = 125;
export const MAX_RETRIES_429 = 3;

/**
 * Outcome of one creation:
 * - ok: created, with its HubSpot id;
 * - failed: HubSpot refused it (4xx): nothing was created, the row can be sent again;
 * - unknown: no clear answer (timeout, network, 5xx): it MAY exist in HubSpot, so it must be checked before any new try.
 */
export type WriteResult =
  | { ref: string; ok: true; id: string | null }
  | { ref: string; ok: false; unknown: boolean; error: string };

export interface WriteOptions {
  fetchImpl?: typeof fetch;
  /** Called after each row, so the caller can save progress as it goes. */
  onResult?: (r: WriteResult) => Promise<void> | void;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function postOnce(token: string, path: string, body: unknown, fetchImpl: typeof fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${BASE}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text(), interval: Number(res.headers?.get?.('x-hubspot-ratelimit-interval-milliseconds')) || 0 };
  } finally {
    clearTimeout(timer);
  }
}

/** One creation, retried only when HubSpot says « too many requests » (429: the request was not processed). */
async function createOne(kind: 'tasks' | 'notes', token: string, ref: string, payload: unknown, fetchImpl: typeof fetch, sleep: (ms: number) => Promise<void>): Promise<WriteResult> {
  for (let attempt = 0; ; attempt++) {
    let r: { status: number; text: string; interval: number };
    try {
      r = await postOnce(token, `/crm/v3/objects/${kind}`, payload, fetchImpl);
    } catch (e) {
      const timeout = (e as Error).name === 'AbortError';
      return { ref, ok: false, unknown: true, error: `${timeout ? 'HubSpot n’a pas répondu à temps' : `Réseau : ${(e as Error).message}`}. Vérifiez dans HubSpot avant de relancer.` };
    }
    if (r.status >= 200 && r.status < 300) {
      try {
        const id = (JSON.parse(r.text) as { id?: string | number }).id;
        return { ref, ok: true, id: id == null ? null : String(id) };
      } catch {
        return { ref, ok: true, id: null };
      }
    }
    if (r.status === 429 && attempt < MAX_RETRIES_429) {
      const base = Math.max(r.interval || 0, 1000 * 2 ** attempt);
      await sleep(base + Math.floor(Math.random() * 400));
      continue;
    }
    if (r.status >= 500) return { ref, ok: false, unknown: true, error: `${explain(r.status, r.text)}. Vérifiez dans HubSpot avant de relancer.` };
    return { ref, ok: false, unknown: false, error: explain(r.status, r.text) };
  }
}

/**
 * Creates the activities ONE BY ONE (HubSpot does not document the order of batch results nor which input a batch error
 * belongs to, so a batch could attach an id to the wrong pharmacy or hide a partial creation). Max 200 rows per send,
 * paced under the rate limit; each row gets its own exact outcome.
 */
async function createAll<T extends ActivityTarget>(
  kind: 'tasks' | 'notes',
  token: string,
  items: T[],
  toPayload: (t: T) => unknown,
  dryRunEnv: string | undefined,
  opts: WriteOptions,
): Promise<WriteResult[]> {
  assertHubspotWriteAllowed(dryRunEnv);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? realSleep;
  const out: WriteResult[] = [];
  for (let i = 0; i < items.length; i++) {
    if (i > 0) await sleep(MIN_SPACING_MS);
    const t = items[i]!;
    const r = await createOne(kind, token, t.ref, toPayload(t), fetchImpl, sleep);
    out.push(r);
    await opts.onResult?.(r);
  }
  return out;
}

export const createHubspotTasks = (token: string, tasks: TaskInput[], dryRunEnv: string | undefined, opts: WriteOptions = {}) =>
  createAll('tasks', token, tasks, taskPayload, dryRunEnv, opts);

export const createHubspotNotes = (token: string, notes: NoteInput[], dryRunEnv: string | undefined, opts: WriteOptions = {}) =>
  createAll('notes', token, notes, notePayload, dryRunEnv, opts);

export interface HubspotOwner {
  id: string;
  email: string | null;
  name: string;
}

/** Read-only: active owners, to assign tasks. */
export async function listHubspotOwners(token: string, fetchImpl: typeof fetch = fetch): Promise<HubspotOwner[]> {
  const owners: HubspotOwner[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const url = `${BASE}/crm/v3/owners?limit=100&archived=false${after ? `&after=${encodeURIComponent(after)}` : ''}`;
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) throw new Error(explain(res.status, text));
    const j = JSON.parse(text) as { results?: Array<{ id: string; email?: string; firstName?: string; lastName?: string; archived?: boolean }>; paging?: { next?: { after?: string } } };
    for (const o of j.results ?? []) {
      if (o.archived) continue;
      owners.push({ id: String(o.id), email: o.email ?? null, name: [o.firstName, o.lastName].filter(Boolean).join(' ') || o.email || o.id });
    }
    after = j.paging?.next?.after;
    if (!after) break;
  }
  return owners.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}
