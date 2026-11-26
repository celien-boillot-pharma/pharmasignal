import { and, eq, inArray, isNotNull, isNull, like, sql } from 'drizzle-orm';
import { adapterFor, type ConnectorContext, type SyncOutput } from '@pg/connectors';
import type { Db } from './index.js';
import { decryptSecret } from './crypto.js';
import { activeSuppression } from './dsl-compiler.js';
import { recomputeScores } from './scoring-service.js';
import { refreshList } from './lists-service.js';
import { runEnabledRules } from './rules-service.js';
import { connectors, credentials, fieldProvenance, lists, organizations, signals, suppressionEntries, suppressionLists, syncRuns } from './schema.js';

/**
 * Sync engine: runs a READ-ONLY connector and applies its output to the platform DB.
 * Owned blacklists are re-synchronized per source: facts no longer present are removed (with a reason), never deleted.
 */

const DAY = 86_400_000;
const chunk = <T>(arr: T[], n: number): T[][] => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const normalizeName = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/\b(pharmacie|grande|principale|selarl|selas|snc|sarl|eurl|sas)\b/g, '').replace(/\s+/g, ' ').trim();

export async function connectorContext(db: Db, key: string, masterKey: string): Promise<ConnectorContext & { label: string }> {
  const [row] = await db.select().from(connectors).where(eq(connectors.key, key));
  if (!row) throw new Error(`Connecteur inconnu : ${key}`);
  const creds = await db.select().from(credentials).where(like(credentials.key, `${key}:%`));
  const secrets = Object.fromEntries(creds.map((c) => [c.key.slice(key.length + 1), decryptSecret(c, masterKey)]));
  return { label: row.label, secrets, config: row.config ?? {} };
}

export interface ApplyStats {
  organizationsCreated: number;
  organizationsUpdated: number;
  closed: number;
  linked: number;
  suppressionsAdded: number;
  removed: number;
  unmatched: number;
  unmatchedSample: string[];
}

