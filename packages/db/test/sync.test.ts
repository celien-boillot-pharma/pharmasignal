import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, contacts, createDb, identityMatches, organizations, signals, suppressionEntries, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const SRC = `test_sync_${Date.now()}`;
const F = (n: number) => `T${String(Date.now()).slice(-6)}${String(n).padStart(2, '0')}`; // 9 chars, fictitious

const org = (finessEt: string, extra: Partial<OrgUpsert> = {}): OrgUpsert => ({
  finessEt, finessEj: null, siret: null, siren: null, name: `PHARMACIE TEST ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '69001', city: 'LYON', inseeCode: '69381', department: '69', lat: null, lng: null, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620', ...extra,
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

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
      await db.delete(signals).where(inArray(signals.organizationId, ids));
      await db.delete(contacts).where(inArray(contacts.organizationId, ids));
      await db.delete(suppressionEntries).where(inArray(suppressionEntries.organizationId, ids));
      await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${ids.join("','")}')`)}`);
      await db.delete(organizations).where(inArray(organizations.id, ids));
    }
    await db.delete(suppressionEntries).where(like(suppressionEntries.source, 'test_sync_%'));
    await db.delete(identityMatches).where(like(identityMatches.source, 'test_sync_%'));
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

  it('creates contacts by RPPS, links signals by email, queues unknown emails for review', async () => {
    const c = await applySyncOutput(db, SRC, out({ contacts: [{ finess: f2, rpps: `R${f2}`, firstName: 'Test', lastName: 'Fictif', role: 'titulaire', email: `contact-${f2}@exemple.test`, phone: null, isDecisionMaker: true }] }));
    expect(c.contactsCreated).toBe(1);
    const again = await applySyncOutput(db, SRC, out({ contacts: [{ finess: f2, rpps: `R${f2}`, firstName: 'Test', lastName: 'Fictif', role: 'titulaire', email: null, phone: null, isDecisionMaker: true }] }));
    expect(again.contactsCreated).toBe(0);
    const sig = (email: string, k: string) => ({ typeKey: 'simulator_completed', occurredAt: '2026-11-20T10:00:00Z', email, evidence: { excerpt: 'test' }, dedupKey: `${SRC}:${k}` });
    const s = await applySyncOutput(db, SRC, out({ signals: [sig(`CONTACT-${f2}@exemple.test`, 'a'), sig(`inconnu-${f2}@gmail.com`, 'b')] }));
    expect(s.signalsCreated).toBe(1);
    expect(s.pendingReview).toBe(1);
    const s2 = await applySyncOutput(db, SRC, out({ signals: [sig(`contact-${f2}@exemple.test`, 'a'), sig(`inconnu-${f2}@gmail.com`, 'b')] }));
    expect(s2.signalsCreated).toBe(0);
    expect(s2.pendingReview).toBe(0);
  });

  it('adds additive suppressions once, with expiry, and never removes them', async () => {
    const fact = { listKey: 'pas_interesse', email: `contact-${f2}@exemple.test`, reason: 'test', externalRef: 'inbound:1', ttlDays: 30 };
    const a = await applySyncOutput(db, SRC, out({ suppressions: [fact] }));
    expect(a.suppressionsAdded).toBe(1);
    const b = await applySyncOutput(db, SRC, out({ suppressions: [fact] }));
    expect(b.suppressionsAdded).toBe(0);
    const [row] = await db.select().from(suppressionEntries).where(and(eq(suppressionEntries.source, SRC), eq(suppressionEntries.externalRef, 'inbound:1')));
    expect(row?.organizationId).not.toBeNull();
    expect(row?.expiresAt).not.toBeNull();
    const c = await applySyncOutput(db, SRC, out({ suppressions: [] }));
    expect(c.removed).toBe(0);
  });
});
