import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import {
  createDb,
  crosssellAccounts,
  executeHubspotAction,
  hubspotActionBatches,
  hubspotActionItems,
  organizations,
  parisNineAm,
  renderTemplate,
  resolveCrossSellTargets,
  users,
  type Db,
  type HubspotActionParams,
} from '../src/index.js';

const hasDb = !!process.env.DATABASE_URL;
const STAMP = String(Date.now()).slice(-7);
const sleep = async () => undefined;
const task: HubspotActionParams = { kind: 'task', taskType: 'CALL', priority: 'HIGH', dueDate: '2026-12-10', subject: 'Appeler {{nom}}', body: 'Angle : {{angle}}' };

describe('HubSpot action templates and dates (ADR 0020)', () => {
  it('fills the variables and leaves unknown ones empty', () => {
    expect(renderTemplate('Appeler {{nom}} ({{ville}}) {{inconnu}}', { nom: 'Pharmacie A', ville: 'Lyon' })).toBe('Appeler Pharmacie A (Lyon)');
  });
  it('puts the due time at 09:00 Paris in winter and in summer', () => {
    expect(parisNineAm('2026-12-10').toISOString()).toBe('2026-12-10T08:00:00.000Z');
    expect(parisNineAm('2026-07-10').toISOString()).toBe('2026-07-10T07:00:00.000Z');
  });
});

