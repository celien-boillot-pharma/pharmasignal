import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, like, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, checkContactEmails, contacts, createDb, ensureReferenceData, markDeliveredEmails, organizations, suppressionEntries, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_mail_${STAMP}`;
const F = `M${STAMP}01`;
const org: OrgUpsert = { finessEt: F, finessEj: null, siret: null, siren: null, name: 'PHARMACIE MAIL', legalName: null, addressLine: null, postalCode: '99999', city: 'TEST', inseeCode: null, department: '99', lat: null, lng: null, phone: null, status: 'active', openedAt: null, closedAt: null, category: '620' };
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

describe.skipIf(!hasDb)('free email checks (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  let orgId = '';
  const e = (k: string) => `${k}-${STAMP}@`;
  const status = async (email: string) => (await db.select({ s: contacts.emailStatus }).from(contacts).where(eq(contacts.email, email)))[0]?.s;
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, `${SRC}_ref`, out({ organizations: [org] }));
    orgId = (await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.finessEt, F)))[0]!.id;
    const mk = (email: string) => ({ organizationId: orgId, email, role: 'autre' as const, emailStatus: 'unknown' as const });
    await db.insert(contacts).values([mk(`${e('ok')}live-${STAMP}.test`), mk(`${e('dead')}dead-${STAMP}.test`), mk(`${e('net')}flaky-${STAMP}.test`), mk(`pas-un-email-${STAMP}`), mk(`${e('bounced')}live-${STAMP}.test`), mk(`${e('opened')}live-${STAMP}.test`)]);
    await db.insert(suppressionEntries).values({ listKey: 'bounce', email: `${e('bounced')}live-${STAMP}.test`, reason: 'test', source: SRC, externalRef: `${SRC}:b` });
  });
  afterAll(async () => {
    await db.delete(suppressionEntries).where(like(suppressionEntries.source, `${SRC}%`));
    await db.delete(contacts).where(eq(contacts.organizationId, orgId));
    await db.execute(sql`delete from field_provenance where entity_id = ${orgId}`);
    await db.delete(organizations).where(inArray(organizations.id, [orgId]));
    await pool.end();
  });

  it('invalidates bad syntax, dead mail domains and our bounces; keeps reachable domains « unknown »; network errors decide nothing', async () => {
    const resolver = async (d: string) => (d.startsWith('dead-') ? 'dead' : d.startsWith('flaky-') ? 'unknown' : 'ok') as 'ok' | 'dead' | 'unknown';
    const r = await checkContactEmails(db, { resolver });
    expect(r.invalid).toBeGreaterThanOrEqual(3);
    expect(await status(`pas-un-email-${STAMP}`)).toBe('invalid');
    expect(await status(`${e('dead')}dead-${STAMP}.test`)).toBe('invalid');
    expect(await status(`${e('bounced')}live-${STAMP}.test`)).toBe('invalid');
    expect(await status(`${e('ok')}live-${STAMP}.test`)).toBe('unknown'); // a live domain does not prove the mailbox
    expect(await status(`${e('net')}flaky-${STAMP}.test`)).toBe('unknown');
  });

  it('promotes to « valid » only an email proven by an engagement in our campaigns', async () => {
    expect(await markDeliveredEmails(db, [`${e('opened')}LIVE-${STAMP}.test`.toUpperCase()])).toBe(1);
    expect(await status(`${e('opened')}live-${STAMP}.test`)).toBe('valid');
    await markDeliveredEmails(db, [`${e('bounced')}live-${STAMP}.test`]);
    expect(await status(`${e('bounced')}live-${STAMP}.test`)).toBe('invalid'); // never resurrects an invalid one
  });
});
