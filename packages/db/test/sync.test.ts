import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, createDb, organizations, suppressionEntries, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const SRC = `test_sync_${Date.now()}`;
const F = (n: number) => `T${String(Date.now()).slice(-6)}${String(n).padStart(2, '0')}`; // 9 chars, fictitious

const org = (finessEt: string, extra: Partial<OrgUpsert> = {}): OrgUpsert => ({
  finessEt, finessEj: null, siret: null, siren: null, name: `PHARMACIE TEST ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '69001', city: 'LYON', inseeCode: '69381', department: '69', lat: null, lng: null, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620', ...extra,
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

describe.skipIf(!hasDb)('sync engine (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const f1 = F(1), f2 = F(2);
  beforeAll(() => {
    ({ db, pool } = createDb());
  });
  afterAll(async () => {
    const ids = (await db.select({ id: organizations.id }).from(organizations).where(inArray(organizations.finessEt, [f1, f2]))).map((r) => r.id);
    if (ids.length) {
      await db.delete(suppressionEntries).where(inArray(suppressionEntries.organizationId, ids));
      await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${ids.join("','")}')`)}`);
      await db.delete(organizations).where(inArray(organizations.id, ids));
    }
    await db.delete(suppressionEntries).where(like(suppressionEntries.source, 'test_sync_%'));
    await pool.end();
  });

  it('upserts organizations by FINESS and detects closings', async () => {
    const s1 = await applySyncOutput(db, SRC, out({ organizations: [org(f1, { siret: '11111111100011' }), org(f2)] }));
    expect(s1.organizationsCreated).toBe(2);
    const s2 = await applySyncOutput(db, SRC, out({ organizations: [org(f1, { siret: '11111111100011', status: 'closed', closedAt: '2026-11-01' })] }));
    expect(s2.organizationsUpdated).toBe(1);
    expect(s2.closed).toBe(1);
    const [row] = await db.select().from(organizations).where(eq(organizations.finessEt, f1));
    expect(row?.status).toBe('closed');
    expect(row?.isDemo).toBe(false);
  });

  it('re-synchronizes owned blacklists: adds, keeps, then removes what disappeared', async () => {
    const facts = [
      { listKey: 'clients_actifs', finess: f1, reason: 'test', externalRef: 'a' },
      { listKey: 'clients_actifs', siret: '11111111100011', reason: 'test dup via siret', externalRef: 'b' },
      { listKey: 'clients_actifs', finess: f2, reason: 'test', externalRef: 'c' },
      { listKey: 'clients_actifs', finess: 'X99999999', reason: 'unknown', externalRef: 'd' },
    ];
    const a = await applySyncOutput(db, SRC, out({ suppressions: facts, ownedLists: ['clients_actifs'] }));
    expect(a.suppressionsAdded).toBe(2); // f1 deduplicated (finess + siret resolve to the same org)
    expect(a.unmatched).toBe(1);
    const again = await applySyncOutput(db, SRC, out({ suppressions: facts, ownedLists: ['clients_actifs'] }));
    expect(again.suppressionsAdded).toBe(0);
    expect(again.removed).toBe(0);
    const later = await applySyncOutput(db, SRC, out({ suppressions: [facts[0]!], ownedLists: ['clients_actifs'] }));
    expect(later.removed).toBe(1);
    const active = await db.select().from(suppressionEntries).where(and(eq(suppressionEntries.source, SRC), sql`${suppressionEntries.removedAt} is null`));
    expect(active).toHaveLength(1);
    const removed = await db.select().from(suppressionEntries).where(and(eq(suppressionEntries.source, SRC), sql`${suppressionEntries.removedAt} is not null`));
    expect(removed[0]?.removedReason).toContain('Plus présent');
  });
});
