import { sql } from 'drizzle-orm';
import type { Db } from './index.js';
import { systemState } from './schema.js';
import { getActiveConfig } from './scoring-service.js';

/**
 * « Partenaires à proximité » (ADR 0012). A partner is a Pharmagreen client: `customer_status = 'client'` or an
 * active entry in the `clients_actifs` blacklist (HubSpot / Airtable). For every pharmacy we store how many partners
 * are within the configured radius (great-circle distance on FINESS coordinates), the nearest one's city and
 * distance, and how many partners share its department (fallback when coordinates are missing).
 * Demo rows and real rows never mix: a real pharmacy only counts real clients (fictitious clients would fake the network).
 *
 * When a NEW partner (a pharmacy that became a client since the previous computation) is within the radius of a
 * pharmacy, a `nearby_partner_added` signal is created (dedup per pharmacy × partner). The very first computation, a
 * radius change and a bulk arrival (> BULK_IMPORT_PARTNERS new partners at once, e.g. the first CRM import) create no
 * signal, otherwise the whole market would light up at once. Partner names are never written into the evidence: the evidence can end up in
 * a prospecting email, and a client's name is not ours to share. Only the city and the distance are.
 */

export const NEARBY_PARTNER_SIGNAL = 'nearby_partner_added';
/** More new partners than this in one cycle = an import (first HubSpot / Airtable sync), not news: no signal. */
export const BULK_IMPORT_PARTNERS = 10;

export interface ProximityReport {
  partners: number;
  pharmaciesWithPartners: number;
  signalsCreated: number;
  radiusKm: number;
  newPartners: number;
  /** True when the new partners were treated as an import (silent snapshot). */
  bulkImport: boolean;
}

export async function refreshPartnerProximity(db: Db, now = new Date()): Promise<ProximityReport> {
  const config = await getActiveConfig(db);
  const radiusKm = config.fit.nearbyPartners.radiusKm;

  // Shared CTEs: partners, then for each geolocated pharmacy the partners within the radius (bounding box first).
  const cte = sql`
    partners as materialized (
      select o.id, o.lat, o.lng, o.city, o.department, o.is_demo
      from organizations o
      where o.deleted_at is null and o.status <> 'closed'
        and (o.customer_status = 'client' or exists (
          select 1 from suppression_entries s
          where s.organization_id = o.id and s.list_key = 'clients_actifs' and s.removed_at is null
            and (s.expires_at is null or s.expires_at > ${now})))
    ),
    pairs as (
      select p.id as org_id, c.id as partner_id, c.city, c.d
      from organizations p
      join lateral (
        select c.id, c.city,
          2 * 6371 * asin(sqrt(power(sin(radians(c.lat - p.lat) / 2), 2)
            + cos(radians(p.lat)) * cos(radians(c.lat)) * power(sin(radians(c.lng - p.lng) / 2), 2))) as d
        from partners c
        where c.id <> p.id and c.is_demo = p.is_demo and c.lat is not null and c.lng is not null
          and c.lat between p.lat - ${radiusKm / 111.0} and p.lat + ${radiusKm / 111.0}
          and c.lng between p.lng - ${radiusKm} / (111.0 * greatest(cos(radians(p.lat)), 0.1))
                        and p.lng + ${radiusKm} / (111.0 * greatest(cos(radians(p.lat)), 0.1))
      ) c on c.d <= ${radiusKm}
      where p.deleted_at is null and p.lat is not null and p.lng is not null
    ),
    near as (
      select org_id, array_agg(partner_id order by d) as ids, count(*)::int as n, min(d) as km,
             (array_agg(city order by d))[1] as city
      from pairs group by org_id
    ),
    dept as (select department, is_demo, count(*)::int as n from partners where department is not null group by department, is_demo)`;

  return db.transaction(async (tx) => {
    // A radius change is not news: the first computation with a new radius only takes a snapshot, like the very first.
    // Only partners that became clients since the previous computation are news. The first computation, a radius
    // change or a bulk arrival (first import of the CRM) only take a snapshot.
    const [state] = await tx.select().from(systemState).where(sql`${systemState.key} = 'proximity'`);
    const prev = (state?.value ?? {}) as { radiusKm?: number; partnerIds?: string[] };
    const current = (await tx.execute<{ id: string }>(sql`with ${cte} select id from partners`)).rows.map((r) => r.id);
    const known = new Set(prev.partnerIds ?? []);
    const newIds = prev.partnerIds ? current.filter((id) => !known.has(id)) : [];
    const bulkImport = newIds.length > BULK_IMPORT_PARTNERS;
    const emit = prev.radiusKm === radiusKm && newIds.length > 0 && !bulkImport;
    const value = { radiusKm, partnerIds: current };
    await tx
      .insert(systemState)
      .values({ key: 'proximity', value })
      .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt: now } });

    // 1. Signals for new partners within the radius of a pharmacy (one per pharmacy × partner).
    const inserted = !emit ? { rowCount: 0 } : await tx.execute(sql`
      with ${cte}
      insert into signals (organization_id, signal_type_key, occurred_at, source, evidence, dedup_key)
      select o.id, ${NEARBY_PARTNER_SIGNAL}, ${now}, 'internal',
        jsonb_build_object(
          'value', pr.city,
          'excerpt', 'Une pharmacie partenaire de Pharmagreen à ' || coalesce(pr.city, '?') || ' (' || round(pr.d::numeric, 0) || ' km) — '
            || n.n || ' partenaire(s) à moins de ' || ${radiusKm} || ' km'),
        'nearby_partner:' || o.id || ':' || pr.partner_id
      from near n
      join organizations o on o.id = n.org_id
      join pairs pr on pr.org_id = n.org_id
      where o.nearby_computed_at is not null
        and o.customer_status <> 'client'
        and pr.partner_id = any(${`{${newIds.join(',')}}`}::uuid[])
        and not (pr.partner_id = any(coalesce(o.nearby_partner_ids, '{}'::uuid[])))
      on conflict (dedup_key) do nothing
      returning id`);

    // 2. Store the snapshot on every pharmacy (0 when none).
    await tx.execute(sql`
      with ${cte}
      update organizations o set
        nearby_partners_count = coalesce(n.n, case when o.lat is null then null else 0 end),
        nearby_partner_ids = coalesce(n.ids, '{}'::uuid[]),
        nearest_partner_km = round(n.km::numeric, 1)::double precision,
        nearest_partner_city = n.city,
        department_partners_count = coalesce(d.n, 0),
        nearby_computed_at = ${now}
      from organizations o2
      left join near n on n.org_id = o2.id
      left join dept d on d.department = o2.department and d.is_demo = o2.is_demo
      where o.id = o2.id and o.deleted_at is null`);

    const [stats] = (
      await tx.execute<{ partners: number; with_partners: number }>(sql`
        select (select count(*)::int from organizations where deleted_at is null and (customer_status = 'client' or id in (
                  select organization_id from suppression_entries where list_key = 'clients_actifs' and removed_at is null and organization_id is not null))) as partners,
               (select count(*)::int from organizations where deleted_at is null and nearby_partners_count > 0) as with_partners`)
    ).rows;
    return { partners: stats?.partners ?? 0, pharmaciesWithPartners: stats?.with_partners ?? 0, signalsCreated: inserted.rowCount ?? 0, radiusKm, newPartners: newIds.length, bulkImport };
  });
}
