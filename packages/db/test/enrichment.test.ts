import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import type { OrgUpsert, SyncOutput } from '@pg/connectors';
import {
  applySyncOutput, claimEnrichments, connectors, contacts, createDb, credentials, encryptSecret, enrichments, ensureCatalogConnectors, llmCalls,
  organizations, pushBatches, pushItems, regenerateHook, requestEnrichment, runEnrichment, setFactKept, type Db,
} from '../src/index.js';

const MASTER = process.env.MASTER_KEY ?? '';
const hasDb = !!process.env.DATABASE_URL && !!MASTER;
const STAMP = String(Date.now()).slice(-6);
const SRC = `test_enr_${STAMP}`;
const FIN = `E${STAMP}01`;
const org: OrgUpsert = {
  finessEt: FIN, finessEj: null, siret: null, siren: null, name: 'PHARMACIE DU CENTRE TEST', legalName: null, addressLine: '1 rue Test', postalCode: '69001', city: 'LYON',
  inseeCode: '69381', department: '69', lat: null, lng: null, phone: null, status: 'active', openedAt: null, closedAt: null, category: '620',
};
const out = (p: Partial<SyncOutput>): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [], ...p });

/** Fake Claude API: research (1 search) → extraction (1 sourced + 1 invented fact) → writing. */
function fakeClaude() {
  const msg = (content: unknown[], usage: Record<string, unknown>) => ({ id: `m${Math.random()}`, type: 'message', role: 'assistant', model: 'x', content, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, ...usage } });
  return (async (_u: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { tools?: unknown[]; system?: string };
    let reply;
    if (body.tools) {
      reply = msg([
        { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
        { type: 'web_search_tool_result', tool_use_id: 's1', caller: { type: 'direct' }, content: [{ type: 'web_search_result', url: 'https://presse.test/reprise', title: 'Reprise', encrypted_content: 'x', page_age: null }] },
        { type: 'text', text: 'Reprise récente — https://presse.test/reprise' },
      ], { input_tokens: 5000, output_tokens: 400, server_tool_use: { web_search_requests: 1, web_fetch_requests: 0 } });
    } else if (String(body.system).includes('rapport de veille')) {
      reply = msg([{ type: 'text', text: JSON.stringify({ facts: [{ text: 'Officine reprise récemment.', url: 'https://presse.test/reprise', kind: 'reprise', confidence: 0.9 }, { text: 'Inventé.', url: 'https://nulle-part.test', kind: 'autre', confidence: 0.9 }], website: null }) }], { input_tokens: 700, output_tokens: 120 });
    } else {
      reply = msg([{ type: 'text', text: JSON.stringify({ icebreaker: 'Félicitations pour la reprise de votre officine.', accroche: 'Une reprise est le bon moment pour faire le point sur les stocks hérités.' }) }], { input_tokens: 400, output_tokens: 60 });
    }
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

describe.skipIf(!hasDb)('enrichment orchestration (integration, local dev DB, fake Claude API)', () => {
  let db: Db;
  let pool: { end: () => Promise<void> };
  let orgId = '';
  let batchId = '';
  let preexistingKey = false;
  let before: { lastTestOk: boolean | null; config: unknown } | undefined;
  beforeAll(async () => {
    ({ db, pool } = createDb());
    await ensureCatalogConnectors(db);
    preexistingKey = (await db.select().from(credentials).where(eq(credentials.key, 'anthropic:apiKey'))).length > 0;
    [before] = await db.select({ lastTestOk: connectors.lastTestOk, config: connectors.config }).from(connectors).where(eq(connectors.key, 'anthropic'));
    if (!preexistingKey) await db.insert(credentials).values({ key: 'anthropic:apiKey', ...encryptSecret('sk-test-fake', MASTER, 'k1') });
    await db.update(connectors).set({ lastTestOk: true, config: { monthlyBudgetEur: 1000 } }).where(eq(connectors.key, 'anthropic'));
    await applySyncOutput(db, SRC, out({ organizations: [org] }));
    [{ id: orgId }] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.finessEt, FIN)) as [{ id: string }];
    const [c] = await db.insert(contacts).values({ organizationId: orgId, firstName: 'Claire', lastName: 'Martin', role: 'titulaire', email: `c-${STAMP}@pharma.test`, emailStatus: 'valid', isDecisionMaker: true }).returning();
    const [b] = await db.insert(pushBatches).values({ lemlistCampaignId: 'cam_mock_generic', status: 'pending_review', dryRun: true }).returning();
    batchId = b!.id;
    await db.insert(pushItems).values({ batchId, contactId: c!.id, variables: { icebreaker: 'modèle', accroche: 'modèle', firstName: 'Claire' } });
  });
  afterAll(async () => {
    const ids = (await db.select({ id: enrichments.id }).from(enrichments).where(eq(enrichments.organizationId, orgId))).map((r) => r.id);
    if (ids.length) await db.delete(llmCalls).where(inArray(llmCalls.entityId, ids));
    await db.delete(enrichments).where(eq(enrichments.organizationId, orgId));
    await db.delete(pushItems).where(eq(pushItems.batchId, batchId));
    await db.delete(pushBatches).where(eq(pushBatches.id, batchId));
    await db.delete(contacts).where(eq(contacts.organizationId, orgId));
    await db.execute(sql`delete from field_provenance where entity_id = ${orgId}`);
    await db.delete(organizations).where(eq(organizations.id, orgId));
    if (!preexistingKey) await db.delete(credentials).where(eq(credentials.key, 'anthropic:apiKey'));
    if (before) await db.update(connectors).set({ lastTestOk: before.lastTestOk, config: before.config as Record<string, unknown> }).where(eq(connectors.key, 'anthropic'));
    await pool.end();
  });

  it('queues, runs, keeps only sourced facts, logs the cost and updates the batch « à valider »', async () => {
    const req = await requestEnrichment(db, orgId, { trigger: 'manual', cacheDays: 90 });
    expect(req.reused).toBe(false);
    expect((await requestEnrichment(db, orgId, { trigger: 'manual', cacheDays: 90 })).reused).toBe(true); // already queued
    const claimed = await claimEnrichments(db, 50);
    expect(claimed).toContain(req.id);
    const r = await runEnrichment(db, req.id, { masterKey: MASTER, fetch: fakeClaude() });
    expect(r.status).toBe('done');
    expect(r.costUsd).toBeGreaterThan(0);
    const [e] = await db.select().from(enrichments).where(eq(enrichments.id, req.id));
    expect(e?.facts).toHaveLength(1);
    expect(e?.droppedUnsourced).toBe(1);
    expect(e?.hook?.icebreaker).toContain('reprise');
    const calls = await db.select().from(llmCalls).where(eq(llmCalls.entityId, req.id));
    expect(calls.map((c) => c.purpose).sort()).toEqual(['enrich_extract', 'enrich_research', 'enrich_write']);
    const [item] = await db.select().from(pushItems).where(eq(pushItems.batchId, batchId));
    expect((item?.variables as Record<string, string>).icebreaker).toContain('reprise');
    // Cache: a new request within 90 days reuses the result.
    expect((await requestEnrichment(db, orgId, { trigger: 'manual', cacheDays: 90 })).reused).toBe(true);
  });

  it('refuses to write an accroche without kept facts, and regenerates from kept facts', async () => {
    const [e] = await db.select().from(enrichments).where(eq(enrichments.organizationId, orgId));
    await setFactKept(db, e!.id, 'f0', false);
    await expect(regenerateHook(db, e!.id, { masterKey: MASTER, fetch: fakeClaude() })).rejects.toThrow(/au moins un fait/);
    await setFactKept(db, e!.id, 'f0', true);
    const r = await regenerateHook(db, e!.id, { masterKey: MASTER, fetch: fakeClaude() });
    expect(r.applied).toBe(1);
  });

  it('skips a run when the monthly budget is reached', async () => {
    await db.update(connectors).set({ config: { monthlyBudgetEur: 0 } }).where(eq(connectors.key, 'anthropic'));
    const req = await requestEnrichment(db, orgId, { trigger: 'manual', cacheDays: 90, force: true });
    const r = await runEnrichment(db, req.id, { masterKey: MASTER, fetch: fakeClaude() });
    expect(r.status).toBe('skipped_budget');
  });
});
