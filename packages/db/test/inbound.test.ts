import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import type { MeetingFact, OrgUpsert, SyncOutput } from '@pg/connectors';
import { applySyncOutput, closeSimulatorSequences, contacts, createDb, ensureReferenceData, identityMatches, meetings, organizations, phoneKey, signals, suppressionEntries, type Db } from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-6);
const SRC_WF = `test_inb_wf_${STAMP}`;
const SRC_CAL = `test_inb_cal_${STAMP}`;
const F = (n: number) => `I${STAMP}${String(n).padStart(2, '0')}`;
const DAY = 86_400_000;

const org = (finessEt: string, extra: Partial<OrgUpsert> = {}): OrgUpsert => ({
  finessEt, finessEj: null, siret: null, siren: null, name: `PHARMACIE INBOUND ${finessEt}`, legalName: null, addressLine: null,
  postalCode: '69001', city: 'LYON', inseeCode: '69381', department: '69', lat: null, lng: null, phone: null,
  status: 'active', openedAt: null, closedAt: null, category: '620', ...extra,
});
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });
const meeting = (id: string, extra: Partial<MeetingFact> = {}): MeetingFact => ({
  externalId: `https://api.calendly.com/scheduled_events/E/invitees/${id}`, eventUri: 'E', eventName: 'Donateur - Prise de RDV', hostName: 'Pharmagreen',
  startTime: new Date(Date.now() + 5 * DAY).toISOString(), endTime: null, status: 'active', noShow: false, rescheduled: false,
  inviteeName: 'Claire Test', email: null, phone: null, pharmacyName: 'Pharmacie Test', bookedAt: new Date().toISOString(), canceledAt: null, canceledBy: null, utm: {}, ...extra,
});

describe('phoneKey', () => {
  it('keeps the last 9 digits of French numbers', () => {
    expect(phoneKey('+33 6 12 34 56 78')).toBe('612345678');
    expect(phoneKey('06.12.34.56.78')).toBe('612345678');
    expect(phoneKey('1234')).toBeNull();
  });
});

