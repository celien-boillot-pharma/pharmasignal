import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, autoResolvePendingMatches, contacts, createDb, emailDomain, ensureReferenceData, identityMatches, organizations, signals, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_idauto_${STAMP}`;
const F1 = `Q${STAMP}01`, F2 = `Q${STAMP}02`;
const org = (finessEt: string): OrgUpsert => ({
  finessEt, finessEj: null, siret: null, siren: null, name: `PHARMACIE AUTO ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '99999', city: 'TEST', inseeCode: null, department: '99', lat: null, lng: null, phone: null, status: 'active', openedAt: null, closedAt: null, category: '620',
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });
const sim = (email: string, n: number) => ({ typeKey: 'simulator_completed', occurredAt: new Date().toISOString(), email, evidence: { excerpt: 'Simulateur complété (test)' }, dedupKey: `${SRC}:sim:${n}` });

describe('emailDomain', () => {
  it('ignores webmails and health mailboxes', () => {
    expect(emailDomain('a@gmail.com')).toBeNull();
    expect(emailDomain('a@orange.fr')).toBeNull();
    expect(emailDomain('a@pharmacien.mssante.fr')).toBeNull();
    expect(emailDomain('Titulaire@Pharmacie-Du-Port.fr')).toBe('pharmacie-du-port.fr');
  });
});

describe.skipIf(!hasDb)('automatic identity resolution (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const ids: string[] = [];
  const known = `titulaire-${STAMP}@pharma-${STAMP}.test`;
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, `${SRC}_ref`, out({ organizations: [org(F1), org(F2)] }));
    ids.push(...(await db.select({ id: organizations.id }).from(organizations).where(inArray(organizations.finessEt, [F1, F2]))).map((r) => r.id));
  });
  afterAll(async () => {
    await db.delete(signals).where(inArray(signals.organizationId, ids));
    await db.delete(identityMatches).where(like(identityMatches.source, `${SRC}%`));
    await db.delete(contacts).where(inArray(contacts.organizationId, ids));
    await db.delete(organizations).where(inArray(organizations.id, ids));
    await pool.end();
  });

  it('stores known emails (lemlist / HubSpot) as non decision-maker contacts, matched by FINESS only', async () => {
    await applySyncOutput(db, SRC, out({ knownEmails: [{ email: known.toUpperCase(), finess: F1, firstName: 'Claire', lemlistLeadId: 'lea_1' }, { email: `nobody-${STAMP}@x.test`, finess: 'UNKNOWN99' }] }));
    const [c] = await db.select().from(contacts).where(and(eq(contacts.email, known)));
    expect(c).toMatchObject({ isDecisionMaker: false, role: 'autre', firstName: 'Claire', lemlistLeadId: 'lea_1' });
    await applySyncOutput(db, SRC, out({ knownEmails: [{ email: known, finess: F1 }] }));
    expect(await db.select().from(contacts).where(eq(contacts.email, known))).toHaveLength(1); // idempotent
  });

  it('matches a new submission directly by known email or by a pharmacy-specific domain, never by a webmail', async () => {
    await applySyncOutput(db, SRC, out({ signals: [sim(known, 1), sim(`assistante-${STAMP}@pharma-${STAMP}.test`, 2), sim(`perso-${STAMP}@gmail.com`, 3)] }));
    const got = await db.select({ k: signals.dedupKey, o: signals.organizationId }).from(signals).where(like(signals.dedupKey, `${SRC}:sim:%`));
    expect(got.map((g) => g.k).sort()).toEqual([`${SRC}:sim:1`, `${SRC}:sim:2`]);
    expect(new Set(got.map((g) => g.o))).toEqual(new Set([ids[0]]));
    expect(await db.select().from(identityMatches).where(and(like(identityMatches.source, `${SRC}%`), eq(identityMatches.status, 'pending')))).toHaveLength(1); // the gmail one
  });

  it('releases a pending submission once its email becomes known', async () => {
    const late = `late-${STAMP}@gmail.com`;
    await applySyncOutput(db, SRC, out({ signals: [sim(late, 4)] }));
    expect((await autoResolvePendingMatches(db)).orgIds).not.toContain(ids[1]);
    await applySyncOutput(db, SRC, out({ knownEmails: [{ email: late, finess: F2 }] }));
    const r = await autoResolvePendingMatches(db);
    expect(r.orgIds).toContain(ids[1]);
    const [s] = await db.select().from(signals).where(eq(signals.dedupKey, `${SRC}:sim:4`));
    expect(s?.organizationId).toBe(ids[1]);
  });
});
