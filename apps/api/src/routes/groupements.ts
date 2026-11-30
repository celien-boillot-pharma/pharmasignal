import { and, asc, desc, eq, ilike, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { groupementHealth, syncGroupements, users } from '@pg/db';
import { GROUPEMENT_TIER_LABELS } from '@pg/shared';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/**
 * Groupement health (ADR 0016): partner groupements read from Airtable (read only), scored. The follow-up is stored
 * here; no route writes anything to Airtable.
 */
const FOLLOW_UPS = ['contacte', 'plan_action', 'ras'] as const;
export const GROUPEMENT_FOLLOW_UP_LABELS: Record<(typeof FOLLOW_UPS)[number], string> = {
  contacte: 'Contacté',
  plan_action: 'Plan d’action',
  ras: 'RAS',
};

export const groupementRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const listQuery = z.object({
    q: z.string().max(100).optional(),
    tier: z.enum(['action', 'a_surveiller', 'sain', 'petit']).optional(),
    followUp: z.enum([...FOLLOW_UPS, 'none']).optional(),
    sort: z.enum(['priority', 'score', 'value12m', 'name']).default('priority'),
  });
  // Small groupements (< 3 of our pharmacies) are listed only when asked for (tier = petit).
  const where = (q: z.infer<typeof listQuery>): SQL => {
    const parts: SQL[] = [isNull(groupementHealth.removedAt)];
    if (q.q) parts.push(ilike(groupementHealth.name, `%${q.q.replace(/[%_\\]/g, '\\$&')}%`));
    if (q.tier) parts.push(eq(groupementHealth.tier, q.tier));
    else parts.push(sql`${groupementHealth.tier} <> 'petit'`);
    if (q.followUp === 'none') parts.push(isNull(groupementHealth.followUp));
    else if (q.followUp) parts.push(eq(groupementHealth.followUp, q.followUp));
    return and(...parts) as SQL;
  };
  const value12m = sql`coalesce((${groupementHealth.metrics}->>'value12m')::numeric, 0)`;
  // Priority = the weakest health first, weighted by what the groupement represents (value donated over 12 months).
  const order = (s: string) =>
    s === 'name'
      ? [asc(groupementHealth.name)]
      : s === 'score'
        ? [asc(groupementHealth.score), desc(value12m)]
        : s === 'value12m'
          ? [desc(value12m)]
          : [
              asc(
                sql`case ${groupementHealth.tier} when 'action' then 0 when 'a_surveiller' then 1 when 'sain' then 2 else 3 end`,
              ),
              desc(sql`(100 - ${groupementHealth.score}) * sqrt(${value12m})`),
            ];

  app.get('/api/groupements', { config: { auth: ALL }, schema: { querystring: listQuery } }, async (req) => {
    const [rows, tiers, pipeline, [last]] = await Promise.all([
      app.db
        .select({ g: groupementHealth, followUpByName: users.name })
        .from(groupementHealth)
        .leftJoin(users, eq(users.id, groupementHealth.followUpBy))
        .where(where(req.query))
        .orderBy(...order(req.query.sort)),
      app.db
        .select({ tier: groupementHealth.tier, n: sql<number>`count(*)::int` })
        .from(groupementHealth)
        .where(isNull(groupementHealth.removedAt))
        .groupBy(groupementHealth.tier),
      app.db
        .select({
          f: sql<string>`coalesce(${groupementHealth.followUp}, 'none')`,
          n: sql<number>`count(*)::int`,
        })
        .from(groupementHealth)
        .where(and(isNull(groupementHealth.removedAt), sql`${groupementHealth.tier} <> 'petit'`))
        .groupBy(sql`1`),
      app.db.select({ at: sql<string | null>`max(${groupementHealth.syncedAt})` }).from(groupementHealth),
    ]);
    return {
      lastSyncAt: last?.at ?? null,
      tiers: Object.fromEntries(tiers.map((t) => [t.tier, t.n])),
      pipeline: Object.fromEntries(pipeline.map((p) => [p.f, p.n])),
      rows: rows.map((r) => ({ ...r.g, followUpByName: r.followUpByName })),
    };
  });

  /** Re-reads Airtable (GET only) and rescores. Takes 10-40 s. */
  app.post(
    '/api/groupements/sync',
    { config: { auth: EDITORS, rateLimit: { max: 6, timeWindow: '1 minute' } } },
    async (req, reply) => {
      try {
        const r = await syncGroupements(app.db, env.MASTER_KEY);
        await app.audit(req, 'groupements.sync', 'groupement', null, null, r);
        return r;
      } catch (e) {
        return reply
          .code(502)
          .send({ error: 'airtable', message: `Lecture Airtable impossible : ${(e as Error).message}` });
      }
    },
  );

  app.patch(
    '/api/groupements/:id',
    {
      config: { auth: EDITORS },
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({
          followUp: z.enum(FOLLOW_UPS).nullable(),
          note: z.string().max(2000).nullable().optional(),
        }),
      },
    },
    async (req, reply) => {
      const [before] = await app.db
        .select()
        .from(groupementHealth)
        .where(eq(groupementHealth.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Groupement introuvable.' });
      await app.db
        .update(groupementHealth)
        .set({
          followUp: req.body.followUp,
          followUpNote: req.body.note === undefined ? before.followUpNote : req.body.note,
          followUpBy: req.user!.id,
          followUpAt: new Date(),
        })
        .where(eq(groupementHealth.id, req.params.id));
      await app.audit(
        req,
        'groupement.follow_up',
        'groupement',
        req.params.id,
        { followUp: before.followUp, note: before.followUpNote },
        req.body,
      );
      return { ok: true };
    },
  );

  app.get(
    '/api/groupements/export.csv',
    { config: { auth: EDITORS }, schema: { querystring: listQuery } },
    async (req, reply) => {
      const rows = await app.db
        .select()
        .from(groupementHealth)
        .where(where(req.query))
        .orderBy(...order(req.query.sort));
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v);
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // neutralize spreadsheet formulas
        return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
      };
      const header = [
        'Groupement',
        'Santé',
        'Score',
        'Alertes',
        'Action conseillée',
        'Pharmacies Pharmagreen',
        'Actives 90 j',
        'Endormies',
        'Dons 90 j (€ HT)',
        'Dons 12 mois (€ HT)',
        'Potentiel (adhérents non clients)',
        'Fin de contrat',
        'Raisons',
        'Suivi',
        'Note',
      ];
      const lines = rows.map((r) => {
        const m = r.metrics as {
          pharmacies: number;
          active90: number;
          dormant: number;
          value90: number;
          value12m: number;
          contract: { end: string | null } | null;
        };
        const reasons = ((r.explanation as Array<{ label: string; points: number }>) ?? [])
          .map((c) => `${c.points > 0 ? '+' : ''}${c.points} ${c.label}`)
          .join(' | ');
        return [
          r.name,
          GROUPEMENT_TIER_LABELS[r.tier],
          r.score,
          (r.alerts as string[]).join(' | '),
          r.action,
          m.pharmacies,
          m.active90,
          m.dormant,
          m.value90,
          m.value12m,
          r.potential,
          m.contract?.end,
          reasons,
          r.followUp ? GROUPEMENT_FOLLOW_UP_LABELS[r.followUp] : '',
          r.followUpNote,
        ]
          .map(esc)
          .join(';');
      });
      await app.audit(req, 'export.groupements', 'groupement', null, null, {
        rows: rows.length,
        filters: req.query,
      });
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header(
        'content-disposition',
        `attachment; filename="sante-groupements-${new Date().toISOString().slice(0, 10)}.csv"`,
      );
      return '﻿' + [header.join(';'), ...lines].join('\n');
    },
  );
};
