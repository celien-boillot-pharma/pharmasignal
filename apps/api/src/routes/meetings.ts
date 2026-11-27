import { and, desc, eq, gte, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { connectors, credentials, decryptSecret, meetings, organizations, signals, suppressionEntries } from '@pg/db';
import { verifyCalendlySignature } from '@pg/connectors';
import { brevoConfigSchema } from '@pg/shared';
import type { Env } from '../env.js';
import { enqueueSync } from '../queue.js';
import { ALL } from './roles.js';

/**
 * « Rendez-vous » (ADR 0008): who booked which meeting, in near real time (Calendly read every 5 min,
 * or within seconds through the signed webhook, which only triggers that same read-only sync).
 */

const DAY = 86_400_000;

export type MeetingChannel = 'inbound_simulateur' | 'inbound_site' | 'outbound' | 'groupement' | 'direct';
export const CHANNEL_LABELS: Record<MeetingChannel, string> = {
  inbound_simulateur: 'Inbound — simulateur',
  inbound_site: 'Inbound — site',
  outbound: 'Outbound — lemlist',
  groupement: 'Campagne (UTM)',
  direct: 'Direct',
};

/**
 * CRM rule (CLAUDE.md §1): a lead coming from the simulator or the website stays inbound, even if it was also
 * in a lemlist sequence. Lookback 60 days before the booking.
 */
export function meetingChannel(f: { simulatorBefore: boolean; contactFormBefore: boolean; inLemlistSequence: boolean; utm: Record<string, string | null> }): MeetingChannel {
  if (f.simulatorBefore) return 'inbound_simulateur';
  if (f.contactFormBefore) return 'inbound_site';
  if (f.inLemlistSequence || /lemlist/i.test(f.utm.utm_source ?? '')) return 'outbound';
  if (f.utm.utm_campaign || f.utm.utm_source) return 'groupement';
  return 'direct';
}

const calendlyWebhook = (env: Env): FastifyPluginAsync => async (app) => {
  // The signature covers the exact raw body: keep it as a string in this (encapsulated) plugin only.
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
  app.post('/api/webhooks/calendly', { config: { auth: 'public', rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const raw = typeof req.body === 'string' ? req.body : '';
    const [cred] = await app.db.select().from(credentials).where(eq(credentials.key, 'calendly:webhookSigningKey'));
    if (!cred) return reply.code(503).send({ error: 'not_configured', message: 'Webhook Calendly non configuré.' });
    const header = req.headers['calendly-webhook-signature'];
    if (!verifyCalendlySignature(typeof header === 'string' ? header : undefined, raw, decryptSecret(cred, env.MASTER_KEY))) {
      return reply.code(401).send({ error: 'signature', message: 'Signature invalide.' });
    }
    let event = '';
    try {
      event = String((JSON.parse(raw) as { event?: unknown }).event ?? '');
    } catch {
      return reply.code(400).send({ error: 'body', message: 'JSON invalide.' });
    }
    if (!/^invitee(_no_show)?\./.test(event)) return { ok: true, ignored: event };
    const [row] = await app.db.select({ enabled: connectors.enabled }).from(connectors).where(eq(connectors.key, 'calendly'));
    if (!row?.enabled) return { ok: true, queued: false };
    // No payload is trusted or stored: the webhook only triggers the read-only sync (idempotent, deduplicated by pg-boss).
    const jobId = await enqueueSync(env.DATABASE_URL, 'calendly');
    req.log.info({ event, queued: !!jobId }, 'calendly webhook');
    return { ok: true, queued: true };
  });
};

export const meetingRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  await app.register(calendlyWebhook(env));

  async function enrich(rows: Array<typeof meetings.$inferSelect & { orgName: string | null; orgCity: string | null; orgFiness: string | null }>) {
    if (!rows.length) return [];
    const orgIds = [...new Set(rows.map((r) => r.organizationId).filter(Boolean) as string[])];
    const emails = [...new Set(rows.map((r) => r.inviteeEmail?.toLowerCase()).filter(Boolean) as string[])];
    const [brevo] = await app.db.select({ config: connectors.config }).from(connectors).where(eq(connectors.key, 'brevo'));
    const seqDays = brevoConfigSchema.parse(brevo?.config ?? {}).sequenceDays;
    const [sig, supp] = await Promise.all([
      orgIds.length
        ? app.db.select({ orgId: signals.organizationId, type: signals.signalTypeKey, at: signals.occurredAt }).from(signals).where(and(inArray(signals.organizationId, orgIds), inArray(signals.signalTypeKey, ['simulator_completed', 'contact_form'])))
        : Promise.resolve([]),
      app.db
        .select({ orgId: suppressionEntries.organizationId, email: suppressionEntries.email, list: suppressionEntries.listKey, addedAt: suppressionEntries.addedAt, expiresAt: suppressionEntries.expiresAt, removedAt: suppressionEntries.removedAt })
        .from(suppressionEntries)
        .where(
          and(
            inArray(suppressionEntries.listKey, ['sequence_simulateur', 'en_sequence']),
            or(orgIds.length ? inArray(suppressionEntries.organizationId, orgIds) : sql`false`, emails.length ? inArray(sql`lower(${suppressionEntries.email})`, emails) : sql`false`),
          ),
        ),
    ]);
    return rows.map((r) => {
      const booked = r.bookedAt.getTime();
      const email = r.inviteeEmail?.toLowerCase() ?? null;
      const mine = (x: { orgId: string | null; email: string | null }) => (r.organizationId && x.orgId === r.organizationId) || (email && x.email?.toLowerCase() === email);
      const before = (type: string) => sig.some((s) => s.orgId === r.organizationId && s.type === type && s.at.getTime() <= booked + 60_000 && s.at.getTime() >= booked - 60 * DAY);
      const seq = supp.filter((s) => s.list === 'sequence_simulateur' && mine(s));
      const duringSequence = seq.some((s) => s.expiresAt && booked < s.expiresAt.getTime() && booked >= s.expiresAt.getTime() - seqDays * DAY);
      const inLemlistSequence = supp.some((s) => s.list === 'en_sequence' && mine(s) && s.addedAt.getTime() <= booked && (!s.removedAt || s.removedAt.getTime() > booked));
      const channel = meetingChannel({ simulatorBefore: before('simulator_completed') || seq.length > 0, contactFormBefore: before('contact_form'), inLemlistSequence, utm: r.utm });
      return {
        id: r.id,
        eventName: r.eventName,
        hostName: r.hostName,
        startTime: r.startTime,
        endTime: r.endTime,
        status: r.status,
        noShow: r.noShow,
        rescheduled: r.rescheduled,
        inviteeName: r.inviteeName,
        inviteeEmail: r.inviteeEmail,
        inviteePhone: r.inviteePhone,
        pharmacyName: r.pharmacyName,
        bookedAt: r.bookedAt,
        canceledAt: r.canceledAt,
        canceledBy: r.canceledBy,
        organization: r.organizationId ? { id: r.organizationId, name: r.orgName, city: r.orgCity, finess: r.orgFiness } : null,
        channel,
        channelLabel: CHANNEL_LABELS[channel],
        duringSequence,
        utm: r.utm,
      };
    });
  }

  const baseSelect = () =>
    app.db
      .select({ m: meetings, orgName: organizations.name, orgCity: organizations.city, orgFiness: organizations.finessEt })
      .from(meetings)
      .leftJoin(organizations, eq(organizations.id, meetings.organizationId));
  const flat = (rows: Array<{ m: typeof meetings.$inferSelect; orgName: string | null; orgCity: string | null; orgFiness: string | null }>) =>
    rows.map((r) => ({ ...r.m, orgName: r.orgName, orgCity: r.orgCity, orgFiness: r.orgFiness }));

  app.get(
    '/api/meetings',
    {
      config: { auth: ALL },
      schema: {
        querystring: z.object({
          view: z.enum(['recent', 'upcoming', 'past', 'all']).default('recent'),
          status: z.enum(['all', 'active', 'canceled', 'no_show']).default('all'),
          q: z.string().trim().max(100).optional(),
          organizationId: z.string().uuid().optional(),
        }),
      },
    },
    async (req) => {
      const { view, status, q, organizationId } = req.query;
      const now = new Date();
      const parts: SQL[] = [];
      if (view === 'upcoming') parts.push(gte(meetings.startTime, now));
      if (view === 'past') parts.push(lt(meetings.startTime, now));
      if (status === 'active') parts.push(eq(meetings.status, 'active'));
      if (status === 'canceled') parts.push(eq(meetings.status, 'canceled'));
      if (status === 'no_show') parts.push(eq(meetings.noShow, true));
      if (organizationId) parts.push(eq(meetings.organizationId, organizationId));
      if (q) {
        const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
        parts.push(or(ilike(meetings.inviteeName, like), ilike(meetings.inviteeEmail, like), ilike(meetings.pharmacyName, like), ilike(organizations.name, like), ilike(organizations.city, like)) as SQL);
      }
      const order = view === 'upcoming' ? [meetings.startTime] : view === 'past' ? [desc(meetings.startTime)] : [desc(meetings.bookedAt)];
      const rows = await baseSelect()
        .where(parts.length ? and(...parts) : undefined)
        .orderBy(...order)
        .limit(500);
      const [conn] = await app.db.select({ enabled: connectors.enabled, lastSuccessAt: connectors.lastSuccessAt, lastError: connectors.lastError, lastTestOk: connectors.lastTestOk }).from(connectors).where(eq(connectors.key, 'calendly'));
      return { items: await enrich(flat(rows)), connector: conn ?? null, refreshedAt: now };
    },
  );

  app.get('/api/meetings/summary', { config: { auth: ALL } }, async () => {
    const now = Date.now();
    const at = (d: number) => new Date(now - d * DAY);
    const [c] = await app.db
      .select({
        booked24h: sql<number>`count(*) filter (where ${meetings.bookedAt} >= ${at(1)})::int`,
        booked7d: sql<number>`count(*) filter (where ${meetings.bookedAt} >= ${at(7)})::int`,
        upcoming7d: sql<number>`count(*) filter (where ${meetings.status} = 'active' and ${meetings.startTime} >= now() and ${meetings.startTime} < ${new Date(now + 7 * DAY)})::int`,
        canceled7d: sql<number>`count(*) filter (where ${meetings.status} = 'canceled' and not ${meetings.rescheduled} and ${meetings.canceledAt} >= ${at(7)})::int`,
        noShow30d: sql<number>`count(*) filter (where ${meetings.noShow} and ${meetings.startTime} >= ${at(30)})::int`,
        unmatched: sql<number>`count(*) filter (where ${meetings.organizationId} is null and ${meetings.bookedAt} >= ${at(30)})::int`,
      })
      .from(meetings);
    const latest = await baseSelect().where(isNull(meetings.canceledAt)).orderBy(desc(meetings.bookedAt)).limit(6);
    const [conn] = await app.db.select({ enabled: connectors.enabled, lastSuccessAt: connectors.lastSuccessAt }).from(connectors).where(eq(connectors.key, 'calendly'));
    return { counts: c, latest: await enrich(flat(latest)), connector: conn ?? null };
  });
};
