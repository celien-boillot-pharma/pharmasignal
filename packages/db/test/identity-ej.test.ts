import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inArray, like, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, createDb, ensureReferenceData, organizations, suppressionEntries, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_ej_${STAMP}`;
const org = (finessEt: string, finessEj: string): OrgUpsert => ({
  finessEt, finessEj, siret: null, siren: null, name: `PHARMACIE EJ ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '99999', city: 'TEST', inseeCode: null, department: '99', lat: null, lng: null, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620',
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

describe.skipIf(!hasDb)('identity: legal-entity FINESS fallback (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const et1 = `E${STAMP}01`, et2 = `E${STAMP}02`, et3 = `E${STAMP}03`;
  const ejUnique = `J${STAMP}01`, ejShared = `J${STAMP}02`;
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, `${SRC}_ref`, out({ organizations: [org(et1, ejUnique), org(et2, ejShared), org(et3, ejShared)] }));
  });
  afterAll(async () => {
    const ids = (await db.select({ id: organizations.id }).from(organizations).where(inArray(organizations.finessEt, [et1, et2, et3]))).map((r) => r.id);
    await db.delete(suppressionEntries).where(like(suppressionEntries.source, `${SRC}%`));
    await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${ids.join("','")}')`)}`);
    await db.delete(organizations).where(inArray(organizations.id, ids));
    await pool.end();
  });

  it('matches a CRM record carrying the EJ number when it designates a single pharmacy, never an ambiguous one', async () => {
    const stats = await applySyncOutput(db, SRC, out({
      suppressions: [
        { listKey: 'clients_actifs', finess: ejUnique, reason: 'Client (test EJ)', externalRef: `${SRC}:1` },
        { listKey: 'clients_actifs', finess: ejShared, reason: 'Client (test EJ ambigu)', externalRef: `${SRC}:2` },
      ],
    }));
    expect(stats.unmatched).toBe(1);
    const rows = await db.select({ finessEt: organizations.finessEt }).from(suppressionEntries).innerJoin(organizations, sql`${organizations.id} = ${suppressionEntries.organizationId}`).where(like(suppressionEntries.source, `${SRC}%`));
    expect(rows.map((r) => r.finessEt)).toEqual([et1]);
  });
});
