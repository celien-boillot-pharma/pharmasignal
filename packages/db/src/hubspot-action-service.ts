import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { createHubspotNotes, createHubspotTasks, type WriteResult } from '@pg/connectors/hubspot-write';
import type { Db } from './index.js';
import { crosssellAccounts, hubspotActionBatches, hubspotActionItems, organizations } from './schema.js';

/**
 * « Envoyer vers HubSpot » (ADR 0020): turns a selection of rows into HubSpot tasks or notes.
 * Preview first (who is found in HubSpot, who is blocked, who already got the same action), then send.
 * Nothing is written while HUBSPOT_WRITE_DRY_RUN is not 'false': rows are recorded as « simulated ».
 */

export const HUBSPOT_ACTION_MAX = 200;
/** The same action (same kind + task type) on the same HubSpot record is not sent twice within this window. */
export const DEDUP_DAYS = 14;
/** Blacklists that block an action towards a client (prospection lists like en_sequence do not apply to clients). */
const BLOCKING_LISTS = ['procedure_collective', 'manuel'];

export interface HubspotActionParams {
  kind: 'task' | 'note';
  taskType?: 'CALL' | 'EMAIL' | 'TODO';
  priority?: 'LOW' | 'MEDIUM' | 'HIGH';
  /** yyyy-mm-dd, due date of the task (09:00 Paris). */
  dueDate?: string;
  ownerId?: string | null;
  subject?: string;
  body: string;
}

export type TargetStatus = 'ready' | 'no_hubspot' | 'blocked' | 'duplicate';

export interface ActionTarget {
  sourceId: string;
  name: string;
  city: string | null;
  contactName: string | null;
  organizationId: string | null;
  hubspotCompanyId: string | null;
  hubspotContactId: string | null;
  status: TargetStatus;
  reason: string | null;
  vars: Record<string, string>;
}

const dedupKey = (p: HubspotActionParams, companyId: string | null, contactId: string | null) =>
  `${p.kind}:${p.kind === 'task' ? (p.taskType ?? 'CALL') : 'note'}:${companyId ?? '-'}:${contactId ?? '-'}`;

/** {{nom}}, {{ville}}, {{contact}}, {{angle}}, {{score}}, {{palier}}, {{pourquoi}} — unknown variables are left empty. */
export function renderTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{\s*([a-zA-Zé_]+)\s*\}\}/g, (_, k: string) => vars[k] ?? '').replace(/[ \t]+\n/g, '\n').trim();
}

const TIERS: Record<string, string> = { prioritaire: 'Prioritaire', a_travailler: 'À travailler', plus_tard: 'Plus tard', exclu: 'Exclu' };

/** Cross-sell rows → HubSpot company (via the matched pharmacy) and contact (via the email), plus blocks and duplicates. */
export async function resolveCrossSellTargets(db: Db, ids: string[], params: HubspotActionParams, now = new Date()): Promise<ActionTarget[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ a: crosssellAccounts, companyId: organizations.hubspotCompanyId })
    .from(crosssellAccounts)
    .leftJoin(organizations, eq(organizations.id, crosssellAccounts.organizationId))
    .where(inArray(crosssellAccounts.id, ids));
  const emails = [...new Set(rows.map((r) => r.a.email?.toLowerCase()).filter((e): e is string => !!e))];
  const contacts = emails.length
    ? (
        await db.execute<{ email: string; hs: string }>(
          sql`select distinct on (lower(email)) lower(email) as email, hubspot_contact_id as hs from contacts
              where lower(email) in (${sql.join(emails.map((e) => sql`${e}`), sql`, `)}) and hubspot_contact_id is not null and deleted_at is null
              order by lower(email), updated_at desc`,
        )
      ).rows
    : [];
  const contactByEmail = new Map(contacts.map((c) => [c.email, c.hs]));
  const orgIds = rows.map((r) => r.a.organizationId).filter((x): x is string => !!x);
  const blocks = orgIds.length
    ? (
        await db.execute<{ org: string; label: string }>(
          sql`select e.organization_id as org, l.label from suppression_entries e join suppression_lists l on l.key = e.list_key
              where e.organization_id in (${sql.join(orgIds.map((o) => sql`${o}`), sql`, `)}) and e.list_key in (${sql.join(BLOCKING_LISTS.map((k) => sql`${k}`), sql`, `)})
                and e.removed_at is null and (e.expires_at is null or e.expires_at > now())`,
        )
      ).rows
    : [];
  const blockByOrg = new Map(blocks.map((b) => [b.org, b.label]));

  const targets = rows.map((r): ActionTarget => {
    const a = r.a;
    const companyId = r.companyId ?? null;
    const contactId = (a.email && contactByEmail.get(a.email.toLowerCase())) ?? null;
    const why = ((a.explanation as Array<{ label?: string; points?: number }>) ?? [])
      .filter((c) => (c.points ?? 0) > 0)
      .slice(0, 4)
      .map((c) => `• ${c.label}`)
      .join('\n');
    const vars = {
      nom: a.name,
      ville: a.city ?? '',
      contact: a.contactName ?? '',
      angle: a.angle ?? '',
      score: String(a.score),
      palier: TIERS[a.tier] ?? a.tier,
      pourquoi: why,
    };
    const base = { sourceId: a.id, name: a.name, city: a.city, contactName: a.contactName, organizationId: a.organizationId, hubspotCompanyId: companyId, hubspotContactId: contactId, vars };
    if (a.removedAt) return { ...base, status: 'blocked', reason: 'Client retiré d’Airtable' };
    if (a.tier === 'exclu') return { ...base, status: 'blocked', reason: 'Exclu du cross-sell (vendu, déjà client ou pas intéressé)' };
    const blocked = a.organizationId ? blockByOrg.get(a.organizationId) : undefined;
    if (blocked) return { ...base, status: 'blocked', reason: `Blacklist : ${blocked}` };
    if (!companyId && !contactId) return { ...base, status: 'no_hubspot', reason: 'Introuvable dans HubSpot (ni entreprise ni contact)' };
    return { ...base, status: 'ready', reason: null };
  });

  await markDuplicates(db, targets, params, now);
  const order = new Map(ids.map((id, i) => [id, i]));
  return targets.sort((x, y) => (order.get(x.sourceId) ?? 0) - (order.get(y.sourceId) ?? 0));
}