describe.skipIf(!hasDb)('inbound follow-up and meetings (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const f1 = F(1), f2 = F(2), f3 = F(3);
  const e1 = `seq-${STAMP}@pharma.test`, e2 = `rdv-${STAMP}@pharma.test`;
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureReferenceData(db);
    await applySyncOutput(db, SRC_WF, out({ organizations: [org(f1), org(f2), org(f3, { phone: '04 78 00 00 00' })] }));
    const ids = await db.select({ id: organizations.id, f: organizations.finessEt }).from(organizations).where(inArray(organizations.finessEt, [f1, f2]));
    await db.insert(contacts).values(ids.map((r) => ({ organizationId: r.id, firstName: 'T', lastName: 'T', role: 'titulaire' as const, email: r.f === f1 ? e1 : e2, isDecisionMaker: true })));
  });
  afterAll(async () => {
    const ids = (await db.select({ id: organizations.id }).from(organizations).where(inArray(organizations.finessEt, [f1, f2, f3]))).map((r) => r.id);
    await db.delete(meetings).where(like(meetings.source, 'test_inb_%'));
    await db.delete(suppressionEntries).where(like(suppressionEntries.source, 'test_inb_%'));
    await db.delete(identityMatches).where(like(identityMatches.source, 'test_inb_%'));
    if (ids.length) {
      await db.delete(signals).where(inArray(signals.organizationId, ids));
      await db.delete(contacts).where(inArray(contacts.organizationId, ids));
      await db.delete(suppressionEntries).where(inArray(suppressionEntries.organizationId, ids));
      await db.execute(sql`delete from field_provenance where entity_id in ${sql.raw(`('${ids.join("','")}')`)}`);
      await db.delete(organizations).where(inArray(organizations.id, ids));
    }
    await pool.end();
  });

  it('blocks during the sequence (one entry for Webflow + Brevo), then says it ended without a meeting', async () => {
    const ref = `simulator-sequence:${e1}:2026-11-20`;
    const fact = { listKey: 'sequence_simulateur', email: e1, reason: 'séquence', externalRef: ref, ttlDays: 2 };
    await applySyncOutput(db, SRC_WF, out({ suppressions: [fact] }));
    const again = await applySyncOutput(db, `${SRC_WF}_brevo`, out({ suppressions: [fact] }));
    expect(again.suppressionsAdded).toBe(0); // same sequence seen by the other source
    const [entry] = await db.select().from(suppressionEntries).where(eq(suppressionEntries.externalRef, ref));
    expect(entry?.organizationId).toBeTruthy();
    // Still running → no end signal.
    expect((await closeSimulatorSequences(db)).signals).toBe(0);
    // Sequence over (expiry passed) → « à rappeler » signal, once.
    await db.update(suppressionEntries).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(suppressionEntries.id, entry!.id));
    const end = await closeSimulatorSequences(db);
    expect(end.signals).toBe(1);
    expect((await closeSimulatorSequences(db)).signals).toBe(0);
    const [sig] = await db.select().from(signals).where(and(eq(signals.organizationId, entry!.organizationId!), eq(signals.signalTypeKey, 'simulator_sequence_ended')));
    expect(sig?.evidence).toMatchObject({ excerpt: expect.stringContaining('à rappeler') });
  });

  it('records meetings, freezes the pharmacy until RDV + N days, releases it on cancel, and skips the end signal', async () => {
    // Sequence for e2 that ended, but a meeting was booked meanwhile.
    const ref = `simulator-sequence:${e2}:2026-11-20`;
    await applySyncOutput(db, SRC_WF, out({ suppressions: [{ listKey: 'sequence_simulateur', email: e2, reason: 'séquence', externalRef: ref, ttlDays: 2 }] }));
    const m = meeting(`A${STAMP}`, { email: e2.toUpperCase() });
    const s1 = await applySyncOutput(db, SRC_CAL, out({ meetings: [m], meetingFreezeDays: 30, signals: [{ typeKey: 'meeting_booked', occurredAt: m.bookedAt, email: m.email, evidence: { excerpt: 'RDV' }, dedupKey: `calendly:booked:${m.externalId}` }] }));
    expect(s1.meetingsUpserted).toBe(1);
    const [row] = await db.select().from(meetings).where(eq(meetings.externalId, m.externalId));
    expect(row?.organizationId).toBeTruthy();
    const frozen = await db.select().from(suppressionEntries).where(and(eq(suppressionEntries.source, SRC_CAL), eq(suppressionEntries.listKey, 'rdv_planifie'), isNull(suppressionEntries.removedAt)));
    expect(frozen).toHaveLength(1);
    expect(frozen[0]!.expiresAt!.getTime()).toBe(new Date(m.startTime).getTime() + 30 * DAY);
    await db.update(suppressionEntries).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(suppressionEntries.externalRef, ref));
    const end = await closeSimulatorSequences(db);
    expect(end.withMeeting).toBe(1);
    expect(await db.select().from(signals).where(and(eq(signals.organizationId, row!.organizationId!), eq(signals.signalTypeKey, 'simulator_sequence_ended')))).toHaveLength(0);
    // Canceled in Calendly → released.
    const s2 = await applySyncOutput(db, SRC_CAL, out({ meetings: [{ ...m, status: 'canceled', canceledAt: new Date().toISOString() }], meetingFreezeDays: 30 }));
    expect(s2.removed).toBe(1);
    const [after] = await db.select().from(meetings).where(eq(meetings.externalId, m.externalId));
    expect(after?.status).toBe('canceled');
  });

  it('matches a booking by phone, and sends an unknown booking (not its follow-ups) to identity review', async () => {
    const byPhone = meeting(`B${STAMP}`, { phone: '+33 4 78 00 00 00' });
    await applySyncOutput(db, SRC_CAL, out({ meetings: [byPhone], meetingFreezeDays: 30 }));
    const [row] = await db.select({ orgId: meetings.organizationId }).from(meetings).where(eq(meetings.externalId, byPhone.externalId));
    const [o3] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.finessEt, f3));
    expect(row?.orgId).toBe(o3?.id);
    const unknown = `inconnu-${STAMP}@ailleurs.test`;
    const r = await applySyncOutput(db, SRC_CAL, out({
      signals: [
        { typeKey: 'meeting_booked', occurredAt: new Date().toISOString(), email: unknown, label: 'Pharmacie Inconnue', evidence: { excerpt: 'RDV' }, dedupKey: `calendly:booked:U${STAMP}` },
        { typeKey: 'meeting_canceled', occurredAt: new Date().toISOString(), email: unknown, evidence: { excerpt: 'annulé' }, dedupKey: `calendly:canceled:U${STAMP}`, reviewIfUnmatched: false },
      ],
    }));
    expect(r.pendingReview).toBe(1);
  });
});
