import { and, desc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { campaignKey, lemlistCampaignStats, type LemlistCampaignStats } from '@pg/connectors';
import { connectorContext, connectors, growthMeetingRows, growthMeetings, growthViews, systemState } from '@pg/db';
import {
  attributeGrowth,
  DEFAULT_GROWTH_RULES,
  GROWTH_FAMILIES,
  growthFiltersSchema,
  growthRange,
  growthRulesSchema,
  growthStatus,
  type GrowthFamily,
  type GrowthRule,
} from '@pg/shared';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/**
 * Résultats growth (ADR 0018). Growth meetings come from HubSpot (« Apporteur RDV »), statuses from the Calendly
 * accounts, campaign volumes from lemlist. Everything here is read only towards the tools; the attribution rules,
 * manual corrections and saved views are stored in the platform (audited).
 */
const RULES_KEY = 'growth.rules';
/** lemlist campaign id → utm_campaign(s) of its Calendly link (names rarely match: set once in the page). */
const LEMLIST_MAP_KEY = 'growth.lemlistMap';
const lemlistMapSchema = z.record(z.string().max(60), z.array(z.string().max(100)).max(10));
const FAMILY_KEYS = GROWTH_FAMILIES.map((f) => f.key) as [GrowthFamily, ...GrowthFamily[]];
const overrideSchema = z.object({ family: z.enum(FAMILY_KEYS).optional(), detail: z.string().trim().min(1).max(80).optional(), call: z.boolean().optional() });

/** lemlist stats are slow to compute (one call per campaign): cached per period for 30 minutes. */
const lemlistCache = new Map<string, { at: number; data: LemlistCampaignStats[] }>();

export const growthRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  async function rules(): Promise<GrowthRule[]> {
    const [row] = await app.db.select().from(systemState).where(eq(systemState.key, RULES_KEY));
    const parsed = growthRulesSchema.safeParse(row?.value);
    return parsed.success && parsed.data.length ? parsed.data : DEFAULT_GROWTH_RULES;
  }

  async function rowsFor(from: Date, to: Date, dateMode: 'booked' | 'meeting', rs: GrowthRule[]) {
    const now = new Date();
    return (await growthMeetingRows(app.db, { from, to, dateMode })).map((r) => {
      const a = attributeGrowth(
        { canal: r.canal, utmSource: r.utm_source, utmMedium: r.utm_medium, utmCampaign: r.utm_campaign, utmContent: r.utm_content, plannedBy: r.planned_by, override: r.override as never },
        rs,
      );
      return {
        ...a,
        id: r.id,
        date: dateMode === 'meeting' && r.meeting_at ? r.meeting_at : r.booked_at,
        bookedAt: r.booked_at,
        meetingAt: r.meeting_at,
        segment: r.segment,
        status: growthStatus({ meetingAt: r.meeting_at, calStatus: r.cal_status, calNoShow: r.cal_no_show }, now),
        calendlyAccount: r.cal_source,
        campaign: r.utm_campaign,
        utm: { source: r.utm_source, medium: r.utm_medium, campaign: r.utm_campaign, content: r.utm_content, term: r.utm_term },
        canal: r.canal,
        plannedBy: r.planned_by,
        // Became a customer AFTER booking (a client who books again is not a conversion).
        customer: !!r.customer_at && Date.parse(r.customer_at) >= Date.parse(r.booked_at) - 86_400_000,
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || r.email || 'Contact sans nom',
        company: r.company_name,
        email: r.email,
        organizationId: r.organization_id,
        hubspotContactId: r.hubspot_contact_id,
      };
    });
  }

  app.get(
    '/api/growth/results',
    { config: { auth: ALL }, schema: { querystring: z.object({ period: growthFiltersSchema.shape.period, from: growthFiltersSchema.shape.from, to: growthFiltersSchema.shape.to, dateMode: growthFiltersSchema.shape.dateMode }) } },
    async (req) => {
      const range = growthRange(req.query, new Date());
      const rs = await rules();
      const [rows, previous, conns] = await Promise.all([
        rowsFor(range.from, range.to, req.query.dateMode, rs),
        rowsFor(range.prevFrom, range.prevTo, req.query.dateMode, rs),
        app.db
          .select({ key: connectors.key, enabled: connectors.enabled, lastSuccessAt: connectors.lastSuccessAt })
          .from(connectors)
          .where(or(eq(connectors.key, 'hubspot'), eq(connectors.key, 'lemlist'), eq(connectors.key, 'calendly'), eq(connectors.key, 'calendly_asso'))),
      ]);
      return {
        range: { from: range.from.toISOString(), to: range.to.toISOString(), prevFrom: range.prevFrom.toISOString(), prevTo: range.prevTo.toISOString() },
        rows,
        // Previous period: only what the comparison needs.
        previous: previous.map((r) => ({ id: r.id, family: r.family, segment: r.segment, status: r.status, campaign: r.campaign, call: r.call, detail: r.detail })),
        sources: Object.fromEntries(conns.map((c) => [c.key, { enabled: c.enabled, lastSuccessAt: c.lastSuccessAt }])),
      };
    },
  );

  app.get('/api/growth/rules', { config: { auth: ALL } }, async () => ({ rules: await rules(), defaults: DEFAULT_GROWTH_RULES }));

  app.put('/api/growth/rules', { config: { auth: EDITORS }, schema: { body: z.object({ rules: growthRulesSchema }) } }, async (req) => {
    const before = await rules();
    await app.db
      .insert(systemState)
      .values({ key: RULES_KEY, value: req.body.rules })
      .onConflictDoUpdate({ target: systemState.key, set: { value: req.body.rules, updatedAt: new Date() } });
    await app.audit(req, 'growth.rules', 'growth', null, before, req.body.rules);
    return { ok: true };
  });

  /** Manual correction of one meeting's attribution (null = back to the rules). */
  app.patch(
    '/api/growth/meetings/:id',
    { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ override: overrideSchema.nullable() }) } },
    async (req, reply) => {
      const [before] = await app.db.select({ override: growthMeetings.override }).from(growthMeetings).where(eq(growthMeetings.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'RDV introuvable.' });
      const value = req.body.override && Object.keys(req.body.override).length ? req.body.override : null;
      await app.db.update(growthMeetings).set({ override: value }).where(eq(growthMeetings.id, req.params.id));
      await app.audit(req, 'growth.override', 'growth_meeting', req.params.id, before.override, value);
      return { ok: true };
    },
  );

  // ─── lemlist: volumes per campaign over the period, joined to the growth meetings by utm_campaign ─────────────
  app.get(
    '/api/growth/lemlist',
    { config: { auth: ALL, rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { querystring: z.object({ period: growthFiltersSchema.shape.period, from: growthFiltersSchema.shape.from, to: growthFiltersSchema.shape.to }) } },
    async (req, reply) => {
      const range = growthRange(req.query, new Date());
      const cacheKey = `${range.from.toISOString()}|${range.to.toISOString()}`;
      let data = lemlistCache.get(cacheKey);
      if (!data || Date.now() - data.at > 30 * 60_000) {
        try {
          const ctx = await connectorContext(app.db, 'lemlist', env.MASTER_KEY);
          data = { at: Date.now(), data: await lemlistCampaignStats(ctx, range.from, range.to) };
          lemlistCache.set(cacheKey, data);
        } catch (e) {
          return reply.code(502).send({ error: 'lemlist', message: `Lecture lemlist impossible : ${(e as Error).message}` });
        }
      }
      const rows = await rowsFor(range.from, range.to, 'booked', await rules());
      const byCampaign = new Map<string, number>();
      for (const r of rows) if (r.campaign) byCampaign.set(campaignKey(r.campaign), (byCampaign.get(campaignKey(r.campaign)) ?? 0) + 1);
      const [m] = await app.db.select().from(systemState).where(eq(systemState.key, LEMLIST_MAP_KEY));
      const map = lemlistMapSchema.safeParse(m?.value).data ?? {};
      return {
        computedAt: new Date(data.at).toISOString(),
        // UTM campaigns seen in the period, to link lemlist campaigns to them.
        utmCampaigns: [...new Set(rows.map((r) => r.campaign).filter(Boolean) as string[])].sort(),
        campaigns: data.data.map((c) => {
          const linked = map[c.id] ?? [];
          const keys = linked.length ? linked.map(campaignKey) : [campaignKey(c.name)];
          return { ...c, linkedUtm: linked, growthMeetings: keys.reduce((n, k) => n + (byCampaign.get(k) ?? 0), 0) };
        }),
      };
    },
  );

  app.put('/api/growth/lemlist-map/:campaignId', { config: { auth: EDITORS }, schema: { params: z.object({ campaignId: z.string().max(60) }), body: z.object({ utm: z.array(z.string().max(100)).max(10) }) } }, async (req) => {
    const [m] = await app.db.select().from(systemState).where(eq(systemState.key, LEMLIST_MAP_KEY));
    const map = { ...(lemlistMapSchema.safeParse(m?.value).data ?? {}) };
    const before = map[req.params.campaignId] ?? [];
    if (req.body.utm.length) map[req.params.campaignId] = req.body.utm;
    else delete map[req.params.campaignId];
    await app.db.insert(systemState).values({ key: LEMLIST_MAP_KEY, value: map }).onConflictDoUpdate({ target: systemState.key, set: { value: map, updatedAt: new Date() } });
    await app.audit(req, 'growth.lemlist_map', 'growth', req.params.campaignId, before, req.body.utm);
    return { ok: true };
  });

  // ─── Saved views: own + shared; only the owner (or an admin) changes or deletes a view ──────────────────────────
  const viewBody = z.object({ name: z.string().trim().min(1).max(80), shared: z.boolean().default(false), isDefault: z.boolean().default(false), filters: growthFiltersSchema });

  app.get('/api/growth/views', { config: { auth: ALL } }, async (req) =>
    app.db
      .select()
      .from(growthViews)
      .where(or(eq(growthViews.ownerId, req.user!.id), eq(growthViews.shared, true)))
      .orderBy(desc(growthViews.isDefault), growthViews.name),
  );

  app.post('/api/growth/views', { config: { auth: ALL }, schema: { body: viewBody } }, async (req) => {
    if (req.body.isDefault) await app.db.update(growthViews).set({ isDefault: false }).where(eq(growthViews.ownerId, req.user!.id));
    const [v] = await app.db.insert(growthViews).values({ ...req.body, ownerId: req.user!.id }).returning();
    await app.audit(req, 'growth.view.create', 'growth_view', v!.id, null, { name: v!.name, shared: v!.shared });
    return v;
  });

  app.patch(
    '/api/growth/views/:id',
    { config: { auth: ALL }, schema: { params: z.object({ id: z.string().uuid() }), body: viewBody.partial() } },
    async (req, reply) => {
      const [v] = await app.db.select().from(growthViews).where(eq(growthViews.id, req.params.id));
      if (!v) return reply.code(404).send({ error: 'not_found', message: 'Vue introuvable.' });
      if (v.ownerId !== req.user!.id && req.user!.role !== 'admin') return reply.code(403).send({ error: 'forbidden', message: 'Seul l’auteur de la vue peut la modifier.' });
      if (req.body.isDefault) await app.db.update(growthViews).set({ isDefault: false }).where(and(eq(growthViews.ownerId, v.ownerId)));
      const [after] = await app.db.update(growthViews).set({ ...req.body, updatedAt: new Date() }).where(eq(growthViews.id, v.id)).returning();
      await app.audit(req, 'growth.view.update', 'growth_view', v.id, { name: v.name }, { name: after!.name, shared: after!.shared });
      return after;
    },
  );

  app.delete('/api/growth/views/:id', { config: { auth: ALL }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [v] = await app.db.select().from(growthViews).where(eq(growthViews.id, req.params.id));
    if (!v) return reply.code(404).send({ error: 'not_found', message: 'Vue introuvable.' });
    if (v.ownerId !== req.user!.id && req.user!.role !== 'admin') return reply.code(403).send({ error: 'forbidden', message: 'Seul l’auteur de la vue peut la supprimer.' });
    await app.db.delete(growthViews).where(inArray(growthViews.id, [v.id]));
    await app.audit(req, 'growth.view.delete', 'growth_view', v.id, { name: v.name }, null);
    return { ok: true };
  });
};
