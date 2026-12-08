/**
 * HubSpot WRITE client (ADR 0020). Not exported through the connector registry: import '@pg/connectors/hubspot-write'
 * explicitly. It only ADDS activities (tasks, notes); it never updates nor deletes a HubSpot record.
 * Every call re-checks the guard: HUBSPOT_WRITE_DRY_RUN must be explicitly 'false'.
 *
 * Verified on developers.hubspot.com (08/12/2026, docs/SOURCES.md):
 * - POST /crm/v3/objects/tasks/batch/create and /crm/v3/objects/notes/batch/create
 *   body { inputs: [{ properties, associations: [{ to: { id }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId }] }] }] }
 *   → 201 (all created) or 207 (some failed: errors[]), results[].id.
 * - Task: hs_timestamp (due date, ISO or ms, required), hs_task_subject, hs_task_body, hs_task_type (EMAIL | CALL | TODO),
 *   hs_task_priority (LOW | MEDIUM | HIGH), hs_task_status (NOT_STARTED), hubspot_owner_id (owner `id`, not `userId`).
 * - Note: hs_timestamp (required), hs_note_body (≤ 65 536 chars), hubspot_owner_id.
 * - Association type ids: task→contact 204, task→company 192, note→contact 202, note→company 190.
 * - GET /crm/v3/owners?limit=100&after=… → results[] { id, email, firstName, lastName, archived } (scope crm.objects.owners.read).
 * À VÉRIFIER: max inputs per batch call (not documented; we send 100) and the exact write scopes for tasks and notes.
 */

const BASE = 'https://api.hubapi.com';
export const HUBSPOT_BATCH_SIZE = 100;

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

export type WriteResult = { ref: string; ok: true; id: string } | { ref: string; ok: false; error: string };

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

async function post(token: string, path: string, body: unknown, fetchImpl: typeof fetch): Promise<{ status: number; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetchImpl(`${BASE}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Creates the activities in batches of 100, in the order given. HubSpot does not echo our refs, so results are matched
 * by position when the whole batch succeeds (201); on a partial success (207) the unmatched rows are reported as failed
 * with HubSpot's error, so nothing is ever claimed as created without an id.
 */
async function createBatch<T extends ActivityTarget>(
  kind: 'tasks' | 'notes',
  token: string,
  items: T[],
  toPayload: (t: T) => unknown,
  dryRunEnv: string | undefined,
  fetchImpl: typeof fetch,
): Promise<WriteResult[]> {
  assertHubspotWriteAllowed(dryRunEnv);
  const out: WriteResult[] = [];
  for (let i = 0; i < items.length; i += HUBSPOT_BATCH_SIZE) {
    const chunk = items.slice(i, i + HUBSPOT_BATCH_SIZE);
    let r: { status: number; text: string };
    try {
      r = await post(token, `/crm/v3/objects/${kind}/batch/create`, { inputs: chunk.map(toPayload) }, fetchImpl);
    } catch (e) {
      for (const t of chunk) out.push({ ref: t.ref, ok: false, error: `Réseau : ${(e as Error).message}` });
      continue;
    }
    if (r.status === 201 || r.status === 200 || r.status === 207) {
      const j = JSON.parse(r.text) as { results?: Array<{ id: string }>; errors?: Array<{ message?: string }> };
      const results = j.results ?? [];
      if (results.length === chunk.length) {
        chunk.forEach((t, k) => out.push({ ref: t.ref, ok: true, id: String(results[k]!.id) }));
      } else {
        // Partial: HubSpot gives ids without saying which input they belong to. Report the batch honestly.
        const err = j.errors?.map((e) => e.message).filter(Boolean).join(' · ').slice(0, 300) || 'création partielle';
        for (const t of chunk) out.push({ ref: t.ref, ok: false, error: `Lot partiellement créé (${results.length}/${chunk.length}) : ${err}. Vérifiez dans HubSpot avant de relancer.` });
      }
    } else {
      const err = explain(r.status, r.text);
      for (const t of chunk) out.push({ ref: t.ref, ok: false, error: err });
    }
  }
  return out;
}

export const createHubspotTasks = (token: string, tasks: TaskInput[], dryRunEnv: string | undefined, fetchImpl: typeof fetch = fetch) =>
  createBatch('tasks', token, tasks, taskPayload, dryRunEnv, fetchImpl);

export const createHubspotNotes = (token: string, notes: NoteInput[], dryRunEnv: string | undefined, fetchImpl: typeof fetch = fetch) =>
  createBatch('notes', token, notes, notePayload, dryRunEnv, fetchImpl);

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
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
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
