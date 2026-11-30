import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import type { CrossSellClient, OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, createDb, crosssellAccounts, ensureReferenceData, organizations, rescoreCrossSell, storeCrossSellClients, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SIREN = `8${STAMP}11`.padEnd(9, '0').slice(0, 9);
const org: OrgUpsert = { finessEt: `X${STAMP}01`, finessEj: null, siret: `${SIREN}00012`, siren: SIREN, name: 'PHARMACIE CROSS', legalName: null, addressLine: null, postalCode: '99999', city: 'TEST', inseeCode: null, department: '99', lat: null, lng: null, phone: null, status: 'active', openedAt: null, closedAt: null, category: '620' };
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });
const metrics = (over: Partial<CrossSellClient['metrics']> = {}): CrossSellClient['metrics'] => ({
  statut: 'Donatrice', vip: true, revenue: 2_200_000, fiscalYearEnd: '02-28', firstDonAt: '2025-01-01', lastDonAt: '2026-11-15', dons12m: 5, products12m: 400, value12m: 25_000,
  donsPrev12m: 2, valuePrev12m: 10_000, preClosingShare: 0.2, categories12m: 6, visits: 2, lastVisitAt: '2026-06-01', calls: 3, antiGaspi: true, ecoLever: false,
  virtualPrinter: true, satisfaction: 'positive', invoicesOverdue: 0, maxReminders: 0, ...over,
});
const client = (id: string, siren: string | null, m = metrics()): CrossSellClient => ({ airtableId: `rec${STAMP}${id}`, name: `Client ${id}`, city: 'Lyon', department: '69', groupement: null, siren, contactName: 'A B', email: 'a@b.test', phone: null, metrics: m });

describe.skipIf(!hasDb)('cross-sell store (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, `test_xs_${STAMP}`, out({ organizations: [org] }));
  });
  afterAll(async () => {
    await db.delete(crosssellAccounts).where(like(crosssellAccounts.airtableRecordId, `rec${STAMP}%`));
    const ids = (await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.siren, SIREN))).map((r) => r.id);
    if (ids.length) await db.delete(organizations).where(inArray(organizations.id, ids));
    await pool.end();
  });

  it('scores clients, links them to our pharmacy by SIREN, and keeps the team follow-up across syncs', async () => {
    const r = await storeCrossSellClients(db, [client('1', SIREN), client('2', null, metrics({ statut: 'Partenaire', dons12m: 0, products12m: 0, value12m: 0, vip: false }))], new Date(), `rec${STAMP}`);
    expect(r.clients).toBe(2);
    expect(r.matched).toBe(1);
    const [a] = await db.select().from(crosssellAccounts).where(eq(crosssellAccounts.airtableRecordId, `rec${STAMP}1`));
    expect(a!.organizationId).not.toBeNull();
    expect(a!.tier).toBe('prioritaire');
    expect((a!.explanation as Array<{ key: string }>).length).toBeGreaterThan(3);

    // Laurent marks it « déjà client Exp-Easy »: excluded, and it survives the next sync.
    await db.update(crosssellAccounts).set({ followUp: 'client' }).where(eq(crosssellAccounts.id, a!.id));
    await rescoreCrossSell(db, a!.id);
    await storeCrossSellClients(db, [client('1', SIREN), client('2', null)], new Date(), `rec${STAMP}`);
    const [again] = await db.select().from(crosssellAccounts).where(eq(crosssellAccounts.id, a!.id));
    expect([again!.followUp, again!.tier, again!.angle]).toEqual(['client', 'exclu', 'Déjà client Exp-Easy']);
  });

  it('hides clients that disappeared from Airtable without losing them', async () => {
    const r = await storeCrossSellClients(db, [client('1', SIREN)], new Date(), `rec${STAMP}`);
    expect(r.removed).toBeGreaterThanOrEqual(1);
    const [b] = await db.select().from(crosssellAccounts).where(eq(crosssellAccounts.airtableRecordId, `rec${STAMP}2`));
    expect(b!.removedAt).not.toBeNull();
  });
});
