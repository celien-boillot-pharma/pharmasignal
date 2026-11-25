import { and, asc, desc, eq, gte, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { contacts, getActiveConfig, organizations, scoreHistory, scores, signals, suppressionEntries } from '@pg/db';
import { ALL } from './roles.js';

/** Whitelisted sort columns (never interpolate user input into SQL). */
const SORTS = {
  total: scores.total,
  fit: scores.fit,
  intent: scores.intent,
  name: organizations.name,
  city: organizations.city,
  department: organizations.department,
  signal_at: scores.topSignalAt,
} as const;

const activeSuppression = sql`(${suppressionEntries.removedAt} is null and (${suppressionEntries.expiresAt} is null or ${suppressionEntries.expiresAt} > now()))`;

export const organizationRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/api/organizations',
    {
      config: { auth: ALL },
      schema: {
        querystring: z.object({
          q: z.string().max(100).optional(),
          temperature: z.enum(['hot', 'warm', 'cold']).optional(),
          department: z.string().regex(/^[0-9AB]{2,3}$/).optional(),
          suppression: z.enum(['any', 'none', 'only']).default('any'),
          signal: z.string().regex(/^[a-z0-9_]+$/).optional(),
          sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...Array<keyof typeof SORTS>]).default('total'),
          order: z.enum(['asc', 'desc']).default('desc'),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(10).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const qs = req.query;
      const config = await getActiveConfig(app.db);
      const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
      const suppressedKeys = sql<string[] | null>`(select array_agg(distinct ${suppressionEntries.listKey}) from ${suppressionEntries}
        where ${suppressionEntries.organizationId} = ${organizations.id} and ${activeSuppression})`;

      const where: SQL[] = [isNull(organizations.deletedAt)];
      if (qs.q) {
        const like = `%${qs.q.replace(/[%_\\]/g, '\\$&')}%`;
        const cond = or(ilike(organizations.name, like), ilike(organizations.city, like), ilike(organizations.finessEt, like), ilike(organizations.siret, like));
        if (cond) where.push(cond);
      }
      if (qs.temperature) where.push(eq(scores.temperature, qs.temperature));
      if (qs.department) where.push(eq(organizations.department, qs.department));
      if (qs.signal) where.push(eq(scores.topSignalKey, qs.signal));
      if (qs.suppression === 'none') where.push(sql`${suppressedKeys} is null`);
      if (qs.suppression === 'only') where.push(sql`${suppressedKeys} is not null`);

      const col = SORTS[qs.sort];
      const orderBy = qs.order === 'asc' ? sql`${col} asc nulls last` : sql`${col} desc nulls last`;
      const filter = and(...where);

      const [rows, [count]] = await Promise.all([
        app.db
          .select({
            id: organizations.id,
            name: organizations.name,
            city: organizations.city,
            department: organizations.department,
            groupement: organizations.groupement,
            status: organizations.status,
            customerStatus: organizations.customerStatus,
            finessEt: organizations.finessEt,
            fit: scores.fit,
            intent: scores.intent,
            total: scores.total,
            temperature: scores.temperature,
            excluded: scores.excluded,
            hardTriggerCount: sql<number>`coalesce(jsonb_array_length(${scores.hardTriggers}), 0)`,
            topSignalKey: scores.topSignalKey,
            topSignalAt: scores.topSignalAt,
            suppressions: suppressedKeys,
            titulaire: sql<{ name: string; emailStatus: string } | null>`(select json_build_object('name', ${contacts.firstName} || ' ' || ${contacts.lastName}, 'emailStatus', ${contacts.emailStatus})
              from ${contacts} where ${contacts.organizationId} = ${organizations.id} and ${contacts.isDecisionMaker} and ${contacts.deletedAt} is null limit 1)`,
          })
          .from(organizations)
          .leftJoin(scores, eq(scores.organizationId, organizations.id))
          .where(filter)
          .orderBy(orderBy, asc(organizations.name))
          .limit(qs.pageSize)
          .offset((qs.page - 1) * qs.pageSize),
        app.db
          .select({ n: sql<number>`count(*)::int` })
          .from(organizations)
          .leftJoin(scores, eq(scores.organizationId, organizations.id))
          .where(filter),
      ]);

      return {
        total: count?.n ?? 0,
        page: qs.page,
        pageSize: qs.pageSize,
        rows: rows.map((r) => ({ ...r, topSignalLabel: r.topSignalKey ? (labels.get(r.topSignalKey) ?? r.topSignalKey) : null, suppressions: r.suppressions ?? [] })),
      };
    },
  );

  app.get(
    '/api/organizations/:id',
    { config: { auth: ALL }, schema: { params: z.object({ id: z.string().uuid() }) } },
    async (req, reply) => {
      const { id } = req.params;
      const [org] = await app.db.select().from(organizations).where(and(eq(organizations.id, id), isNull(organizations.deletedAt)));
      if (!org) return reply.code(404).send({ error: 'not_found', message: 'Officine introuvable.' });
      const config = await getActiveConfig(app.db);
      const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
      const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
      const [orgContacts, [score], orgSignals, supp, history] = await Promise.all([
        app.db.select().from(contacts).where(and(eq(contacts.organizationId, id), isNull(contacts.deletedAt))).orderBy(desc(contacts.isDecisionMaker)),
        app.db.select().from(scores).where(eq(scores.organizationId, id)),
        app.db.select().from(signals).where(eq(signals.organizationId, id)).orderBy(desc(signals.occurredAt)).limit(200),
        app.db.select().from(suppressionEntries).where(eq(suppressionEntries.organizationId, id)).orderBy(desc(suppressionEntries.addedAt)),
        app.db.select().from(scoreHistory).where(and(eq(scoreHistory.organizationId, id), gte(scoreHistory.day, since))).orderBy(asc(scoreHistory.day)),
      ]);
      const now = Date.now();
      return {
        organization: org,
        contacts: orgContacts,
        score: score ?? null,
        signals: orgSignals.map((s) => ({ ...s, label: labels.get(s.signalTypeKey) ?? s.signalTypeKey })),
        suppressions: supp.map((s) => ({ ...s, active: !s.removedAt && (!s.expiresAt || s.expiresAt.getTime() > now) })),
        history,
      };
    },
  );
};
