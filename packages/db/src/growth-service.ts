import { and, eq, inArray, isNotNull, isNull, like, notInArray, sql } from 'drizzle-orm';
import type { GrowthMeetingFact } from '@pg/connectors';
import type { Db } from './index.js';
import { growthMeetings, organizations } from './schema.js';

/**
 * Growth meetings (ADR 0018). HubSpot is the source of truth (its workflows fill « Apporteur RDV », segment, date
 * and Calendly UTMs): each sync upserts by contact and hides the rows HubSpot no longer flags. The manual
 * attribution override survives syncs. Nothing is written to HubSpot.
 */
export async function storeGrowthMeetings(db: Db, facts: GrowthMeetingFact[], now = new Date(), removalScope?: string): Promise<{ upserted: number; removed: number }> {
  const companyIds = [...new Set(facts.map((f) => f.hubspotCompanyId).filter(Boolean) as string[])];
  const orgByCompany = new Map<string, string>();
  for (let i = 0; i < companyIds.length; i += 2000) {
    for (const r of await db
      .select({ id: organizations.id, hs: organizations.hubspotCompanyId })
      .from(organizations)
      .where(and(inArray(organizations.hubspotCompanyId, companyIds.slice(i, i + 2000)), isNull(organizations.deletedAt), eq(organizations.isDemo, false))))
      if (r.hs && !orgByCompany.has(r.hs)) orgByCompany.set(r.hs, r.id);
  }
  for (const f of facts) {
    const row = {
      hubspotContactId: f.hubspotContactId,
      email: f.email,
      firstName: f.firstName,
      lastName: f.lastName,
      companyName: f.companyName,
      hubspotCompanyId: f.hubspotCompanyId,
      organizationId: f.hubspotCompanyId ? (orgByCompany.get(f.hubspotCompanyId) ?? null) : null,
      apporteur: f.apporteur,
      segment: f.segment,
      bookedAt: new Date(f.bookedAt),
      canal: f.canal,
      utmSource: f.utmSource,
      utmMedium: f.utmMedium,
      utmCampaign: f.utmCampaign,
      utmContent: f.utmContent,
      utmTerm: f.utmTerm,
      plannedBy: f.plannedBy,
      customerAt: f.customerAt ? new Date(f.customerAt) : null,
      syncedAt: now,
      removedAt: null,
    };
    await db.insert(growthMeetings).values(row).onConflictDoUpdate({ target: growthMeetings.hubspotContactId, set: { ...row, updatedAt: now } });
  }
  const ids = facts.map((f) => f.hubspotContactId);
  const scope = removalScope ? like(growthMeetings.hubspotContactId, `${removalScope}%`) : undefined;
  const removed = await db
    .update(growthMeetings)
    .set({ removedAt: now })
    .where(and(isNull(growthMeetings.removedAt), ids.length ? notInArray(growthMeetings.hubspotContactId, ids) : sql`true`, scope))
    .returning({ id: growthMeetings.id });
  return { upserted: facts.length, removed: removed.length };
}

/** Rows of a period, with the matching Calendly booking (status, real meeting date) joined by email. */
export async function growthMeetingRows(db: Db, opts: { from: Date; to: Date; dateMode: 'booked' | 'meeting' }) {
  // Calendly: the invitee booking (any Calendly account) created closest to the HubSpot booking date (± 3 days).
  const dateCol = opts.dateMode === 'meeting' ? sql`coalesce(m.start_time, g.booked_at)` : sql`g.booked_at`;
  const res = await db.execute<{
    id: string; hubspot_contact_id: string; email: string | null; first_name: string | null; last_name: string | null; company_name: string | null;
    organization_id: string | null; segment: 'pharmacie' | 'association' | null; booked_at: string; canal: string | null; utm_source: string | null;
    utm_medium: string | null; utm_campaign: string | null; utm_content: string | null; utm_term: string | null; planned_by: string | null;
    customer_at: string | null; override: unknown; meeting_at: string | null; cal_status: string | null; cal_no_show: boolean | null; cal_source: string | null;
  }>(sql`
    select g.id, g.hubspot_contact_id, g.email, g.first_name, g.last_name, g.company_name, g.organization_id, g.segment,
      g.booked_at::text, g.canal, g.utm_source, g.utm_medium, g.utm_campaign, g.utm_content, g.utm_term, g.planned_by,
      g.customer_at::text, g.override, m.start_time::text as meeting_at, m.status as cal_status, m.no_show as cal_no_show, m.source as cal_source
    from growth_meetings g
    left join lateral (
      select start_time, status, no_show, source from meetings
      where source like 'calendly%' and g.email is not null and lower(invitee_email) = g.email
        and booked_at between g.booked_at - interval '3 days' and g.booked_at + interval '3 days'
      order by abs(extract(epoch from booked_at - g.booked_at)) limit 1
    ) m on true
    where g.removed_at is null and ${dateCol} >= ${opts.from.toISOString()}::timestamptz and ${dateCol} < ${opts.to.toISOString()}::timestamptz
    order by g.booked_at desc`);
  return res.rows;
}

export const growthMeetingCount = async (db: Db) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(growthMeetings).where(and(isNull(growthMeetings.removedAt), isNotNull(growthMeetings.bookedAt))))[0]?.n ?? 0;
