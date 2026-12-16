import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, createDb, ensureReferenceData, fieldProvenance, organizations, signals, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_facts_${STAMP}`;
const FINESS = `F${STAMP}01`;
const SIREN = `9${STAMP}01`.slice(0, 9).padEnd(9, '0');
const org: OrgUpsert = {
  finessEt: FINESS, finessEj: null, siret: `${SIREN}00011`, siren: SIREN, name: 'PHARMACIE FACTS', legalName: null, addressLine: null,
  postalCode: '99999', city: 'TEST', inseeCode: null, department: '99', lat: null, lng: null, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620',
};
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

describe.skipIf(!hasDb)('reference facts on organizations (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  let id = '';
  const row = async () => (await db.select().from(organizations).where(eq(organizations.id, id)))[0]!;
  const sigs = async (k: string) => db.select().from(signals).where(and(eq(signals.organizationId, id), eq(signals.signalTypeKey, k)));
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, `${SRC}_ref`, out({ organizations: [org] }));
    id = (await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.finessEt, FINESS)))[0]!.id;
  });
  afterAll(async () => {
    await db.delete(signals).where(eq(signals.organizationId, id));
    await db.delete(fieldProvenance).where(eq(fieldProvenance.entityId, id));
    await db.delete(organizations).where(inArray(organizations.id, [id]));
    await pool.end();
  });

  it('writes pharmacist count (by FINESS) and registry facts (by SIREN) with provenance, without a signal the first time', async () => {
    await applySyncOutput(db, SRC, out({ orgFacts: [{ finess: FINESS, pharmacistCount: 3 }] }));
    await applySyncOutput(db, SRC, out({ orgFacts: [{ siret: SIREN, lastRevenue: 1_000_000, revenueYear: 2024, headcountRange: '03', managersHash: 'a'.repeat(64) }] }));
    const r = await row();
    expect([r.pharmacistCount, r.lastRevenue, r.revenueYear, r.headcountRange, r.managersHash]).toEqual([3, 1_000_000, 2024, '03', 'a'.repeat(64)]);
    const prov = await db.select({ field: fieldProvenance.field, value: fieldProvenance.value }).from(fieldProvenance).where(and(eq(fieldProvenance.entityId, id), eq(fieldProvenance.source, SRC)));
    expect(prov.map((p) => p.field).sort()).toEqual(['headcount_range', 'last_revenue', 'managers', 'pharmacist_count', 'revenue_year']);
    expect(prov.find((p) => p.field === 'managers')!.value).toBeNull(); // the fingerprint itself is not copied
    expect(await sigs('new_manager_registry')).toHaveLength(0);
  });

  it('signals a new manager and a revenue up more than 10 %, once', async () => {
    const f = { siret: SIREN, lastRevenue: 1_200_000, revenueYear: 2025, managersHash: 'b'.repeat(64), managersChangedAt: '2026-11-02' };
    await applySyncOutput(db, SRC, out({ orgFacts: [f] }));
    await applySyncOutput(db, SRC, out({ orgFacts: [f] }));
    const nm = await sigs('new_manager_registry');
    expect(nm).toHaveLength(1);
    expect(nm[0]!.occurredAt.toISOString().slice(0, 10)).toBe('2026-11-02');
    const rg = await sigs('revenue_growth');
    expect(rg).toHaveLength(1);
    expect(rg[0]!.evidence.excerpt).toBe('CA 2025 en hausse de 20 % sur 2024 (comptes publiés)');
  });

  it('writes the fiscal year end from the accounts filings, with the closing date as provenance (ADR 0023)', async () => {
    await applySyncOutput(db, SRC, out({ orgFacts: [{ siret: SIREN, fiscalYearEnd: '03-31', fiscalYearClosedOn: '2026-03-31' }] }));
    await applySyncOutput(db, SRC, out({ orgFacts: [{ siret: SIREN, fiscalYearEnd: '03-31', fiscalYearClosedOn: '2026-03-31' }] }));
    expect((await row()).fiscalYearEnd).toBe('03-31');
    const prov = await db.select({ value: fieldProvenance.value }).from(fieldProvenance).where(and(eq(fieldProvenance.entityId, id), eq(fieldProvenance.field, 'fiscal_year_end')));
    expect(prov.map((p) => p.value)).toEqual(['03-31 (exercice clos le 2026-03-31)']);
  });

  it('signals a manager aged 60+ once, without storing the age (ADR 0024)', async () => {
    await applySyncOutput(db, SRC, out({ orgFacts: [{ siret: SIREN, seniorManager: true }] }));
    await applySyncOutput(db, SRC, out({ orgFacts: [{ siret: SIREN, seniorManager: true }] }));
    const s = await sigs('senior_manager');
    expect(s).toHaveLength(1);
    expect(s[0]!.evidence.excerpt).toBe('Un gérant inscrit au registre des entreprises a 60 ans ou plus');
  });

  it('never goes back to an older revenue year', async () => {
    await applySyncOutput(db, SRC, out({ orgFacts: [{ siret: SIREN, lastRevenue: 500_000, revenueYear: 2023 }] }));
    expect((await row()).revenueYear).toBe(2025);
  });
});