/** Statuses that block the same action again: created, being created, or maybe created (to check in HubSpot). */
const BLOCKING_STATUSES = ['sent', 'pending', 'unknown'] as const;
type Q = Pick<Db, 'select'>;

/** Same action already sent, in progress or uncertain on the same HubSpot record within DEDUP_DAYS → duplicate. */
async function markDuplicates(q: Q, targets: ActionTarget[], params: HubspotActionParams, now: Date): Promise<void> {
  const keys = targets.filter((t) => t.status === 'ready').map((t) => dedupKey(params, t.hubspotCompanyId, t.hubspotContactId));
  if (!keys.length) return;
  const since = new Date(now.getTime() - DEDUP_DAYS * 86_400_000);
  const done = await q
    .select({ k: hubspotActionItems.dedupKey, at: hubspotActionItems.createdAt, status: hubspotActionItems.status })
    .from(hubspotActionItems)
    .where(and(inArray(hubspotActionItems.dedupKey, keys), inArray(hubspotActionItems.status, [...BLOCKING_STATUSES]), gt(hubspotActionItems.createdAt, since)));
  const doneKeys = new Map(done.map((d) => [d.k, d]));
  for (const t of targets) {
    const d = t.status === 'ready' ? doneKeys.get(dedupKey(params, t.hubspotCompanyId, t.hubspotContactId)) : undefined;
    if (!d) continue;
    const day = d.at.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
    const reason =
      d.status === 'sent' ? `Déjà envoyé le ${day}` : d.status === 'pending' ? `Envoi en cours ou interrompu (${day}) : vérifiez dans HubSpot` : `Résultat incertain le ${day} : vérifiez dans HubSpot`;
    Object.assign(t, { status: 'duplicate', reason });
  }
}

/** 09:00 Paris on the given day (both winter and summer time). */
export function parisNineAm(day: string): Date {
  const guess = new Date(`${day}T09:00:00Z`);
  const parisHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false }).format(guess));
  return new Date(guess.getTime() - (parisHour - 9) * 3_600_000);
}

export class HubspotActionError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

type ItemStatus = 'sent' | 'simulated' | 'skipped' | 'failed' | 'unknown' | 'pending';

/**
 * Safe against double clicks, crashes and HubSpot hiccups:
 * 1. under a Postgres lock, re-check duplicates and record every row as « pending » BEFORE writing to HubSpot
 *    (a second send started meanwhile sees them and skips them);
 * 2. create the rows one by one and save each outcome as it comes (sent / failed / unknown);
 * 3. a row left « pending » (crash, timeout) or « unknown » keeps blocking the same action: check HubSpot before resending.
 */