export async function applySyncOutput(db: Db, source: string, out: SyncOutput, now = new Date()): Promise<ApplyStats> {
  const stats: ApplyStats = { organizationsCreated: 0, organizationsUpdated: 0, closed: 0, linked: 0, suppressionsAdded: 0, removed: 0, unmatched: 0, unmatchedSample: [] };

  // 1. Organizations (referential, e.g. FINESS) — upsert by FINESS ET.
  if (out.organizations.length) {
    const [{ realCount } = { realCount: 0 }] = await db
      .select({ realCount: sql<number>`count(*)::int` })
      .from(organizations)
      .where(and(eq(organizations.isDemo, false), isNotNull(organizations.finessEt)));
    const firstImport = realCount === 0;
    for (const part of chunk(out.organizations, 1000)) {
      const existing = await db
        .select({ id: organizations.id, finessEt: organizations.finessEt, status: organizations.status })
        .from(organizations)
        .where(inArray(organizations.finessEt, part.map((o) => o.finessEt)));
      const byFiness = new Map(existing.map((e) => [e.finessEt, e]));
      const toInsert = part.filter((o) => !byFiness.has(o.finessEt));
      const inserted = toInsert.length
        ? await db
            .insert(organizations)
            .values(
              toInsert.map((o) => ({
                name: o.name,
                legalName: o.legalName,
                normalizedName: normalizeName(o.name),
                finessEt: o.finessEt,
                finessEj: o.finessEj,
                siret: o.siret,
                siren: o.siren,
                nafCode: '47.73Z',
                nafVersion: 'NAF2008',
                addressLine: o.addressLine,
                postalCode: o.postalCode,
                city: o.city,
                inseeCode: o.inseeCode,
                department: o.department,
                lat: o.lat,
                lng: o.lng,
                phone: o.phone,
                status: o.status,
                openedAt: o.openedAt,
                closedAt: o.closedAt,
                isDemo: false,
              })),
            )
            .returning({ id: organizations.id, finessEt: organizations.finessEt })
        : [];
      stats.organizationsCreated += inserted.length;
      if (inserted.length) {
        await db.insert(fieldProvenance).values(
          inserted.flatMap((r) => ['name', 'siret', 'address'].map((field) => ({ entity: 'organization' as const, entityId: r.id, field, value: null, source, fetchedAt: now, confidence: 1 }))),
        );
      }
      // Opening signal: new establishment opened recently (skipped on the very first import).
      if (!firstImport) {
        const openings = inserted
          .map((r) => ({ r, o: toInsert.find((x) => x.finessEt === r.finessEt)! }))
          .filter(({ o }) => o.status === 'active' && o.openedAt && now.getTime() - new Date(o.openedAt).getTime() < 180 * DAY);
        if (openings.length) {
          await db
            .insert(signals)
            .values(openings.map(({ r, o }) => ({ organizationId: r.id, signalTypeKey: 'pharmacy_opening', occurredAt: new Date(o.openedAt as string), source, evidence: { excerpt: `Nouvel établissement FINESS ${o.finessEt} (catégorie 620)` }, dedupKey: `${source}:opening:${o.finessEt}` })))
            .onConflictDoNothing();
        }
      }
      for (const o of part.filter((x) => byFiness.has(x.finessEt))) {
        const e = byFiness.get(o.finessEt)!;
        if (e.status !== 'closed' && o.status === 'closed') stats.closed += 1;
        await db
          .update(organizations)
          .set({
            name: o.name,
            legalName: o.legalName ?? undefined,
            siret: o.siret ?? undefined,
            siren: o.siren ?? undefined,
            finessEj: o.finessEj ?? undefined,
            addressLine: o.addressLine ?? undefined,
            postalCode: o.postalCode ?? undefined,
            city: o.city ?? undefined,
            inseeCode: o.inseeCode ?? undefined,
            department: o.department ?? undefined,
            lat: o.lat ?? undefined,
            lng: o.lng ?? undefined,
            phone: o.phone ?? undefined,
            status: o.status,
            closedAt: o.closedAt ?? undefined,
          })
          .where(eq(organizations.id, e.id));
        stats.organizationsUpdated += 1;
      }
    }
  }

  // 2. Resolve identifiers → organization ids (FINESS → SIRET → SIREN → HubSpot id), ADR 0002 order.
  const finessSet = [...new Set([...out.suppressions, ...out.links].map((f) => f.finess).filter(Boolean) as string[])];
  const siretSet = [...new Set([...out.suppressions, ...out.links].map((f) => f.siret).filter(Boolean) as string[])];
  const hsSet = [...new Set(out.suppressions.map((f) => f.hubspotCompanyId).filter(Boolean) as string[])];
  const byFiness = new Map<string, string>();
  const bySiret = new Map<string, string>();
  const bySiren = new Map<string, string>();
  const byHs = new Map<string, string>();
  for (const part of chunk(finessSet, 2000)) {
    for (const r of await db.select({ id: organizations.id, f: organizations.finessEt }).from(organizations).where(and(inArray(organizations.finessEt, part), isNull(organizations.deletedAt)))) if (r.f) byFiness.set(r.f, r.id);
  }
  const sirets = siretSet.filter((s) => s.length === 14);
  const sirens = siretSet.filter((s) => s.length === 9);
  for (const part of chunk(sirets, 2000)) {
    for (const r of await db.select({ id: organizations.id, s: organizations.siret }).from(organizations).where(and(inArray(organizations.siret, part), isNull(organizations.deletedAt)))) if (r.s) bySiret.set(r.s, r.id);
  }
  for (const part of chunk(sirens, 2000)) {
    for (const r of await db.select({ id: organizations.id, s: organizations.siren }).from(organizations).where(and(inArray(organizations.siren, part), isNull(organizations.deletedAt)))) if (r.s) bySiren.set(r.s, r.id);
  }
  for (const part of chunk(hsSet, 2000)) {
    for (const r of await db.select({ id: organizations.id, h: organizations.hubspotCompanyId }).from(organizations).where(inArray(organizations.hubspotCompanyId, part))) if (r.h) byHs.set(r.h, r.id);
  }
  const resolve = (f: { finess?: string | null; siret?: string | null; hubspotCompanyId?: string | null }): string | null =>
    (f.finess && byFiness.get(f.finess)) ||
    (f.siret && (f.siret.length === 14 ? bySiret.get(f.siret) : bySiren.get(f.siret))) ||
    (f.hubspotCompanyId && byHs.get(f.hubspotCompanyId)) ||
    null;

  // 3. Links (HubSpot company ↔ organization).
  for (const l of out.links) {
    const id = resolve(l);
    if (!id) continue;
    await db.update(organizations).set({ hubspotCompanyId: l.hubspotCompanyId }).where(and(eq(organizations.id, id), sql`${organizations.hubspotCompanyId} is distinct from ${l.hubspotCompanyId}`));
    byHs.set(l.hubspotCompanyId, id);
    stats.linked += 1;
  }

  // 4. Blacklists, re-synchronized per (source, list).
  const listRows = await db.select().from(suppressionLists);
  const listByKey = new Map(listRows.map((l) => [l.key, l]));
  const desired = new Map<string, { orgId: string | null; email: string | null; reason: string; externalRef: string; listKey: string }>();
  for (const f of out.suppressions) {
    if (!listByKey.has(f.listKey)) continue;
    const orgId = resolve(f);
    const email = f.email ?? null;
    if (!orgId && !email) {
      stats.unmatched += 1;
      if (stats.unmatchedSample.length < 10) stats.unmatchedSample.push(f.finess ?? f.siret ?? f.hubspotCompanyId ?? '?');
      continue;
    }
    desired.set(`${f.listKey}|${orgId ?? email}`, { orgId, email, reason: f.reason, externalRef: f.externalRef, listKey: f.listKey });
  }
  for (const listKey of out.ownedLists) {
    const current = await db
      .select({ id: suppressionEntries.id, orgId: suppressionEntries.organizationId, email: suppressionEntries.email })
      .from(suppressionEntries)
      .where(and(eq(suppressionEntries.source, source), eq(suppressionEntries.listKey, listKey), activeSuppression));
    const currentKeys = new Set<string>();
    const toRemove: string[] = [];
    for (const c of current) {
      const k = `${listKey}|${c.orgId ?? c.email}`;
      if (desired.has(k)) currentKeys.add(k);
      else toRemove.push(c.id);
    }
    for (const part of chunk(toRemove, 1000)) {
      await db.update(suppressionEntries).set({ removedAt: now, removedReason: `Plus présent dans la source (${source})` }).where(inArray(suppressionEntries.id, part));
    }
    stats.removed += toRemove.length;
    const toAdd = [...desired.entries()].filter(([k, v]) => v.listKey === listKey && !currentKeys.has(k)).map(([, v]) => v);
    for (const part of chunk(toAdd, 1000)) {
      await db.insert(suppressionEntries).values(
        part.map((v) => ({
          listKey,
          organizationId: v.orgId,
          email: v.email,
          reason: v.reason,
          source,
          externalRef: v.externalRef,
          // Re-synchronized lists are state-based: no expiry while the source says so.
          expiresAt: null,
        })),
      );
    }
    stats.suppressionsAdded += toAdd.length;
  }
  return stats;
}

