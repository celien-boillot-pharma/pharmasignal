import { and, eq, inArray, isNotNull, isNull, like, notInArray } from 'drizzle-orm';
import {
  buildGroupements,
  GROUPEMENT_TABLES,
  readAirtableTable,
  type GroupementRecord,
} from '@pg/connectors';
import { airtableConfigSchema, computeGroupementHealth, type GroupementHealthMetrics } from '@pg/shared';
import type { Db } from './index.js';
import { crosssellAccounts, groupementHealth, organizations } from './schema.js';
import { connectorContext } from './sync-service.js';

/**
 * Groupement health (ADR 0016). Reads the partner groupements, their RFA contracts, our pharmacies and the donations
 * from Airtable (GET only), adds satisfaction and billing already read by the cross-sell sync, scores, and keeps the
 * team's follow-up. Nothing is ever written to Airtable.
 */

export interface GroupementSyncReport {
  groupements: number;
  action: number;
  aSurveiller: number;
  sain: number;
  removed: number;
}

/** Scores and stores already-built groupements (separate from the Airtable read, for tests). */
export async function storeGroupements(
  db: Db,
  records: GroupementRecord[],
  now = new Date(),
  removalScope?: string,
): Promise<GroupementSyncReport> {
  // Satisfaction / overdue invoices per pharmacy, from the cross-sell accounts (same Airtable record ids).
  const ids = [...new Set(records.flatMap((g) => g.pharmacies.map((p) => p.airtableId)))];
  const quality = new Map<string, { unhappy: boolean; overdue: boolean }>();
  for (let i = 0; i < ids.length; i += 2000) {
    for (const r of await db
      .select({ a: crosssellAccounts.airtableRecordId, m: crosssellAccounts.metrics })
      .from(crosssellAccounts)
      .where(inArray(crosssellAccounts.airtableRecordId, ids.slice(i, i + 2000)))) {
      const m = r.m as { satisfaction?: string | null; invoicesOverdue?: number };
      quality.set(r.a, { unhappy: m.satisfaction === 'negative', overdue: (m.invoicesOverdue ?? 0) > 0 });
    }
  }

  // No phone in Airtable: fall back to the pharmacy's public number (FINESS), matched by SIREN.
  const sirens = [...new Set(records.flatMap((g) => g.pharmacies.filter((p) => !p.phone && p.siren).map((p) => p.siren!)))];
  const phoneBySiren = new Map<string, string>();
  for (let i = 0; i < sirens.length; i += 2000) {
    for (const r of await db
      .select({ siren: organizations.siren, phone: organizations.phone })
      .from(organizations)
      .where(and(inArray(organizations.siren, sirens.slice(i, i + 2000)), isNotNull(organizations.phone), isNull(organizations.deletedAt), eq(organizations.isDemo, false))))
      if (r.siren && r.phone && !phoneBySiren.has(r.siren)) phoneBySiren.set(r.siren, r.phone);
  }
  const withPhone = (g: GroupementRecord) =>
    g.pharmacies.map((p) => (p.phone || !p.siren || !phoneBySiren.has(p.siren) ? p : { ...p, phone: phoneBySiren.get(p.siren)!, phoneSource: 'finess' as const }));

  const report: GroupementSyncReport = {
    groupements: records.length,
    action: 0,
    aSurveiller: 0,
    sain: 0,
    removed: 0,
  };
  for (const g of records) {
    const metrics: GroupementHealthMetrics = {
      ...g.metrics,
      negativeSatisfaction: g.pharmacies.filter((p) => quality.get(p.airtableId)?.unhappy).length,
      invoicesOverdue: g.pharmacies.filter((p) => quality.get(p.airtableId)?.overdue).length,
    };
    const r = computeGroupementHealth(metrics, now);
    if (r.tier === 'action') report.action += 1;
    else if (r.tier === 'a_surveiller') report.aSurveiller += 1;
    else if (r.tier === 'sain') report.sain += 1;
    const row = {
      airtableRecordId: g.airtableId,
      name: g.name,
      comment: g.comment,
      metrics,
      pharmacies: withPhone(g),
      score: r.score,
      tier: r.tier,
      alerts: r.alerts,
      explanation: r.contributions,
      action: r.action,
      potential: r.potential,
      syncedAt: now,
      removedAt: null,
    };
    await db
      .insert(groupementHealth)
      .values(row)
      .onConflictDoUpdate({ target: groupementHealth.airtableRecordId, set: { ...row, updatedAt: now } });
  }
  // Groupements no longer in Airtable: kept with their follow-up, hidden.
  const seen = records.map((g) => g.airtableId);
  if (seen.length) {
    const removed = await db
      .update(groupementHealth)
      .set({ removedAt: now })
      .where(
        and(
          isNull(groupementHealth.removedAt),
          notInArray(groupementHealth.airtableRecordId, seen),
          removalScope ? like(groupementHealth.airtableRecordId, `${removalScope}%`) : undefined,
        ),
      )
      .returning({ id: groupementHealth.id });
    report.removed = removed.length;
  }
  return report;
}

/** Full sync: Airtable (GET only) → scores. Uses the Airtable connector access (PAT or OAuth) and its live base. */
export async function syncGroupements(
  db: Db,
  masterKey: string,
  opts: { now?: Date; fetch?: typeof fetch } = {},
): Promise<GroupementSyncReport> {
  const ctx = await connectorContext(db, 'airtable', masterKey);
  if (opts.fetch) ctx.fetch = opts.fetch;
  const cfg = airtableConfigSchema.parse(ctx.config);
  const baseId = cfg.crosssellBaseId ?? cfg.baseId;
  if (!baseId) throw new Error('Base Airtable à renseigner dans Connecteurs → Airtable.');
  const T = GROUPEMENT_TABLES;
  const groupements = await readAirtableTable(ctx, baseId, T.groupements);
  const contracts = await readAirtableTable(ctx, baseId, T.contracts);
  const pharmacies = await readAirtableTable(ctx, baseId, T.pharmacies);
  const dons = await readAirtableTable(ctx, baseId, T.dons);
  const now = opts.now ?? new Date();
  return storeGroupements(db, buildGroupements({ groupements, contracts, pharmacies, dons }, now), now);
}
