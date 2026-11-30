import { and, eq, inArray, isNull, like, notInArray, sql } from 'drizzle-orm';
import { buildCrossSellClients, CROSSSELL_TABLES, readAirtableTable, type CrossSellClient } from '@pg/connectors';
import { airtableConfigSchema, computeCrossSell, type CrossSellMetrics } from '@pg/shared';
import type { Db } from './index.js';
import { crosssellAccounts, organizations } from './schema.js';
import { connectorContext } from './sync-service.js';

/**
 * Cross-sell Exp-Easy (ADR 0015). Reads OUR CLIENTS from Airtable (read only), enriches them with what the platform
 * knows (pharmacist count from RPPS, latest ownership change), scores them, and keeps the team's follow-up.
 * Nothing is ever written to Airtable.
 */

const OWNERSHIP_SIGNALS = ['ownership_change_bodacc', 'ownership_change_rpps', 'new_manager_registry', 'linkedin_new_owner'];

export interface CrossSellSyncReport {
  clients: number;
  matched: number;
  prioritaires: number;
  removed: number;
}

/** Scores and stores already-built clients (separate from the Airtable read, for tests). */
/** `removalScope` (tests): only accounts whose Airtable id starts with it can be marked removed. */
export async function storeCrossSellClients(db: Db, clients: CrossSellClient[], now = new Date(), removalScope?: string): Promise<CrossSellSyncReport> {
  const sirens = [...new Set(clients.map((c) => c.siren).filter(Boolean) as string[])];
  const orgBySiren = new Map<string, { id: string; pharmacists: number | null; revenue: number | null }>();
  for (let i = 0; i < sirens.length; i += 2000) {
    for (const r of await db
      .select({ id: organizations.id, siren: organizations.siren, pc: organizations.pharmacistCount, rev: organizations.lastRevenue })
      .from(organizations)
      .where(and(inArray(organizations.siren, sirens.slice(i, i + 2000)), isNull(organizations.deletedAt), eq(organizations.isDemo, false))))
      if (r.siren && !orgBySiren.has(r.siren)) orgBySiren.set(r.siren, { id: r.id, pharmacists: r.pc, revenue: r.rev });
  }
  const orgIds = [...orgBySiren.values()].map((o) => o.id);
  const newOwner = new Map<string, string>();
  for (let i = 0; i < orgIds.length; i += 2000) {
    const rows = (
      await db.execute<{ org: string; at: string }>(sql`select organization_id as org, max(occurred_at)::text as at from signals
        where organization_id in ${orgIds.slice(i, i + 2000)} and signal_type_key in ${OWNERSHIP_SIGNALS} group by organization_id`)
    ).rows;
    for (const r of rows) newOwner.set(r.org, r.at);
  }
  const existing = new Map(
    (await db.select({ a: crosssellAccounts.airtableRecordId, f: crosssellAccounts.followUp }).from(crosssellAccounts)).map((r) => [r.a, r.f]),
  );

  let prioritaires = 0;
  for (const c of clients) {
    const org = c.siren ? orgBySiren.get(c.siren) : undefined;
    const follow = existing.get(c.airtableId) ?? null;
    const metrics: CrossSellMetrics = {
      ...c.metrics,
      // Published revenue from the company registry first (reliable), else the normalized Airtable value.
      revenue: org?.revenue ?? c.metrics.revenue,
      pharmacists: org?.pharmacists ?? null,
      newOwnerAt: org ? (newOwner.get(org.id)?.slice(0, 10) ?? null) : null,
      followUp: follow === 'client' || follow === 'pas_interesse' ? follow : null,
    };
    const r = computeCrossSell(metrics, now);
    if (r.tier === 'prioritaire') prioritaires += 1;
    const row = {
      airtableRecordId: c.airtableId,
      organizationId: org?.id ?? null,
      name: c.name,
      city: c.city,
      department: c.department,
      groupement: c.groupement,
      siren: c.siren,
      contactName: c.contactName,
      email: c.email,
      phone: c.phone,
      metrics,
      score: r.score,
      tier: r.tier,
      explanation: r.contributions,
      angle: r.excluded ? r.excludedReason : r.angle,
      syncedAt: now,
      removedAt: null,
    };
    await db
      .insert(crosssellAccounts)
      .values(row)
      .onConflictDoUpdate({ target: crosssellAccounts.airtableRecordId, set: { ...row, updatedAt: now } });
  }
  // Clients no longer in Airtable: kept (with their follow-up) but marked removed and hidden from the list.
  const ids = clients.map((c) => c.airtableId);
  const removed = ids.length
    ? await db
        .update(crosssellAccounts)
        .set({ removedAt: now })
        .where(and(isNull(crosssellAccounts.removedAt), notInArray(crosssellAccounts.airtableRecordId, ids), removalScope ? like(crosssellAccounts.airtableRecordId, `${removalScope}%`) : undefined))
        .returning({ id: crosssellAccounts.id })
    : [];
  return { clients: clients.length, matched: [...clients].filter((c) => c.siren && orgBySiren.has(c.siren)).length, prioritaires, removed: removed.length };
}

/** Full sync: Airtable (GET only) → scores. Uses the Airtable connector access (PAT or OAuth) and its base. */
export async function syncCrossSell(db: Db, masterKey: string, opts: { now?: Date; fetch?: typeof fetch } = {}): Promise<CrossSellSyncReport> {
  const ctx = await connectorContext(db, 'airtable', masterKey);
  if (opts.fetch) ctx.fetch = opts.fetch;
  const cfg = airtableConfigSchema.parse(ctx.config);
  const baseId = cfg.crosssellBaseId ?? cfg.baseId;
  if (!baseId) throw new Error('Base Airtable à renseigner dans Connecteurs → Airtable.');
  const T = CROSSSELL_TABLES;
  const [clients, dons, satisfaction, billing, fiscal] = [
    await readAirtableTable(ctx, baseId, T.clients),
    await readAirtableTable(ctx, baseId, T.dons),
    await readAirtableTable(ctx, baseId, T.satisfaction),
    await readAirtableTable(ctx, baseId, T.billing),
    await readAirtableTable(ctx, baseId, T.fiscal),
  ];
  const now = opts.now ?? new Date();
  return storeCrossSellClients(db, buildCrossSellClients({ clients, dons, satisfaction, billing, fiscal }, now), now);
}

/** Rescore from stored metrics (after a follow-up change or a new day), without calling Airtable. */
export async function rescoreCrossSell(db: Db, id: string, now = new Date()): Promise<void> {
  const [a] = await db.select().from(crosssellAccounts).where(eq(crosssellAccounts.id, id));
  if (!a) return;
  const f = a.followUp === 'client' || a.followUp === 'pas_interesse' ? a.followUp : null;
  const r = computeCrossSell({ ...(a.metrics as CrossSellMetrics), followUp: f }, now);
  await db.update(crosssellAccounts).set({ score: r.score, tier: r.tier, explanation: r.contributions, angle: r.excluded ? r.excludedReason : r.angle, metrics: { ...(a.metrics as object), followUp: f } }).where(eq(crosssellAccounts.id, id));
}