export async function executeHubspotAction(
  db: Db,
  opts: {
    source: 'crosssell';
    ids: string[];
    params: HubspotActionParams;
    userId: string;
    dryRunEnv: string | undefined;
    /** Only read when the run is real. */
    token: () => Promise<string | null>;
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    now?: Date;
  },
) {
  const now = opts.now ?? new Date();
  if (opts.ids.length > HUBSPOT_ACTION_MAX) throw new HubspotActionError('too_many', `${HUBSPOT_ACTION_MAX} lignes maximum par envoi.`);
  const dryRun = opts.dryRunEnv !== 'false';
  const token = dryRun ? null : await opts.token();
  if (!dryRun && !token) throw new HubspotActionError('not_connected', 'Mode réel actif mais HubSpot n’est pas connecté (jeton + test réussi requis).');
  const p = opts.params;

  const targets = await resolveCrossSellTargets(db, opts.ids, p, now);
  const { batchId, rows } = await db.transaction(async (tx) => {
    // One send at a time: a concurrent send waits here, then sees this one's « pending » rows as duplicates.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hubspot_action_send'))`);
    await markDuplicates(tx, targets, p, now);
    const items = targets.map((t) => ({
      sourceId: t.sourceId,
      organizationId: t.organizationId,
      hubspotCompanyId: t.hubspotCompanyId,
      hubspotContactId: t.hubspotContactId,
      dedupKey: dedupKey(p, t.hubspotCompanyId, t.hubspotContactId),
      status: (t.status !== 'ready' ? 'skipped' : dryRun ? 'simulated' : 'pending') as ItemStatus,
      reason: t.status !== 'ready' ? t.reason : dryRun ? 'Simulation : rien n’a été écrit dans HubSpot' : 'Envoi en cours',
    }));
    const [b] = await tx
      .insert(hubspotActionBatches)
      .values({ source: opts.source, kind: p.kind, params: p, dryRun, createdBy: opts.userId, counts: countOf(items) })
      .returning({ id: hubspotActionBatches.id });
    const ins = items.length ? await tx.insert(hubspotActionItems).values(items.map((it) => ({ ...it, batchId: b!.id }))).returning({ id: hubspotActionItems.id }) : [];
    return { batchId: b!.id, rows: items.map((it, i) => ({ ...it, id: ins[i]!.id, hubspotObjectId: null as string | null })) };
  });

  const pending = rows.map((r, i) => ({ r, t: targets[i]! })).filter((x) => x.r.status === 'pending');
  if (pending.length) {
    const byRef = new Map(pending.map((x) => [x.r.id, x.r]));
    const onResult = async (res: WriteResult) => {
      const row = byRef.get(res.ref)!;
      row.status = res.ok ? 'sent' : res.unknown ? 'unknown' : 'failed';
      row.reason = res.ok ? null : res.error;
      row.hubspotObjectId = res.ok ? res.id : null;
      try {
        await db.update(hubspotActionItems).set({ status: row.status, reason: row.reason, hubspotObjectId: row.hubspotObjectId, updatedAt: new Date() }).where(eq(hubspotActionItems.id, row.id));
      } catch {
        // The row stays « pending » in the database, which keeps blocking a resend: safe. The answer below is still exact.
      }
    };
    const wopts = { fetchImpl: opts.fetchImpl, sleep: opts.sleep, onResult };
    try {
      if (p.kind === 'task') {
        await createHubspotTasks(
          token!,
          pending.map(({ r, t }) => ({
            ref: r.id,
            contactId: t.hubspotContactId,
            companyId: t.hubspotCompanyId,
            subject: renderTemplate(p.subject ?? 'Appeler {{nom}}', t.vars),
            body: renderTemplate(p.body, t.vars),
            type: p.taskType ?? 'CALL',
            priority: p.priority ?? 'MEDIUM',
            dueAt: parisNineAm(p.dueDate ?? now.toISOString().slice(0, 10)),
            ownerId: p.ownerId ?? null,
          })),
          opts.dryRunEnv,
          wopts,
        );
      } else {
        await createHubspotNotes(
          token!,
          pending.map(({ r, t }) => ({ ref: r.id, contactId: t.hubspotContactId, companyId: t.hubspotCompanyId, body: renderTemplate(p.body, t.vars), at: now, ownerId: p.ownerId ?? null })),
          opts.dryRunEnv,
          wopts,
        );
      }
    } finally {
      await db.update(hubspotActionBatches).set({ counts: countOf(rows), updatedAt: new Date() }).where(eq(hubspotActionBatches.id, batchId)).catch(() => undefined);
    }
  }

  return {
    batchId,
    dryRun,
    counts: countOf(rows),
    items: rows.map((r, i) => ({
      sourceId: r.sourceId,
      organizationId: r.organizationId,
      hubspotCompanyId: r.hubspotCompanyId,
      hubspotContactId: r.hubspotContactId,
      status: r.status,
      reason: r.reason,
      hubspotObjectId: r.hubspotObjectId,
      name: targets[i]!.name,
      city: targets[i]!.city,
    })),
  };
}

function countOf(items: Array<{ status: ItemStatus }>) {
  const c = { selected: items.length, sent: 0, simulated: 0, skipped: 0, failed: 0, unknown: 0, pending: 0 };
  for (const it of items) c[it.status]++;
  return c;
}
