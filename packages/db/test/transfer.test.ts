import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import {
  applySyncOutput,
  createDb,
  ensureReferenceData,
  fieldProvenance,
  organizations,
  signals,
  type Db,
} from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_transfer_${STAMP}`;
const F = (n: string) => `T${STAMP}${n}`;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const base = (n: string, p: Partial<OrgUpsert>): OrgUpsert => ({
  finessEt: F(n),
  finessEj: null,
  siret: null,
  siren: null,
  name: `PHARMACIE ${n}`,
  legalName: null,
  addressLine: '1 rue de la Gare',
  postalCode: '99999',
  city: 'TESTVILLE',
  inseeCode: `9${STAMP.slice(0, 4)}`,
  department: '99',
  lat: 48.1,
  lng: -1.6,
  phone: null,
  status: 'active',
  openedAt: '2000-01-01',
  closedAt: null,
  category: '620',
  ...p,
});
const out = (organizations: OrgUpsert[]): SyncOutput => ({
  organizations,
  contacts: [],
  signals: [],
  suppressions: [],
  ownedLists: [],
  links: [],
  read: 0,
  notes: [],
});

describe.skipIf(!hasDb)('FINESS transfers and regroupements (integration, local dev DB, ADR 0023)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const ids = async () =>
    (
      await db
        .select({ id: organizations.id })
        .from(organizations)
        .where(like(organizations.finessEt, `T${STAMP}%`))
    ).map((r) => r.id);
  const sigsOf = async (n: string) => {
    const [o] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.finessEt, F(n)));
    return db
      .select()
      .from(signals)
      .where(
        and(
          eq(signals.organizationId, o!.id),
          inArray(signals.signalTypeKey, ['pharmacy_transfer', 'pharmacy_opening']),
        ),
      );
  };
  const moving = base('01', {});
  const closing = base('02', {
    addressLine: '5 place de l’Église',
    siren: `8${STAMP}00`.slice(0, 9),
    lat: 48.2,
    lng: -1.7,
  });
  const survivor = base('03', { addressLine: '9 avenue Foch', siren: closing.siren, lat: 48.3, lng: -1.8 });

  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, SRC, out([moving, closing, survivor]));
  });
  afterAll(async () => {
    const all = await ids();
    await db.delete(signals).where(inArray(signals.organizationId, all));
    await db.delete(fieldProvenance).where(inArray(fieldProvenance.entityId, all));
    await db.delete(organizations).where(inArray(organizations.id, all));
    await pool.end();
  });

  it('ignores a reworded address, signals a real move once', async () => {
    await applySyncOutput(db, SRC, out([{ ...moving, addressLine: '1 R. DE LA GARE' }]));
    expect(await sigsOf('01')).toHaveLength(0);
    const moved = { ...moving, addressLine: '40 avenue Janvier', lat: 48.11 };
    await applySyncOutput(db, SRC, out([moved]));
    await applySyncOutput(db, SRC, out([moved]));
    const s = await sigsOf('01');
    expect(s).toHaveLength(1);
    expect(s[0]!.signalTypeKey).toBe('pharmacy_transfer');
    expect(s[0]!.evidence.excerpt).toContain(
      'de « 1 R. DE LA GARE, 99999 TESTVILLE » à « 40 avenue Janvier, 99999 TESTVILLE »',
    );
  });

  it('a closure keeps a regroupement signal on the open establishment of the same company', async () => {
    await applySyncOutput(db, SRC, out([{ ...closing, status: 'closed', closedAt: day(-10) }]));
    const s = await sigsOf('03');
    expect(s).toHaveLength(1);
    expect(s[0]!.evidence.excerpt).toMatch(/^Regroupement : l’officine FINESS T\d+02/);
  });

  it('a new FINESS next to a pharmacy closed in the window is a transfer, not an opening; far away it is an opening', async () => {
    await applySyncOutput(
      db,
      SRC,
      out([
        base('04', { addressLine: '7 place de l’Église', lat: 48.2005, lng: -1.7, openedAt: day(-3) }),
        base('05', { addressLine: 'ZA du Bois', lat: 48.9, lng: -1.1, openedAt: day(-3) }),
      ]),
    );
    const near = await sigsOf('04');
    expect(near.map((x) => x.signalTypeKey)).toEqual(['pharmacy_transfer']);
    expect(near[0]!.evidence.excerpt).toContain(`l’officine FINESS ${F('02')}`);
    expect((await sigsOf('05')).map((x) => x.signalTypeKey)).toEqual(['pharmacy_opening']);
  });

  it('a closure with no successor signals the pharmacies within 1.5 km of the same commune (ADR 0024)', async () => {
    const lone = base('06', { addressLine: '2 rue Haute', lat: 48.1001, lng: -1.6, phone: '0299000006' });
    await applySyncOutput(db, SRC, out([lone]));
    await applySyncOutput(db, SRC, out([{ ...lone, status: 'closed', closedAt: day(-2) }]));
    const [o1] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.finessEt, F('01')));
    const near = await db
      .select()
      .from(signals)
      .where(and(eq(signals.signalTypeKey, 'nearby_pharmacy_closed'), eq(signals.organizationId, o1!.id)));
    expect(near).toHaveLength(1);
    expect(near[0]!.evidence.excerpt).toMatch(/^Fermeture d’une officine voisine à \d+ m \(FINESS T\d+06/);
    const [o5] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.finessEt, F('05')));
    expect(
      await db
        .select()
        .from(signals)
        .where(and(eq(signals.signalTypeKey, 'nearby_pharmacy_closed'), eq(signals.organizationId, o5!.id))),
    ).toHaveLength(0); // ~90 km away
  });
});
