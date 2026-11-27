import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listLemlistCampaigns } from '@pg/connectors';
import { pushLeadToLemlist, PushRefused } from '@pg/connectors/push';
import {
  activeSuppression,
  connectorContext,
  connectors,
  contacts,
  getActiveConfig,
  listMemberships,
  lists,
  organizations,
  pushBatches,
  pushItems,
  refreshList,
  scores,
  signals,
  suppressionEntries,
  targetContacts,
  users,
} from '@pg/db';
import { buildVariables, HARD_BLOCK_LISTS, validateVariables, type LemlistVariables } from '@pg/shared';
import type { Env } from '../env.js';
import { ALL, EDITORS } from './roles.js';

/** lemlist connector is mocked until credentials are configured (docs/SOURCES.md, section lemlist). */
export const MOCK_CAMPAIGNS = [
  { id: 'cam_mock_new_owners', name: 'Nouveaux titulaires — séquence 4 étapes', steps: 4 },
  { id: 'cam_mock_fiscal', name: 'Clôture d’exercice — 3 emails', steps: 3 },
  { id: 'cam_mock_openings', name: 'Ouvertures d’officines — email + LinkedIn', steps: 5 },
  { id: 'cam_mock_regulation', name: 'Réglementation 16/11 — 3 emails', steps: 3 },
  { id: 'cam_mock_generic', name: 'Prospection générique — 4 étapes', steps: 4 },
] as const;
export const DAILY_CAP_PER_CAMPAIGN = 150;
/** A real push puts the lead in `en_sequence` right away (the next lemlist sync then takes over). */
const EN_SEQUENCE_AFTER_PUSH_DAYS = 45;

type Campaign = { id: string; name: string; status?: string; steps?: number };

const variablesSchema = z.record(z.string().max(40), z.string().max(2000));