export async function runConnectorSync(db: Db, key: string, opts: { masterKey: string; trigger: 'schedule' | 'manual'; log?: (m: string) => void }) {
  const [run] = await db.insert(syncRuns).values({ connectorKey: key, job: 'sync', trigger: opts.trigger }).returning();
  try {
    const adapter = adapterFor(key);
    if (!adapter) throw new Error(`Aucun adaptateur pour ${key}`);
    const ctx = await connectorContext(db, key, opts.masterKey);
    const out = await adapter.run({ ...ctx, log: opts.log });
    const stats = await applySyncOutput(db, key, out);
    // Downstream: internal rules, scores, every-run lists.
    await runEnabledRules(db);
    await recomputeScores(db);
    for (const l of await db.select({ id: lists.id }).from(lists).where(and(isNull(lists.deletedAt), eq(lists.refresh, 'every_run')))) await refreshList(db, l.id);
    await db
      .update(syncRuns)
      .set({
        finishedAt: new Date(),
        status: 'success',
        readCount: out.read,
        createdCount: stats.organizationsCreated + stats.suppressionsAdded,
        updatedCount: stats.organizationsUpdated + stats.linked,
        errorCount: stats.unmatched,
        details: { notes: out.notes, removed: stats.removed, unmatched: stats.unmatched, unmatchedSample: stats.unmatchedSample, organizationsCreated: stats.organizationsCreated, organizationsUpdated: stats.organizationsUpdated, closed: stats.closed },
      })
      .where(eq(syncRuns.id, run!.id));
    await db.update(connectors).set({ lastSuccessAt: new Date(), lastError: null }).where(eq(connectors.key, key));
    return { runId: run!.id, ok: true as const, stats, read: out.read };
  } catch (e) {
    const message = (e as Error).message.slice(0, 1000);
    await db.update(syncRuns).set({ finishedAt: new Date(), status: 'failed', error: message }).where(eq(syncRuns.id, run!.id));
    await db.update(connectors).set({ lastError: message }).where(eq(connectors.key, key));
    return { runId: run!.id, ok: false as const, error: message };
  }
}
