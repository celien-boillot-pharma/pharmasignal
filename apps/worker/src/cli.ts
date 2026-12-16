/**
 * Admin CLI — `pnpm cli <command>`.
 * The pg-boss scheduler (4 h cycle, connectors) arrives in phase 2; these commands are what its jobs will call.
 */
import { and, eq, lt, sql } from 'drizzle-orm';
import {
  autoResolvePendingMatches,
  checkContactEmails,
  claimEnrichments,
  connectors,
  createDb,
  ensureReferenceData,
  pendingMatchCount,
  processAutoBatches,
  recomputeScores,
  refreshPartnerProximity,
  runConnectorSync,
  runEnrichment,
  scores,
  syncCrossSell,
  syncGroupements,
  syncRuns,
  systemState,
} from '@pg/db';

const COMMANDS: Record<string, string> = {
  'score:recompute': 'Recalcule le score de toutes les officines avec la configuration active.',
  'score:snapshot': 'Écrit l’instantané quotidien des scores dans score_history.',
  'emails:check': 'Vérifie gratuitement les emails des contacts (syntaxe, domaine capable de recevoir du courrier, bounces).',
  'identity:auto': 'Rattache automatiquement la revue d’identité (emails connus, domaines propres à une officine), puis recalcule les scores.',
  'network:refresh': 'Recalcule les partenaires à proximité (et leurs signaux), puis les scores. Tourne aussi à chaque cycle de synchro.',
  'clients:sync': 'Relit Airtable (lecture seule) : cross-sell Exp-Easy puis santé des groupements (≈ 2 min).',
  'sync:run': 'Lance les synchros une fois puis s’arrête (GitHub Actions, ADR 0021). Sans argument : tous les connecteurs actifs ; sinon leurs clés. --snapshot écrit aussi l’instantané du jour.',
  help: 'Affiche cette aide.',
};