export const pushRoutes: FastifyPluginAsyncZod<{ env: Env }> = async (app, { env }) => {
  const dryRun = env.LEMLIST_DRY_RUN !== 'false';

  /** lemlist API key when the connector has been tested successfully, else null (mock campaigns). */
  const lemlistKey = async (): Promise<string | null> => {
    const [row] = await app.db.select({ ok: connectors.lastTestOk }).from(connectors).where(eq(connectors.key, 'lemlist'));
    if (!row?.ok) return null;
    const ctx = await connectorContext(app.db, 'lemlist', env.MASTER_KEY);
    return ctx.secrets.apiKey ?? null;
  };
  let cache: { at: number; campaigns: Campaign[] } | null = null;
  const campaigns = async (): Promise<{ mock: boolean; campaigns: Campaign[] }> => {
    const key = await lemlistKey();
    if (!key) return { mock: true, campaigns: [...MOCK_CAMPAIGNS] };
    if (!cache || Date.now() - cache.at > 5 * 60_000) {
      try {
        cache = { at: Date.now(), campaigns: (await listLemlistCampaigns(key)).filter((c) => c.status !== 'archived') };
      } catch (e) {
        app.log.warn({ err: (e as Error).message }, 'lemlist campaigns unavailable');
        if (!cache) return { mock: false, campaigns: [] };
      }
    }
    return { mock: false, campaigns: cache.campaigns };
  };
  const campaignName = (list: Campaign[], id: string) => list.find((c) => c.id === id)?.name ?? MOCK_CAMPAIGNS.find((c) => c.id === id)?.name ?? id;

  app.get('/api/lemlist/campaigns', { config: { auth: ALL } }, async () => ({ ...(await campaigns()), dryRun }));

  app.get('/api/push-batches', { config: { auth: ALL } }, async () => {
    const rows = await app.db
      .select({
        id: pushBatches.id,
        status: pushBatches.status,
        lemlistCampaignId: pushBatches.lemlistCampaignId,
        itemCount: pushBatches.itemCount,
        dryRun: pushBatches.dryRun,
        createdAt: pushBatches.createdAt,
        approvedAt: pushBatches.approvedAt,
        listId: pushBatches.listId,
        listName: lists.name,
        createdBy: users.name,
        included: sql<number>`(select count(*)::int from ${pushItems} where ${pushItems.batchId} = ${pushBatches.id} and not ${pushItems.excluded})`,
        pushed: sql<number>`(select count(*)::int from ${pushItems} where ${pushItems.batchId} = ${pushBatches.id} and ${pushItems.status} = 'pushed')`,
      })
      .from(pushBatches)
      .leftJoin(lists, eq(lists.id, pushBatches.listId))
      .leftJoin(users, eq(users.id, pushBatches.createdBy))
      .orderBy(desc(pushBatches.createdAt));
    const list = (await campaigns()).campaigns;
    return rows.map((r) => ({ ...r, campaignName: campaignName(list, r.lemlistCampaignId) }));
  });

  /** Prepare a batch: refresh the list, pick each account's decision maker, build and validate variables. */
  app.post(
    '/api/push-batches',
    { config: { auth: EDITORS }, schema: { body: z.object({ listId: z.string().uuid(), lemlistCampaignId: z.string().max(100) }) } },
    async (req, reply) => {
      const { listId, lemlistCampaignId } = req.body;
      if (!(await campaigns()).campaigns.some((c) => c.id === lemlistCampaignId)) return reply.code(400).send({ error: 'campaign', message: 'Campagne inconnue.' });
      const [list] = await app.db.select().from(lists).where(and(eq(lists.id, listId), isNull(lists.deletedAt)));
      if (!list) return reply.code(404).send({ error: 'not_found', message: 'Liste introuvable.' });
      await refreshList(app.db, listId);

      const members = await app.db
        .select({ orgId: listMemberships.organizationId })
        .from(listMemberships)
        .where(and(eq(listMemberships.listId, listId), isNull(listMemberships.exitedAt)));
      const orgIds = members.map((m) => m.orgId);
      if (orgIds.length === 0) return reply.code(400).send({ error: 'empty', message: 'La liste est vide.' });

      const config = await getActiveConfig(app.db);
      const labels = new Map(config.signalTypes.map((t) => [t.key, t.label]));
      const [orgRows, targets, supp, evidenceRows] = await Promise.all([
        app.db.select({ o: organizations, s: scores }).from(organizations).leftJoin(scores, eq(scores.organizationId, organizations.id)).where(inArray(organizations.id, orgIds)),
        targetContacts(app.db, orgIds),
        app.db.select({ orgId: suppressionEntries.organizationId, listKey: suppressionEntries.listKey }).from(suppressionEntries).where(and(inArray(suppressionEntries.organizationId, orgIds), activeSuppression)),
        app.db
          .selectDistinctOn([signals.organizationId, signals.signalTypeKey], { orgId: signals.organizationId, key: signals.signalTypeKey, excerpt: sql<string | null>`${signals.evidence}->>'excerpt'` })
          .from(signals)
          .where(inArray(signals.organizationId, orgIds))
          .orderBy(signals.organizationId, signals.signalTypeKey, desc(signals.occurredAt)),
      ]);
      // Blacklists by email too (e.g. simulator sequence of an email not yet attached to the pharmacy).
      const targetEmails = [...new Set([...targets.values()].map((c) => c.email?.toLowerCase()).filter(Boolean) as string[])];
      const suppByEmail = targetEmails.length
        ? Map.groupBy(
            await app.db.select({ email: suppressionEntries.email, listKey: suppressionEntries.listKey }).from(suppressionEntries).where(and(inArray(sql`lower(${suppressionEntries.email})`, targetEmails), activeSuppression)),
            (s) => s.email!.toLowerCase(),
          )
        : new Map<string, Array<{ email: string | null; listKey: string }>>();
      const suppByOrg = Map.groupBy(supp, (s) => s.orgId);
      const evidence = new Map(evidenceRows.map((e) => [`${e.orgId}:${e.key}`, e.excerpt]));

      const items: Array<typeof pushItems.$inferInsert> = [];
      const [batch] = await app.db
        .insert(pushBatches)
        .values({ listId, lemlistCampaignId, status: 'pending_review', createdBy: req.user!.id, dryRun })
        .returning();
      for (const { o, s } of orgRows) {
        const c = targets.get(o.id);
        if (!c) continue; // no decision maker: cannot be pushed (reported in coverage)
        const key = s?.topSignalKey ?? null;
        const variables = buildVariables({
          contact: c,
          organization: o,
          score: { total: s?.total ?? 0, temperature: s?.temperature ?? 'cold' },
          topSignal: key ? { key, label: labels.get(key) ?? key, occurredAt: s?.topSignalAt ?? null, excerpt: evidence.get(`${o.id}:${key}`) ?? null } : null,
        });
        const blockedLists = [...new Set([...(suppByOrg.get(o.id) ?? []), ...((c.email && suppByEmail.get(c.email.toLowerCase())) || [])].map((b) => b.listKey))];
        const blocked = blockedLists.length ? blockedLists : null;
        const noEmail = !c.email || c.emailStatus === 'invalid';
        items.push({
          batchId: batch!.id,
          contactId: c.id,
          variables,
          excluded: !!blocked || noEmail,
          exclusionReason: blocked ? `Blacklist : ${blocked.join(', ')}` : noEmail ? 'Pas d’email valide' : null,
        });
      }
      for (let i = 0; i < items.length; i += 500) await app.db.insert(pushItems).values(items.slice(i, i + 500));
      await app.db.update(pushBatches).set({ itemCount: items.length }).where(eq(pushBatches.id, batch!.id));
      await app.audit(req, 'push.prepare', 'push_batch', batch!.id, null, { listId, lemlistCampaignId, items: items.length, dryRun });
      return { id: batch!.id, items: items.length };
    },
  );

  app.get('/api/push-batches/:id', { config: { auth: ALL }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [batch] = await app.db
      .select({ b: pushBatches, listName: lists.name, approver: users.name })
      .from(pushBatches)
      .leftJoin(lists, eq(lists.id, pushBatches.listId))
      .leftJoin(users, eq(users.id, pushBatches.approvedBy))
      .where(eq(pushBatches.id, req.params.id));
    if (!batch) return reply.code(404).send({ error: 'not_found', message: 'Envoi introuvable.' });
    const items = await app.db
      .select({
        id: pushItems.id,
        variables: pushItems.variables,
        excluded: pushItems.excluded,
        exclusionReason: pushItems.exclusionReason,
        status: pushItems.status,
        error: pushItems.error,
        lemlistResponse: pushItems.lemlistResponse,
        emailStatus: contacts.emailStatus,
        organizationId: contacts.organizationId,
      })
      .from(pushItems)
      .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
      .where(eq(pushItems.batchId, req.params.id))
      .orderBy(pushItems.excluded, sql`(${pushItems.variables}->>'score')::int desc`);
    return {
      ...batch.b,
      listName: batch.listName,
      approverName: batch.approver,
      campaign: (await campaigns()).campaigns.find((c) => c.id === batch.b.lemlistCampaignId) ?? null,
      dailyCap: DAILY_CAP_PER_CAMPAIGN,
      items: items.map((it) => {
        const v = it.variables as LemlistVariables;
        return { ...it, issues: validateVariables(v, v.signalEvidence, it.emailStatus) };
      }),
    };
  });

  const editable = async (batchId: string) => {
    const [b] = await app.db.select({ status: pushBatches.status }).from(pushBatches).where(eq(pushBatches.id, batchId));
    return b?.status === 'pending_review';
  };

  app.patch(
    '/api/push-items/:id',
    {
      config: { auth: EDITORS },
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ variables: variablesSchema.optional(), excluded: z.boolean().optional(), exclusionReason: z.string().max(300).nullable().optional() }),
      },
    },
    async (req, reply) => {
      const [before] = await app.db.select().from(pushItems).where(eq(pushItems.id, req.params.id));
      if (!before) return reply.code(404).send({ error: 'not_found', message: 'Élément introuvable.' });
      if (!(await editable(before.batchId))) return reply.code(409).send({ error: 'locked', message: 'Envoi déjà validé : modification impossible.' });
      // Hard blocks (simulator sequence running, opt-out) can never be re-included by hand (ADR 0008).
      if (req.body.excluded === false && before.contactId) {
        const [c] = await app.db.select({ orgId: contacts.organizationId, email: contacts.email }).from(contacts).where(eq(contacts.id, before.contactId));
        const [hard] = c
          ? await app.db
              .select({ listKey: suppressionEntries.listKey })
              .from(suppressionEntries)
              .where(and(inArray(suppressionEntries.listKey, [...HARD_BLOCK_LISTS]), activeSuppression, or(eq(suppressionEntries.organizationId, c.orgId), c.email ? sql`lower(${suppressionEntries.email}) = ${c.email.toLowerCase()}` : sql`false`)))
              .limit(1)
          : [];
        if (hard) return reply.code(409).send({ error: 'hard_block', message: hard.listKey === 'sequence_simulateur' ? 'Séquence de relance simulateur en cours : aucun email ni séquence possible avant sa fin.' : 'Contact désinscrit : ré-inclusion impossible.' });
      }
      const [after] = await app.db
        .update(pushItems)
        .set({
          ...(req.body.variables ? { variables: { ...(before.variables as object), ...req.body.variables } } : {}),
          ...(req.body.excluded !== undefined ? { excluded: req.body.excluded, exclusionReason: req.body.excluded ? (req.body.exclusionReason ?? 'Exclu manuellement') : null } : {}),
        })
        .where(eq(pushItems.id, req.params.id))
        .returning();
      await app.audit(req, 'push_item.edit', 'push_item', req.params.id, before, after);
      return after;
    },
  );

  app.post('/api/push-batches/:id/approve', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    if (!(await editable(req.params.id))) return reply.code(409).send({ error: 'state', message: 'Seul un envoi « à valider » peut être validé.' });
    const [included] = await app.db.select({ n: sql<number>`count(*)::int` }).from(pushItems).where(and(eq(pushItems.batchId, req.params.id), eq(pushItems.excluded, false)));
    if (!included?.n) return reply.code(400).send({ error: 'empty', message: 'Aucun contact inclus.' });
    await app.db.update(pushBatches).set({ status: 'approved', approvedBy: req.user!.id, approvedAt: new Date() }).where(eq(pushBatches.id, req.params.id));
    await app.audit(req, 'push.approve', 'push_batch', req.params.id, null, { included: included.n });
    return { ok: true };
  });

  app.post('/api/push-batches/:id/cancel', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [b] = await app.db.select().from(pushBatches).where(eq(pushBatches.id, req.params.id));
    if (!b || !['draft', 'pending_review', 'approved'].includes(b.status)) return reply.code(409).send({ error: 'state', message: 'Cet envoi ne peut plus être annulé.' });
    await app.db.update(pushBatches).set({ status: 'cancelled' }).where(eq(pushBatches.id, b.id));
    await app.audit(req, 'push.cancel', 'push_batch', b.id);
    return { ok: true };
  });

  /**
   * Push. Code guard rails (§9.3.5): refuses any batch not `approved`; never calls lemlist while LEMLIST_DRY_RUN=true.
   * Last-minute check (§8.3) re-reads blacklists; daily cap per campaign defers the overflow.
   */
  app.post('/api/push-batches/:id/push', { config: { auth: EDITORS }, schema: { params: z.object({ id: z.string().uuid() }) } }, async (req, reply) => {
    const [b] = await app.db.select().from(pushBatches).where(eq(pushBatches.id, req.params.id));
    if (!b) return reply.code(404).send({ error: 'not_found', message: 'Envoi introuvable.' });
    // `partially_failed` = already approved, retry of deferred / failed items only.
    if (!b.approvedAt || !['approved', 'partially_failed'].includes(b.status)) return reply.code(409).send({ error: 'not_approved', message: 'Refusé : l’envoi doit être validé par un humain.' });
    // A batch prepared in simulation stays a simulation, even if the server was switched to real mode since.
    const simulate = dryRun || b.dryRun;
    const apiKey = simulate ? null : await lemlistKey();
    if (!simulate && !apiKey) return reply.code(400).send({ error: 'not_connected', message: 'Mode réel actif mais lemlist n’est pas connecté (clé API + test réussi requis).' });

    await app.db.update(pushBatches).set({ status: 'pushing' }).where(eq(pushBatches.id, b.id));
    const items = await app.db
      .select({ id: pushItems.id, orgId: contacts.organizationId, email: contacts.email, variables: pushItems.variables })
      .from(pushItems)
      .innerJoin(contacts, eq(contacts.id, pushItems.contactId))
      .where(and(eq(pushItems.batchId, b.id), eq(pushItems.excluded, false), inArray(pushItems.status, ['pending', 'deferred'])));
    const orgIds = items.map((i) => i.orgId).concat(['00000000-0000-0000-0000-000000000000']);
    const emails = items.map((i) => i.email?.toLowerCase()).filter(Boolean).concat(['-']) as string[];
    // Last-minute check (§8.3): blacklists by organization AND by email (opt-outs, bounces, in-sequence).
    const blocked = await app.db
      .select({ orgId: suppressionEntries.organizationId, email: suppressionEntries.email, listKey: suppressionEntries.listKey })
      .from(suppressionEntries)
      .where(and(sql`(${inArray(suppressionEntries.organizationId, orgIds)} or ${inArray(sql`lower(${suppressionEntries.email})`, emails)})`, activeSuppression));
    const blockedFor = (orgId: string, email: string | null) => blocked.filter((x) => x.orgId === orgId || (email && x.email?.toLowerCase() === email.toLowerCase()));
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [today] = await app.db
      .select({ n: sql<number>`count(*)::int` })
      .from(pushItems)
      .innerJoin(pushBatches, eq(pushBatches.id, pushItems.batchId))
      .where(and(eq(pushBatches.lemlistCampaignId, b.lemlistCampaignId), eq(pushItems.status, 'pushed'), gte(pushItems.updatedAt, startOfDay)));
    let remaining = DAILY_CAP_PER_CAMPAIGN - (today?.n ?? 0);
    const counts = { pushed: 0, blocked: 0, deferred: 0, duplicates: 0, failed: 0 };
    for (const it of items) {
      const bl = blockedFor(it.orgId, it.email);
      if (bl.length) {
        await app.db.update(pushItems).set({ excluded: true, status: 'skipped', exclusionReason: `Contrôle final : ${[...new Set(bl.map((x) => x.listKey))].join(', ')}` }).where(eq(pushItems.id, it.id));
        counts.blocked += 1;
        continue;
      }
      if (remaining <= 0) {
        await app.db.update(pushItems).set({ status: 'deferred' }).where(eq(pushItems.id, it.id));
        counts.deferred += 1;
        continue;
      }
      if (simulate) {
        await app.db.update(pushItems).set({ status: 'pushed', lemlistResponse: { dryRun: true, simulatedAt: new Date().toISOString() } }).where(eq(pushItems.id, it.id));
        remaining -= 1;
        counts.pushed += 1;
        continue;
      }
      let r;
      try {
        r = await pushLeadToLemlist(apiKey!, b.lemlistCampaignId, it.variables as Record<string, string>, { batchStatus: 'pushing', dryRunEnv: env.LEMLIST_DRY_RUN });
      } catch (e) {
        if (e instanceof PushRefused) {
          await app.db.update(pushBatches).set({ status: 'approved' }).where(eq(pushBatches.id, b.id));
          return reply.code(409).send({ error: 'refused', message: e.message });
        }
        throw e;
      }
      if (r.status === 'pushed') {
        await app.db.update(pushItems).set({ status: 'pushed', lemlistResponse: { leadId: r.leadId, pushedAt: new Date().toISOString() }, error: null }).where(eq(pushItems.id, it.id));
        await app.db.insert(suppressionEntries).values({
          listKey: 'en_sequence',
          organizationId: it.orgId,
          email: it.email?.toLowerCase() ?? null,
          reason: `Poussé dans lemlist (« ${b.lemlistCampaignId} »)`,
          source: 'platform_push',
          externalRef: `push:${it.id}`,
          expiresAt: new Date(Date.now() + EN_SEQUENCE_AFTER_PUSH_DAYS * 86_400_000),
        });
        remaining -= 1;
        counts.pushed += 1;
      } else if (r.status === 'duplicate') {
        await app.db.update(pushItems).set({ status: 'skipped', exclusionReason: 'Déjà présent dans lemlist', lemlistResponse: { duplicate: true, message: r.message } }).where(eq(pushItems.id, it.id));
        counts.duplicates += 1;
      } else {
        // Failed items stay retryable: a retry of the batch only re-sends `pending` items, so we put retryable ones back.
        await app.db.update(pushItems).set({ status: r.retryable ? 'pending' : 'failed', error: r.message.slice(0, 500) }).where(eq(pushItems.id, it.id));
        counts.failed += 1;
      }
    }
    const status = counts.deferred > 0 || counts.failed > 0 ? 'partially_failed' : 'pushed';
    await app.db.update(pushBatches).set({ status }).where(eq(pushBatches.id, b.id));
    await app.audit(req, 'push.execute', 'push_batch', b.id, null, { ...counts, dryRun: simulate });
    return { ...counts, dryRun: simulate, status };
  });
};
