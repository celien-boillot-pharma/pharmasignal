import { and, asc, desc, eq, ilike, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { crosssellAccounts, organizations, rescoreCrossSell, syncCrossSell, users } from '@pg/db';
import { CROSSSELL_TIER_LABELS } from '@pg/shared';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/**
 * Cross-sell Exp-Easy (ADR 0015): our clients only, read from Airtable. The follow-up (Laurent) is stored here;
 * no route writes anything to Airtable.
 */
const FOLLOW_UPS = ['a_appeler', 'appele', 'repondu', 'pas_repondu', 'rdv', 'essai', 'client', 'pas_interesse'] as const;
export const FOLLOW_UP_LABELS: Record<(typeof FOLLOW_UPS)[number], string> = {
  a_appeler: 'À appeler',
  appele: 'Appelé',
  repondu: 'Répondu',
  pas_repondu: 'Pas répondu',
  rdv: 'RDV pris',
  essai: 'Essai en cours',
  client: 'Client Exp-Easy',
  pas_interesse: 'Pas intéressé',
};

export const crossSellRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const listQuery = z.object({
    q: z.string().max(100).optional(),
    tier: z.enum(['prioritaire', 'a_travailler', 'plus_tard', 'exclu']).optional(),
    followUp: z.enum([...FOLLOW_UPS, 'none']).optional(),
    sort: z.enum(['score', 'name', 'value12m']).default('score'),
    limit: z.coerce.number().int().min(1).max(5000).default(100),
  });
  const where = (q: z.infer<typeof listQuery>): SQL => {
    const parts: SQL[] = [isNull(crosssellAccounts.removedAt)];
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
      const c = or(ilike(crosssellAccounts.name, like), ilike(crosssellAccounts.city, like), ilike(crosssellAccounts.contactName, like));
      if (c) parts.push(c);
    }
    if (q.tier) parts.push(eq(crosssellAccounts.tier, q.tier));
    // « À appeler » = never handled, or explicitly put back in the list.
    if (q.followUp === 'none') parts.push(and(or(isNull(crosssellAccounts.followUp), eq(crosssellAccounts.followUp, 'a_appeler')), ne(crosssellAccounts.tier, 'exclu')) as SQL);
    else if (q.followUp) parts.push(eq(crosssellAccounts.followUp, q.followUp));
    return and(...parts) as SQL;
  };
  const order = (s: string) =>
    s === 'name' ? [asc(crosssellAccounts.name)] : s === 'value12m' ? [desc(sql`(${crosssellAccounts.metrics}->>'value12m')::numeric`), desc(crosssellAccounts.score)] : [desc(crosssellAccounts.score), asc(crosssellAccounts.name)];

  app.get('/api/crosssell', { config: { auth: ALL }, schema: { querystring: listQuery } }, async (req) => {
    const [rows, tiers, [last], pipeline] = await Promise.all([
      app.db
        .select({ a: crosssellAccounts, followUpByName: users.name, orgPhone: organizations.phone })
        .from(crosssellAccounts)
        .leftJoin(users, eq(users.id, crosssellAccounts.followUpBy))
        .leftJoin(organizations, eq(organizations.id, crosssellAccounts.organizationId))
        .where(where(req.query))
        .orderBy(...order(req.query.sort))
        .limit(req.query.limit + 1), // one extra row tells whether there is more
      app.db.select({ tier: crosssellAccounts.tier, n: sql<number>`count(*)::int` }).from(crosssellAccounts).where(isNull(crosssellAccounts.removedAt)).groupBy(crosssellAccounts.tier),
      app.db.select({ at: sql<string | null>`max(${crosssellAccounts.syncedAt})` }).from(crosssellAccounts),
      app.db
        .select({ f: sql<string>`coalesce(nullif(${crosssellAccounts.followUp}, 'a_appeler'), 'none')`, n: sql<number>`count(*)::int` })
        .from(crosssellAccounts)
        .where(and(isNull(crosssellAccounts.removedAt), sql`not (${crosssellAccounts.tier} = 'exclu' and coalesce(${crosssellAccounts.followUp}, 'a_appeler') = 'a_appeler')`))
        .groupBy(sql`1`),
    ]);
    return {
      lastSyncAt: last?.at ?? null,
      tiers: Object.fromEntries(tiers.map((t) => [t.tier, t.n])),
      pipeline: Object.fromEntries(pipeline.map((p) => [p.f, p.n])),
      // Phone: the client's own number in Airtable, else the pharmacy's public number (FINESS).
      hasMore: rows.length > req.query.limit,
      rows: rows.slice(0, req.query.limit).map((r) => ({ ...r.a, followUpByName: r.followUpByName, phone: r.a.phone ?? r.orgPhone ?? null, phoneSource: r.a.phone ? 'airtable' : r.orgPhone ? 'finess' : null })),
    };
  });

  /** Re-reads Airtable (GET only) and rescores. Takes 10-30 s. */
  app.post('/api/crosssell/sync', { config: { auth: EDITORS, rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      const r = await syncCrossSell(app.db, env.MASTER_KEY);
      await app.audit(req, 'crosssell.sync', 'crosssell', null, null, r);
      return r;
    } catch (e) {
      return reply.code(502).send({ error: 'airtable', message: `Lecture Airtable impossible : ${(e as Error).message}` });
    }
  });

  app.patch(
    '/api/crosssell/:id',
    { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ followUp: z.enum(FOLLOW_UPS).nullable(), note: z.string().max(1000).nullable().optional() }) } },
    async (req, reply) => {
      const [before] = await app.db.select().from(crosssellAccounts).where(eq(crosssellAccounts.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Client introuvable.' });
      await app.db
        .update(crosssellAccounts)
        .set({ followUp: req.body.followUp, followUpNote: req.body.note === undefined ? before.followUpNote : req.body.note, followUpBy: req.user!.id, followUpAt: new Date() })
        .where(eq(crosssellAccounts.id, req.params.id));
      await rescoreCrossSell(app.db, req.params.id);
      await app.audit(req, 'crosssell.follow_up', 'crosssell', req.params.id, { followUp: before.followUp, note: before.followUpNote }, req.body);
      return { ok: true };
    },
  );

  app.get('/api/crosssell/export.csv', { config: { auth: EDITORS }, schema: { querystring: listQuery } }, async (req, reply) => {
    const rows = await app.db.select().from(crosssellAccounts).where(where(req.query)).orderBy(...order(req.query.sort));
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // neutralize spreadsheet formulas
      return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const header = ['Pharmacie', 'Ville', 'Département', 'Contact', 'Email', 'Téléphone', 'Score', 'Priorité', 'Angle d’appel', 'Raisons', 'Dons 12 mois (€ HT)', 'Produits 12 mois', 'Suivi', 'Note'];
    const lines = rows.map((r) => {
      const m = r.metrics as { value12m?: number; products12m?: number };
      const reasons = ((r.explanation as Array<{ label: string; points: number }>) ?? []).map((c) => `${c.points > 0 ? '+' : ''}${c.points} ${c.label}`).join(' | ');
      return [r.name, r.city, r.department, r.contactName, r.email, r.phone, r.score, CROSSSELL_TIER_LABELS[r.tier], r.angle, reasons, m.value12m ?? 0, m.products12m ?? 0, r.followUp ? FOLLOW_UP_LABELS[r.followUp] : '', r.followUpNote]
        .map(esc)
        .join(';');
    });
    await app.audit(req, 'export.crosssell', 'crosssell', null, null, { rows: rows.length, filters: req.query });
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="cross-sell-exp-easy-${new Date().toISOString().slice(0, 10)}.csv"`);
    return '﻿' + [header.join(';'), ...lines].join('\n');
  });
};