describe.skipIf(!hasDb)('HubSpot actions from cross-sell (integration, local dev DB)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  const ids: Record<string, string> = {};
  let userId = '';

  beforeAll(async () => {
    ({ db, pool } = createDb());
    const [u] = await db.select({ id: users.id }).from(users).limit(1);
    userId = u!.id;
    const [withHs] = await db.insert(organizations).values({ type: 'pharmacy', name: `HS test ${STAMP}`, normalizedName: 'hs test', hubspotCompanyId: `9${STAMP}1` }).returning({ id: organizations.id });
    const [noHs] = await db.insert(organizations).values({ type: 'pharmacy', name: `HS test ${STAMP} b`, normalizedName: 'hs test b' }).returning({ id: organizations.id });
    const row = (k: string, o: Partial<typeof crosssellAccounts.$inferInsert>) => ({ airtableRecordId: `rechs${STAMP}${k}`, name: `Pharmacie ${k}`, metrics: {}, angle: 'Moins de périmés', score: 70, tier: 'prioritaire' as const, ...o });
    const inserted = await db
      .insert(crosssellAccounts)
      .values([row('ok', { organizationId: withHs!.id }), row('nohs', { organizationId: noHs!.id }), row('exclu', { organizationId: withHs!.id, tier: 'exclu' })])
      .returning({ id: crosssellAccounts.id, rec: crosssellAccounts.airtableRecordId });
    for (const r of inserted) ids[r.rec.replace(`rechs${STAMP}`, '')] = r.id;
  });

  afterAll(async () => {
    const batchIds = (await db.select({ id: hubspotActionItems.batchId }).from(hubspotActionItems).where(inArray(hubspotActionItems.sourceId, Object.values(ids)))).map((r) => r.id);
    if (batchIds.length) await db.delete(hubspotActionBatches).where(inArray(hubspotActionBatches.id, batchIds));
    await db.delete(crosssellAccounts).where(like(crosssellAccounts.airtableRecordId, `rechs${STAMP}%`));
    await db.delete(organizations).where(like(organizations.name, `HS test ${STAMP}%`));
    await pool.end();
  });

  it('previews who is found in HubSpot and who is skipped', async () => {
    const t = await resolveCrossSellTargets(db, [ids.ok!, ids.nohs!, ids.exclu!], task);
    expect(t.map((x) => x.status)).toEqual(['ready', 'no_hubspot', 'blocked']);
    expect(t[0]!.hubspotCompanyId).toBe(`9${STAMP}1`);
  });

  it('only simulates while HUBSPOT_WRITE_DRY_RUN is not false, and never calls HubSpot', async () => {
    let calls = 0;
    const r = await executeHubspotAction(db, { source: 'crosssell', ids: [ids.ok!, ids.nohs!], params: task, userId, dryRunEnv: 'true', token: async () => 'never', fetchImpl: (async () => { calls++; return new Response('{}'); }) as typeof fetch });
    expect(calls).toBe(0);
    expect(r.counts).toMatchObject({ simulated: 1, skipped: 1, sent: 0 });
  });

  it('creates the task with its associations, records the HubSpot id, then refuses a duplicate', async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      bodies.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: '555' }), { status: 201 });
    }) as unknown as typeof fetch;
    const now = new Date();
    const r = await executeHubspotAction(db, { source: 'crosssell', ids: [ids.ok!], params: task, userId, dryRunEnv: 'false', token: async () => 'tok', fetchImpl, sleep, now });
    expect(r.counts).toMatchObject({ sent: 1 });
    const sent = bodies[0] as { url: string; body: { properties: Record<string, string>; associations: Array<{ to: { id: string }; types: Array<{ associationTypeId: number }> }> } };
    expect(sent.url).toBe('https://api.hubapi.com/crm/v3/objects/tasks');
    expect(sent.body.properties).toMatchObject({ hs_task_type: 'CALL', hs_task_priority: 'HIGH', hs_task_subject: 'Appeler Pharmacie ok', hs_task_body: 'Angle : Moins de périmés', hs_timestamp: '2026-12-10T08:00:00.000Z' });
    expect(sent.body.associations).toEqual([{ to: { id: `9${STAMP}1` }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 192 }] }]);
    const [item] = await db.select().from(hubspotActionItems).where(eq(hubspotActionItems.batchId, r.batchId));
    expect([item!.status, item!.hubspotObjectId]).toEqual(['sent', '555']);

    const again = await resolveCrossSellTargets(db, [ids.ok!], task, now);
    expect(again[0]!.status).toBe('duplicate');
    // A note is another action: not a duplicate of the task.
    expect((await resolveCrossSellTargets(db, [ids.ok!], { kind: 'note', body: 'x' }, now))[0]!.status).toBe('ready');
  });

  it('reports HubSpot refusals row by row, with the missing scope', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ message: 'This app hasn\'t been granted all required scopes' }), { status: 403 })) as unknown as typeof fetch;
    const r = await executeHubspotAction(db, { source: 'crosssell', ids: [ids.ok!], params: { kind: 'note', body: 'Note {{nom}}' }, userId, dryRunEnv: 'false', token: async () => 'tok', fetchImpl, sleep });
    expect(r.counts).toMatchObject({ failed: 1, sent: 0 });
    expect(r.items[0]!.reason).toMatch(/Droit manquant.*403/);
    // A clean refusal created nothing: the same note can be sent again.
    expect((await resolveCrossSellTargets(db, [ids.ok!], { kind: 'note', body: 'x' }))[0]!.status).toBe('ready');
  });

  it('a timeout leaves the row « unknown » and blocks a resend until checked in HubSpot', async () => {
    const params: HubspotActionParams = { kind: 'task', taskType: 'EMAIL', dueDate: '2026-12-10', subject: 'Écrire à {{nom}}', body: 'x' };
    const fetchImpl = (async () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))) as unknown as typeof fetch;
    const r = await executeHubspotAction(db, { source: 'crosssell', ids: [ids.ok!], params, userId, dryRunEnv: 'false', token: async () => 'tok', fetchImpl, sleep });
    expect(r.counts).toMatchObject({ unknown: 1, sent: 0, pending: 0 });
    const [item] = await db.select().from(hubspotActionItems).where(eq(hubspotActionItems.batchId, r.batchId));
    expect(item!.status).toBe('unknown');
    const again = await resolveCrossSellTargets(db, [ids.ok!], params);
    expect([again[0]!.status, again[0]!.reason]).toEqual(['duplicate', expect.stringMatching(/incertain.*vérifiez/)]);
  });

  it('two sends at the same time (double click) create the task only once', async () => {
    const params: HubspotActionParams = { kind: 'task', taskType: 'TODO', dueDate: '2026-12-10', subject: 'Relancer {{nom}}', body: 'x' };
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      await new Promise((res) => setTimeout(res, 50));
      return new Response(JSON.stringify({ id: String(700 + calls) }), { status: 201 });
    }) as unknown as typeof fetch;
    const run = () => executeHubspotAction(db, { source: 'crosssell', ids: [ids.ok!], params, userId, dryRunEnv: 'false', token: async () => 'tok', fetchImpl, sleep });
    const [a, b] = await Promise.all([run(), run()]);
    expect(calls).toBe(1);
    expect([a.counts.sent + b.counts.sent, a.counts.skipped + b.counts.skipped]).toEqual([1, 1]);
  });

  it('refuses a real run without a connected HubSpot', async () => {
    await expect(executeHubspotAction(db, { source: 'crosssell', ids: [ids.ok!], params: task, userId, dryRunEnv: 'false', token: async () => null })).rejects.toThrow(/pas connecté/);
  });
});
