import { and, asc, desc, eq, gte, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { activeSuppression, contacts, getActiveConfig, organizations, scoreHistory, scores, signals, suppressionEntries } from '@pg/db';
import { ALL, EDITORS } from './roles.js';

/** Whitelisted sort columns (never interpolate user input into SQL). */
const SORTS = {
  total: scores.total,
  fit: scores.fit,
  intent: scores.intent,
  name: organizations.name,
  city: organizations.city,
  department: organizations.department,
  signal_at: scores.topSignalAt,
  nearby_partners: organizations.nearbyPartnersCount,
} as const;


export const organizationRoutes: FastifyPluginAsyncZod = async (app) => {
  const listQuerySchema = z.object({
    q: z.string().max(100).optional(),
    temperature: z.enum(['hot', 'warm', 'cold']).optional(),
    department: z.string().regex(/^[0-9AB]{2,3}$/).optional(),
    suppression: z.enum(['any', 'none', 'only']).default('any'),
    signal: z.string().regex(/^[a-z0-9_]+$/).optional(),
    customer: z.enum(['prospect', 'client', 'ex_client']).optional(),
    hardTrigger: z.coerce.boolean().optional(),
    /** At least N Pharmagreen clients nearby. */
    nearby: z.coerce.number().int().min(1).max(50).optional(),
    data: z.enum(['all', 'real', 'demo']).default('all'),
    sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...Array<keyof typeof SORTS>]).default('total'),
    order: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(10).max(200).default(50),
  });

  async function queryOrganizations(qs: z.infer<typeof listQuerySchema>, limit: number, offset: number) {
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
    if (qs.customer) where.push(eq(organizations.customerStatus, qs.customer));
    if (qs.data === 'real') where.push(eq(organizations.isDemo, false));
    if (qs.data === 'demo') where.push(eq(organizations.isDemo, true));
    if (qs.hardTrigger) where.push(sql`jsonb_array_length(coalesce(${scores.hardTriggers}, '[]'::jsonb)) > 0`);
    if (qs.nearby) where.push(gte(organizations.nearbyPartnersCount, qs.nearby));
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
          isDemo: organizations.isDemo,
          siret: organizations.siret,
          lastRevenue: organizations.lastRevenue,
          fiscalYearEnd: organizations.fiscalYearEnd,
          nearbyPartners: organizations.nearbyPartnersCount,
          nearestPartnerKm: organizations.nearestPartnerKm,
          fit: scores.fit,
          intent: scores.intent,
          total: scores.total,
          temperature: scores.temperature,
          excluded: scores.excluded,
          hardTriggerCount: sql<number>`coalesce(jsonb_array_length(${scores.hardTriggers}), 0)`,
          topSignalKey: scores.topSignalKey,
          topSignalAt: scores.topSignalAt,
          suppressions: suppressedKeys,
          titulaire: sql<{ name: string; emailStatus: string; email: string | null } | null>`(select json_build_object('name', ${contacts.firstName} || ' ' || ${contacts.lastName}, 'emailStatus', ${contacts.emailStatus}, 'email', ${contacts.email})
            from ${contacts} where ${contacts.organizationId} = ${organizations.id} and ${contacts.isDecisionMaker} and ${contacts.deletedAt} is null limit 1)`,
        })
        .from(organizations)
        .leftJoin(scores, eq(scores.organizationId, organizations.id))
        .where(filter)
        .orderBy(orderBy, asc(organizations.name))
        .limit(limit)
        .offset(offset),
      app.db
        .select({ n: sql<number>`count(*)::int` })
        .from(organizations)
        .leftJoin(scores, eq(scores.organizationId, organizations.id))
        .where(filter),
    ]);
    return {
      total: count?.n ?? 0,
      rows: rows.map((r) => ({ ...r, topSignalLabel: r.topSignalKey ? (labels.get(r.topSignalKey) ?? r.topSignalKey) : null, suppressions: r.suppressions ?? [] })),
    };
  }

  app.get('/api/organizations', { config: { auth: ALL }, schema: { querystring: listQuerySchema } }, async (req) => {
    const qs = req.query;
    const { total, rows } = await queryOrganizations(qs, qs.pageSize, (qs.page - 1) * qs.pageSize);
    return { total, page: qs.page, pageSize: qs.pageSize, rows: rows.map(({ titulaire, ...r }) => ({ ...r, titulaire: titulaire ? { name: titulaire.name, emailStatus: titulaire.emailStatus } : null })) };
  });

  /** CSV export (Admin / Growth only, audited). Readers cannot export (CLAUDE.md §3). */
  app.get('/api/organizations/export.csv', { config: { auth: EDITORS }, schema: { querystring: listQuerySchema } }, async (req, reply) => {
    const { rows } = await queryOrganizations(req.query, 25_000, 0);
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      // Neutralize spreadsheet formula injection.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const header = ['FINESS', 'SIRET', 'Officine', 'Ville', 'Département', 'Groupement', 'Score', 'Température', 'Fit', 'Intent', 'Signal principal', 'Date du signal', 'Titulaire', 'Email', 'Statut email', 'Blacklists'];
    const lines = rows.map((r) =>
      [r.finessEt, r.siret, r.name, r.city, r.department, r.groupement, r.total, r.temperature, r.fit, r.intent, r.topSignalLabel, r.topSignalAt?.toISOString().slice(0, 10), r.titulaire?.name, r.titulaire?.email, r.titulaire?.emailStatus, r.suppressions.join(' ')]
        .map(esc)
        .join(';'),
    );
    await app.audit(req, 'export.organizations', 'organization', null, null, { rows: rows.length, filters: req.query });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="officines-${new Date().toISOString().slice(0, 10)}.csv"`);
    return '\ufeff' + [header.join(';'), ...lines].join('\n');
  });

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
      // Partners nearby (internal view: names are fine here, never in an email). Ordered by distance.
      const partnerIds = org.nearbyPartnerIds ?? [];
      const partners = partnerIds.length && org.lat !== null && org.lng !== null
        ? (await app.db
            .select({
              id: organizations.id,
              name: organizations.name,
              city: organizations.city,
              km: sql<number>`round((2 * 6371 * asin(sqrt(power(sin(radians(${organizations.lat} - ${org.lat}) / 2), 2) + cos(radians(${org.lat})) * cos(radians(${organizations.lat})) * power(sin(radians(${organizations.lng} - ${org.lng}) / 2), 2))))::numeric, 1)::float8`,
            })
            .from(organizations)
            .where(inArray(organizations.id, partnerIds)))
            .sort((a, b) => a.km - b.km)
            .slice(0, 20)
        : [];
      return {
        nearbyPartners: { radiusKm: config.fit.nearbyPartners.radiusKm, count: org.nearbyPartnersCount, departmentCount: org.departmentPartnersCount, items: partners },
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
