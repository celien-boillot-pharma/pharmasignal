import { describe, expect, it } from 'vitest';
import { buildGroupements, GROUPEMENT_TABLES as T } from '../src/groupement-airtable.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10);
const pharma = (id: string, siren: string, g: string, extra: Record<string, unknown> = {}) => ({
  id,
  fields: {
    [T.pharmacies.f.name]: `Pharmacie ${id}`,
    [T.pharmacies.f.siren]: siren,
    [T.pharmacies.f.groupement]: [g],
    [T.pharmacies.f.statut]: { name: 'Donatrice' },
    [T.pharmacies.f.mobile]: '0600000000',
    ...extra,
  },
});
const don = (siren: string, g: string, ago: number, value: number) => ({
  id: `d${siren}${ago}`,
  fields: {
    [T.dons.f.siren]: siren,
    [T.dons.f.groupement]: [g],
    [T.dons.f.created]: `${daysAgo(ago)}T09:00:00.000Z`,
    [T.dons.f.value]: value,
  },
});

describe('groupement health — Airtable aggregation (pure)', () => {
  const out = buildGroupements(
    {
      groupements: [
        {
          id: 'recG',
          fields: {
            [T.groupements.f.name]: 'Groupement Test',
            [T.groupements.f.adherents]: 40,
            [T.groupements.f.remise]: 0.05,
          },
        },
        { id: 'recEmpty', fields: { [T.groupements.f.name]: 'Vide' } },
      ],
      contracts: [
        {
          id: 'k1',
          fields: {
            [T.contracts.f.groupement]: [{ id: 'recG', name: 'Groupement Test' }],
            [T.contracts.f.start]: '2024-12-01',
            [T.contracts.f.end]: '2025-11-30',
            [T.contracts.f.renewed]: 'Oui',
          },
        },
        {
          id: 'k2',
          fields: {
            [T.contracts.f.groupement]: [{ id: 'recG', name: 'Groupement Test' }],
            [T.contracts.f.start]: '2025-12-01',
            [T.contracts.f.end]: '2026-12-20',
            [T.contracts.f.renewed]: 'Non',
            [T.contracts.f.autoRenewal]: true,
            [T.contracts.f.rate]: 5,
          },
        },
      ],
      pharmacies: [
        pharma('recA', '111111111', 'recG'),
        pharma('recB', '222222222', 'recG', { [T.pharmacies.f.usageStatut]: { name: 'A contacter' } }),
        pharma('recC', '333333333', 'recG'),
        pharma('recD', '444444444', 'recG', { [T.pharmacies.f.statut]: { name: 'Vendue' } }),
      ],
      dons: [
        don('111111111', 'recG', 10, 1000),
        don('111111111', 'recG', 120, 500),
        don('222222222', 'recG', 300, 800),
        don('999999999', 'recX', 20, 100),
      ],
    },
    NOW,
  );
  const g = out.find((x) => x.airtableId === 'recG')!;

  it('counts our pharmacies by state, sold ones apart', () => {
    expect(g.metrics.pharmacies).toBe(3);
    expect(g.metrics.sold).toBe(1);
    expect([g.metrics.active90, g.metrics.dormant, g.metrics.neverDonated, g.metrics.aContacter]).toEqual([
      1, 1, 1, 1,
    ]);
    expect(g.pharmacies.map((p) => [p.airtableId, p.state])).toEqual([
      ['recA', 'active'],
      ['recB', 'endormie'],
      ['recC', 'jamais'],
    ]);
    expect(g.pharmacies[0]!.phone).toBe('0600000000');
  });

  it('computes the donation windows, the network trend, the latest contract and the remise', () => {
    expect([g.metrics.value90, g.metrics.valuePrev90, g.metrics.value12m]).toEqual([1000, 500, 2300]);
    expect(g.metrics.networkTrend).toBeCloseTo(1100 / 500 - 1);
    expect(g.metrics.contract).toMatchObject({
      start: '2025-12-01',
      end: '2026-12-20',
      renewed: false,
      autoRenewal: true,
      rate: 5,
    });
    expect(g.metrics.adherents).toBe(40);
    expect(g.metrics.remise).toBe(0.05);
    expect(out.find((x) => x.airtableId === 'recEmpty')!.metrics.pharmacies).toBe(0);
  });
});

describe('groupement health — placeholders', () => {
  it('skips « Non défini » and similar rows (pharmacies without a groupement)', () => {
    const out = buildGroupements(
      { groupements: ['Non défini', 'Aucun', 'Indépendant', 'Giropharm'].map((n, i) => ({ id: `g${i}`, fields: { [T.groupements.f.name]: n } })), contracts: [], pharmacies: [], dons: [] },
      NOW,
    );
    expect(out.map((g) => g.name)).toEqual(['Giropharm']);
  });
});
