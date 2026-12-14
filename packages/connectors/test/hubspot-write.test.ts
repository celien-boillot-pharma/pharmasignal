import { describe, expect, it } from 'vitest';
import { createHubspotTasks, HubspotWriteRefused, listHubspotOwners, notePayload, type WriteResult } from '../src/hubspot-write.js';

const t = (ref: string) => ({ ref, contactId: '11', companyId: '22', subject: `s${ref}`, body: 'b', type: 'CALL' as const, priority: 'LOW' as const, dueAt: new Date('2026-12-10T08:00:00Z'), ownerId: '7' });
const noSleep = async () => undefined;
const json = (body: unknown, status = 201, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

describe('HubSpot write client (ADR 0020)', () => {
  it('refuses to write unless HUBSPOT_WRITE_DRY_RUN is explicitly false', async () => {
    for (const v of [undefined, 'true', 'yes'])
      await expect(createHubspotTasks('tok', [t('a')], v, { fetchImpl: (async () => new Response()) as unknown as typeof fetch })).rejects.toBeInstanceOf(HubspotWriteRefused);
  });

  it('links a note to the contact (202) and the company (190)', () => {
    expect(notePayload({ ref: 'x', contactId: '11', companyId: '22', body: 'hi', at: new Date(0), ownerId: null }).associations).toEqual([
      { to: { id: '11' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }] },
      { to: { id: '22' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 190 }] },
    ]);
  });

  it('creates one row per call, so every id belongs to the right row, and reports each outcome as it comes', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string, init: RequestInit) => {
      urls.push(u);
      const subject = (JSON.parse(String(init.body)) as { properties: { hs_task_subject: string } }).properties.hs_task_subject;
      return subject === 'sb' ? json({ message: 'Owner 7 not found' }, 400) : json({ id: `id-${subject}` });
    }) as unknown as typeof fetch;
    const seen: WriteResult[] = [];
    const r = await createHubspotTasks('tok', [t('a'), t('b'), t('c')], 'false', { fetchImpl, sleep: noSleep, onResult: (x) => void seen.push(x) });
    expect(urls).toEqual(Array(3).fill('https://api.hubapi.com/crm/v3/objects/tasks'));
    expect(r).toEqual([
      { ref: 'a', ok: true, id: 'id-sa' },
      { ref: 'b', ok: false, unknown: false, error: 'HubSpot 400 : Owner 7 not found' },
      { ref: 'c', ok: true, id: 'id-sc' },
    ]);
    expect(seen).toEqual(r);
  });

  it('retries a 429 (not processed) with a growing pause, then succeeds', async () => {
    let calls = 0;
    const pauses: number[] = [];
    const fetchImpl = (async () => (++calls < 3 ? json({ message: 'limit' }, 429) : json({ id: '9' }))) as unknown as typeof fetch;
    const r = await createHubspotTasks('tok', [t('a')], 'false', { fetchImpl, sleep: async (ms) => void pauses.push(ms) });
    expect(r[0]).toEqual({ ref: 'a', ok: true, id: '9' });
    expect(calls).toBe(3);
    expect(pauses[0]).toBeGreaterThanOrEqual(1000);
    expect(pauses[1]).toBeGreaterThanOrEqual(2000);
  });

  it('gives up after 3 retries on 429, as a clean failure (nothing created)', async () => {
    let calls = 0;
    const fetchImpl = (async () => (calls++, json({ message: 'limit' }, 429))) as unknown as typeof fetch;
    const r = await createHubspotTasks('tok', [t('a')], 'false', { fetchImpl, sleep: noSleep });
    expect(calls).toBe(4);
    expect(r[0]).toMatchObject({ ok: false, unknown: false, error: expect.stringMatching(/429/) });
  });

  it('never retries a timeout, a network error or a 5xx: the row may exist, so it is « unknown »', async () => {
    let calls = 0;
    const answers = [
      () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
      () => Promise.reject(new Error('ECONNRESET')),
      () => Promise.resolve(json({ message: 'oops' }, 502)),
    ];
    const fetchImpl = (async () => answers[calls++]!()) as unknown as typeof fetch;
    const r = await createHubspotTasks('tok', [t('a'), t('b'), t('c')], 'false', { fetchImpl, sleep: noSleep });
    expect(calls).toBe(3);
    for (const x of r) expect(x).toMatchObject({ ok: false, unknown: true, error: expect.stringMatching(/Vérifiez dans HubSpot/) });
    expect((r[0] as { error: string }).error).toMatch(/pas répondu à temps/);
  });

  it('counts a 201 with an unreadable body as created (never resent)', async () => {
    const fetchImpl = (async () => new Response('not json', { status: 201 })) as unknown as typeof fetch;
    expect((await createHubspotTasks('tok', [t('a')], 'false', { fetchImpl, sleep: noSleep }))[0]).toEqual({ ref: 'a', ok: true, id: null });
  });

  it('explains a missing scope when listing owners', async () => {
    const fetchImpl = (async () => json({ message: 'missing crm.objects.owners.read' }, 403)) as unknown as typeof fetch;
    await expect(listHubspotOwners('tok', fetchImpl)).rejects.toThrow(/Droit manquant.*owners\.read/);
  });
});
