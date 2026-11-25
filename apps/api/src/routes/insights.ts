import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { contacts, getActiveConfig, organizations, pushBatches, scores, signals } from '@pg/db';
import { ALL } from './roles.js';

const DAY = 86_400_000;

export const insightRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/api/dashboard', { config: { auth: ALL } }, async () => {
    const config = await getActiveConfig(app.db);
    const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
    const now = Date.now();

    const [temps, newSignals, coverage, matrix, feed, byType, pending] = await Promise.all([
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
      app.db
        .select({ id: scores.organizationId, fit: scores.fit, intent: scores.intent, temperature: scores.temperature, name: organizations.name })
        .from(scores)
        .innerJoin(organizations, eq(organizations.id, scores.organizationId))
        .where(eq(scores.excluded, false)),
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
    ]);

    return {
      temperatures: Object.fromEntries(temps.map((t) => [t.temperature, t.n])) as Record<'hot' | 'warm' | 'cold', number>,
      newSignals: newSignals[0] ?? { d1: 0, d7: 0 },
      coverage: coverage[0] ?? { orgs: 0, withTitulaire: 0, withValidEmail: 0, withLinkedin: 0 },
      pendingPushes: pending[0]?.n ?? 0,
      matrix,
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
        app.db.select({ n: sql<number>`count(*)::int` }).from(signals).where(filter),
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