const [command = 'help', ...args] = process.argv.slice(2);
let exitCode = 0;
const { db, pool } = createDb();
try {
  switch (command) {
    case 'score:recompute': {
      const t0 = Date.now();
      const n = await recomputeScores(db);
      console.log(`${n} officines recalculées en ${Date.now() - t0} ms.`);
      break;
    }
    case 'score:snapshot': {
      const res = await db.execute(sql`
        insert into score_history (organization_id, day, fit, intent, total, temperature, config_version)
        select organization_id, current_date, fit, intent, total, temperature, config_version from ${scores}
        on conflict (organization_id, day) do update set fit = excluded.fit, intent = excluded.intent,
          total = excluded.total, temperature = excluded.temperature, config_version = excluded.config_version`);
      console.log(`Instantané écrit (${res.rowCount ?? 0} lignes).`);
      break;
    }
    case 'emails:check': {
      const r = await checkContactEmails(db);
      console.log(`${r.domainsChecked} domaine(s) vérifié(s), ${r.deadDomains} sans messagerie, ${r.invalid} email(s) marqué(s) invalide(s).`);
      break;
    }
    case 'identity:auto': {
      const r = await autoResolvePendingMatches(db);
      if (r.orgIds.length) await recomputeScores(db);
      console.log(`${r.checked} en attente examinés : ${r.byEmail} rattachés par email connu, ${r.byDomain} par domaine. Restent ${await pendingMatchCount(db)} à revoir.`);
      break;
    }
    case 'network:refresh': {
      const t0 = Date.now();
      const r = await refreshPartnerProximity(db);
      const n = await recomputeScores(db);
      console.log(`${r.partners} partenaires · ${r.pharmaciesWithPartners} officines avec au moins un partenaire à moins de ${r.radiusKm} km · ${r.newPartners} nouveau(x) partenaire(s)${r.bulkImport ? ' (import massif : photo sans signal)' : ''} · ${r.signalsCreated} signal(aux) créé(s) · ${n} scores recalculés en ${Date.now() - t0} ms.`);
      break;
    }
    case 'clients:sync': {
      const key = process.env.MASTER_KEY;
      if (!key) throw new Error('MASTER_KEY manquant.');
      const x = await syncCrossSell(db, key);
      console.log(`Cross-sell : ${x.clients} clients, ${x.prioritaires} prioritaires.`);
      const g = await syncGroupements(db, key);
      console.log(`Groupements : ${g.groupements} lus · ${g.action} action commerciale · ${g.aSurveiller} à surveiller · ${g.sain} sains.`);
      break;
    }
    case 'sync:run': {
      // One-shot run for a scheduler outside the app (GitHub Actions): same work as the resident worker, then exit.
      const key = process.env.MASTER_KEY;
      if (!key) throw new Error('MASTER_KEY manquant.');
      const t0 = Date.now();
      // A run killed mid-way (timeout, crash) stays « running »: close those older than 45 min first.
      const stale = await db
        .update(syncRuns)
        .set({ status: 'failed', finishedAt: new Date(), error: 'Synchronisation interrompue. Elle sera relancée au prochain passage.' })
        .where(and(eq(syncRuns.status, 'running'), lt(syncRuns.startedAt, new Date(Date.now() - 45 * 60_000))))
        .returning({ key: syncRuns.connectorKey });
      if (stale.length) console.log(`${stale.length} synchro(s) interrompue(s) clôturée(s) : ${stale.map((x) => x.key).join(', ')}`);
      // New signal types / blacklists shipped with the code reach the live configuration without waiting for the API.
      const ref = await ensureReferenceData(db);
      if (ref.signalTypes.length) console.log(`Nouveaux types de signaux ajoutés au scoring : ${ref.signalTypes.join(', ')}`);
      const wanted = args.filter((a) => !a.startsWith('--'));
      const rows = await db.select({ key: connectors.key, enabled: connectors.enabled, cron: connectors.scheduleCron }).from(connectors);
      const keys = wanted.length ? wanted : rows.filter((c) => c.enabled && c.cron).map((c) => c.key);
      const unknown = keys.filter((k) => !rows.some((c) => c.key === k));
      if (unknown.length) throw new Error(`Connecteur(s) inconnu(s) : ${unknown.join(', ')}`);
      const report: Array<{ key: string; ok: boolean; read?: number; error?: string }> = [];
      for (const k of keys) {
        console.log(`[sync] ${k} …`);
        try {
          const r = await runConnectorSync(db, k, { masterKey: key, trigger: 'schedule', log: (m) => console.log(`[sync:${k}] ${m}`) });
          console.log(`[sync] ${k} → ${r.ok ? `OK (${r.read} lus)` : `ÉCHEC : ${r.error}`}`);
          report.push({ key: k, ok: r.ok, read: r.read, error: r.ok ? undefined : r.error });
        } catch (e) {
          console.log(`[sync] ${k} → ÉCHEC : ${(e as Error).message}`);
          report.push({ key: k, ok: false, error: (e as Error).message });
        }
      }
      // Queued enrichments and « Auto » scenarios (both still behind their own budgets and locks).
      for (let i = 0; i < 20; i++) {
        const ids = await claimEnrichments(db, 3);
        if (!ids.length) break;
        for (const id of ids) {
          const r = await runEnrichment(db, id, { masterKey: key });
          console.log(`[enrich] ${id} → ${r.status} (${r.costUsd.toFixed(4)} USD)`);
        }
      }
      for (const r of await processAutoBatches(db, { masterKey: key })) {
        if (r.outcome !== 'waiting_locks' && r.outcome !== 'waiting_enrichment') console.log(`[auto] lot ${r.batchId} → ${r.outcome}`);
      }
      if (args.includes('--snapshot')) {
        await db.execute(sql`
        insert into score_history (organization_id, day, fit, intent, total, temperature, config_version)
        select organization_id, current_date, fit, intent, total, temperature, config_version from ${scores}
        on conflict (organization_id, day) do update set fit = excluded.fit, intent = excluded.intent,
          total = excluded.total, temperature = excluded.temperature, config_version = excluded.config_version`);
        console.log('Instantané du jour écrit.');
      }
      const failed = report.filter((r) => !r.ok);
      await db
        .insert(systemState)
        .values({ key: 'runner', value: { at: new Date().toISOString(), mode: 'github-actions', keys, failed: failed.map((f) => f.key), seconds: Math.round((Date.now() - t0) / 1000) } })
        .onConflictDoUpdate({ target: systemState.key, set: { value: sql`excluded.value`, updatedAt: new Date() } });
      console.log(`Terminé en ${Math.round((Date.now() - t0) / 60_000)} min : ${report.length - failed.length} OK, ${failed.length} en échec${failed.length ? ` (${failed.map((f) => f.key).join(', ')})` : ''}.`);
      if (failed.length) exitCode = 1;
      break;
    }
    default:
      console.log('Commandes disponibles :');
      for (const [k, v] of Object.entries(COMMANDS)) console.log(`  pnpm cli ${k.padEnd(16)} ${v}`);
  }
} finally {
  await pool.end();
}
process.exit(exitCode);
