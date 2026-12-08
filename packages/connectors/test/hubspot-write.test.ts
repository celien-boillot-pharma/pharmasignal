import { describe, expect, it } from 'vitest';
import { createHubspotTasks, HubspotWriteRefused, notePayload } from '../src/hubspot-write.js';

const t = (ref: string) => ({ ref, contactId: '11', companyId: '22', subject: 's', body: 'b', type: 'CALL' as const, priority: 'LOW' as const, dueAt: new Date('2026-12-10T08:00:00Z'), ownerId: '7' });

describe('HubSpot write client (ADR 0020)', () => {
  it('refuses to write unless HUBSPOT_WRITE_DRY_RUN is explicitly false', async () => {
    for (const v of [undefined, 'true', 'yes']) await expect(createHubspotTasks('tok', [t('a')], v, (async () => new Response()) as unknown as typeof fetch)).rejects.toBeInstanceOf(HubspotWriteRefused);
  });

  it('links a note to the contact (202) and the company (190)', () => {
    expect(notePayload({ ref: 'x', contactId: '11', companyId: '22', body: 'hi', at: new Date(0), ownerId: null }).associations).toEqual([
      { to: { id: '11' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }] },
      { to: { id: '22' }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 190 }] },
    ]);
  });

  it('sends 100 per call and never claims a row created without its id on a partial (207) answer', async () => {
    const sizes: number[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const n = (JSON.parse(String(init.body)) as { inputs: unknown[] }).inputs.length;
      sizes.push(n);
      return n === 100
        ? new Response(JSON.stringify({ results: Array.from({ length: 100 }, (_, i) => ({ id: String(i) })) }), { status: 201 })
        : new Response(JSON.stringify({ results: [{ id: 'x' }], errors: [{ message: 'Owner not found' }] }), { status: 207 });
    }) as unknown as typeof fetch;
    const r = await createHubspotTasks('tok', Array.from({ length: 102 }, (_, i) => t(String(i))), 'false', fetchImpl);
    expect(sizes).toEqual([100, 2]);
    expect(r.filter((x) => x.ok)).toHaveLength(100);
    const failed = r.filter((x) => !x.ok);
    expect(failed).toHaveLength(2);
    expect(failed[0]).toMatchObject({ ok: false });
    expect((failed[0] as { error: string }).error).toMatch(/partiellement.*Owner not found/);
  });
});
