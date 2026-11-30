import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { activeSuppression, contacts, getActiveConfig, identityMatches, meetings, organizations, pushBatches, pushItems, scores, signals, suppressionEntries } from '@pg/db';
import { ALL } from './roles.js';

const DAY = 86_400_000;

export const insightRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/api/dashboard', { config: { auth: ALL } }, async () => {
    const config = await getActiveConfig(app.db);
    const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
    const now = Date.now();

    // « À traiter » = hot, no active blacklist, not already in a batch being reviewed / sent.
    const notHandled = sql`not exists (select 1 from ${suppressionEntries} where ${suppressionEntries.organizationId} = ${organizations.id} and ${activeSuppression})
      and not exists (select 1 from ${pushItems} pi join ${pushBatches} pb on pb.id = pi.batch_id join ${contacts} c on c.id = pi.contact_id
        where c.organization_id = ${organizations.id} and pb.status in ('pending_review', 'approved', 'pushing') and not pi.excluded)`;
    const hotWhere = and(eq(scores.temperature, 'hot'), eq(scores.excluded, false), isNull(organizations.deletedAt), sql`${organizations.status} <> 'closed'`, notHandled);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [temps, newSignals, coverage, bins, points, feed, byType, pending, hotList, [hotCount], [identity], [seqEnded], [meetingsToday]] = await Promise.all([
      app.db
        .select({ temperature: scores.temperature, n: sql<number>`count(*)::int` })
        .from(scores)
        .where(eq(scores.excluded, false))
        .groupBy(scores.temperature),
      app.db
        .select({
          d1: sql<number>`count(*) filter (where ${signals.detectedAt} >= ${new Date(now - DAY)})::int`,
          d7: sql<number>`count(*) filter (where ${signals.detectedAt} >= ${new Date(now - 7 * DAY)})::int`,
        })
        .from(signals),
      app.db
        .select({
          orgs: sql<number>`count(distinct ${organizations.id})::int`,
          withTitulaire: sql<number>`count(distinct ${organizations.id}) filter (where ${contacts.isDecisionMaker})::int`,
          withValidEmail: sql<number>`count(distinct ${organizations.id}) filter (where ${contacts.isDecisionMaker} and ${contacts.emailStatus} = 'valid')::int`,
          withLinkedin: sql<number>`count(distinct ${organizations.id}) filter (where ${contacts.isDecisionMaker} and ${contacts.linkedinUrl} is not null)::int`,
        })
        .from(organizations)
        .leftJoin(contacts, and(eq(contacts.organizationId, organizations.id), isNull(contacts.deletedAt)))
        .where(isNull(organizations.deletedAt)),
      // Matrix: 10×10 density computed in SQL (was 20k points / 2.4 MB) + the hot and warm accounts as clickable dots.
      app.db
        .select({
          f: sql<number>`least(floor(${scores.fit} / 10), 9)::int`,
          i: sql<number>`least(floor(greatest(${scores.intent}, 0) / 10), 9)::int`,
          n: sql<number>`count(*)::int`,
        })
        .from(scores)
        .where(eq(scores.excluded, false))
        .groupBy(sql`1`, sql`2`),
      app.db
        .select({ id: scores.organizationId, fit: scores.fit, intent: scores.intent, temperature: scores.temperature, name: organizations.name })
        .from(scores)
        .innerJoin(organizations, eq(organizations.id, scores.organizationId))
        .where(and(eq(scores.excluded, false), sql`${scores.temperature} in ('hot', 'warm')`))
        .orderBy(desc(scores.total))
        .limit(400),
      app.db
        .select({
          id: signals.id,
          typeKey: signals.signalTypeKey,
          occurredAt: signals.occurredAt,
          source: signals.source,
          organizationId: signals.organizationId,
          organizationName: organizations.name,
          city: organizations.city,
        })
        .from(signals)
        .innerJoin(organizations, eq(organizations.id, signals.organizationId))
        .orderBy(desc(signals.occurredAt))
        .limit(25),
      app.db
        .select({ typeKey: signals.signalTypeKey, n: sql<number>`count(*)::int` })
        .from(signals)
        .where(gte(signals.occurredAt, new Date(now - 30 * DAY)))
        .groupBy(signals.signalTypeKey)
        .orderBy(desc(sql`count(*)`)),
      app.db.select({ n: sql<number>`count(*)::int` }).from(pushBatches).where(eq(pushBatches.status, 'pending_review')),
      app.db
        .select({ id: organizations.id, name: organizations.name, city: organizations.city, department: organizations.department, total: scores.total, fit: scores.fit, intent: scores.intent, topSignalKey: scores.topSignalKey, topSignalAt: scores.topSignalAt, hardTriggers: scores.hardTriggers })
        .from(scores)
        .innerJoin(organizations, eq(organizations.id, scores.organizationId))
        .where(hotWhere)
        .orderBy(desc(scores.total))
        .limit(8),
      app.db.select({ n: sql<number>`count(*)::int` }).from(scores).innerJoin(organizations, eq(organizations.id, scores.organizationId)).where(hotWhere),
      app.db.select({ n: sql<number>`count(*)::int` }).from(identityMatches).where(eq(identityMatches.status, 'pending')),
      app.db
        .select({ n: sql<number>`count(distinct ${signals.organizationId})::int` })
        .from(signals)
        .where(and(eq(signals.signalTypeKey, 'simulator_sequence_ended'), gte(signals.occurredAt, new Date(now - 14 * DAY)))),
      app.db.select({ n: sql<number>`count(*)::int` }).from(meetings).where(and(eq(meetings.status, 'active'), gte(meetings.startTime, startOfDay), sql`${meetings.startTime} < ${new Date(startOfDay.getTime() + DAY)}`)),
    ]);

    return {
      temperatures: Object.fromEntries(temps.map((t) => [t.temperature, t.n])) as Record<'hot' | 'warm' | 'cold', number>,
      newSignals: newSignals[0] ?? { d1: 0, d7: 0 },
      coverage: coverage[0] ?? { orgs: 0, withTitulaire: 0, withValidEmail: 0, withLinkedin: 0 },
      pendingPushes: pending[0]?.n ?? 0,
      matrix: { bins, points },
      today: {
        hotToHandle: hotCount?.n ?? 0,
        pendingPushes: pending[0]?.n ?? 0,
        identityPending: identity?.n ?? 0,
        sequenceEnded: seqEnded?.n ?? 0,
        meetingsToday: meetingsToday?.n ?? 0,
      },
      hotList: hotList.map((h) => ({
        ...h,
        hardTriggers: undefined,
        topSignalLabel: h.topSignalKey ? (labels.get(h.topSignalKey) ?? h.topSignalKey) : null,
        hardTrigger: (h.hardTriggers ?? []).some((t) => t.applied && new Date(t.expiresAt).getTime() > now),
      })),
      feed: feed.map((f) => ({ ...f, label: labels.get(f.typeKey) ?? f.typeKey })),
      signalsByType: byType.map((b) => ({ ...b, label: labels.get(b.typeKey) ?? b.typeKey })),
      configVersion: config.version,
    };
  });

  app.get(
    '/api/signals',
    {
      config: { auth: ALL },
      schema: {
        querystring: z.object({
          type: z.string().regex(/^[a-z0-9_]+$/).optional(),
          source: z.string().regex(/^[a-z0-9_]+$/).optional(),
          review: z.enum(['auto', 'pending', 'accepted', 'rejected']).optional(),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(10).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { type, source, review, page, pageSize } = req.query;
      const config = await getActiveConfig(app.db);
      const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
      const filter = and(
        type ? eq(signals.signalTypeKey, type) : undefined,
        source ? eq(signals.source, source) : undefined,
        review ? eq(signals.reviewStatus, review) : undefined,
        isNull(organizations.deletedAt), // masked (deleted) pharmacies, e.g. hidden demo data, leave the feed
      );
      const [rows, [count], sources] = await Promise.all([
        app.db
          .select({
            id: signals.id,
            typeKey: signals.signalTypeKey,
            occurredAt: signals.occurredAt,
            detectedAt: signals.detectedAt,
            source: signals.source,
            confidence: signals.confidence,
            reviewStatus: signals.reviewStatus,
            evidence: signals.evidence,
            organizationId: signals.organizationId,
            organizationName: organizations.name,
            city: organizations.city,
            department: organizations.department,
          })
          .from(signals)
          .innerJoin(organizations, eq(organizations.id, signals.organizationId))
          .where(filter)
          .orderBy(desc(signals.occurredAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        app.db.select({ n: sql<number>`count(*)::int` }).from(signals).innerJoin(organizations, eq(organizations.id, signals.organizationId)).where(filter),
        app.db.selectDistinct({ source: signals.source }).from(signals),
      ]);
      return {
        total: count?.n ?? 0,
        page,
        pageSize,
        sources: sources.map((s) => s.source).sort(),
        types: config.signalTypes.map((t) => ({ key: t.key, label: t.label })),
        rows: rows.map((r) => ({ ...r, label: labels.get(r.typeKey) ?? r.typeKey })),
      };
    },
  );
};
