/**
 * Background worker: runs READ-ONLY connector syncs on their schedule (like a Make scenario, but versioned and tested),
 * then rules → scores → lists. Schedules are reconciled every minute from the `connectors` table (edited in the UI).
 */
import { createServer } from 'node:http';
import PgBoss from 'pg-boss';
import { and, eq, lt, sql } from 'drizzle-orm';
import { claimEnrichments, connectors, createDb, processAutoBatches, runConnectorSync, runEnrichment, scores, syncRuns, systemState } from '@pg/db';
import { SNAPSHOT_QUEUE, syncQueue } from './jobs.js';

const DATABASE_URL = process.env.DATABASE_URL;
const MASTER_KEY = process.env.MASTER_KEY;
if (!DATABASE_URL || !MASTER_KEY) throw new Error('DATABASE_URL and MASTER_KEY are required');

const { db, pool } = createDb(DATABASE_URL);
// pg-boss opens 10 connections by default: with the app pool that hits the Supabase session pooler limit (15) and
// starves the website. Keep it small (PGBOSS_POOL_MAX, default 3).
const boss = new PgBoss({ connectionString: DATABASE_URL, schema: 'pgboss', max: Number(process.env.PGBOSS_POOL_MAX ?? 3) || 3 });
boss.on('error', (e) => console.error('[pg-boss]', e.message));
await boss.start();

const working = new Set<string>();
const scheduled = new Map<string, string>();

async function ensureWorker(key: string): Promise<void> {
  const q = syncQueue(key);
  if (working.has(q)) return;
  // stately: at most one active and one queued job per connector — no pile-up, no parallel run of the same connector.
  await boss.createQueue(q, { name: q, policy: 'stately', retryLimit: 1, retryDelay: 300, expireInSeconds: 3600 });
  await boss.work<{ trigger?: 'schedule' | 'manual' }>(q, async ([job]) => {
    const trigger = job?.data?.trigger ?? 'schedule';
    console.log(`[sync] ${key} (${trigger}) …`);
    const r = await runConnectorSync(db, key, { masterKey: MASTER_KEY as string, trigger, log: (m) => console.log(`[sync:${key}] ${m}`) });
    console.log(`[sync] ${key} → ${r.ok ? `OK (${r.read} lus)` : `ÉCHEC : ${r.error}`}`);
  });
  working.add(q);
}

async function reconcile(): Promise<void> {
  const rows = await db.select().from(connectors);
  for (const c of rows) {
    await ensureWorker(c.key);
    const q = syncQueue(c.key);
    const want = c.enabled && c.scheduleCron ? c.scheduleCron : null;
    if (want && scheduled.get(q) !== want) {
      await boss.schedule(q, want, { trigger: 'schedule' }, { tz: 'Europe/Paris' });
      scheduled.set(q, want);
      console.log(`[schedule] ${c.key} : ${want}`);
    } else if (!want && scheduled.has(q)) {
      await boss.unschedule(q);
      scheduled.delete(q);
      console.log(`[schedule] ${c.key} : désactivé`);
    }
  }
  await db
    .insert(systemState)
    .values({ key: 'worker', value: { at: new Date().toISOString(), pid: process.pid, scheduled: Object.fromEntries(scheduled) } })
    .onConflictDoUpdate({ target: systemState.key, set: { value: sql`excluded.value`, updatedAt: new Date() } });
}

// Daily score snapshot for curves and backtest (§7.1).
await boss.createQueue(SNAPSHOT_QUEUE, { name: SNAPSHOT_QUEUE, policy: 'stately' });
await boss.schedule(SNAPSHOT_QUEUE, '30 23 * * *', {}, { tz: 'Europe/Paris' });
await boss.work(SNAPSHOT_QUEUE, async () => {
  await db.execute(sql`insert into score_history (organization_id, day, fit, intent, total, temperature, config_version)
    select organization_id, current_date, fit, intent, total, temperature, config_version from ${scores}
    on conflict (organization_id, day) do update set fit = excluded.fit, intent = excluded.intent, total = excluded.total,
      temperature = excluded.temperature, config_version = excluded.config_version`);
});

await reconcile();
const timer = setInterval(() => reconcile().catch((e) => console.error('[reconcile]', e)), 60_000);

// Enrichment queue (ADR 0010): rows `queued` in `enrichments`, claimed atomically, run one by one (budget checked per run).
let enriching = false;
const enrichTimer = setInterval(async () => {
  if (enriching) return;
  enriching = true;
  try {
    for (const id of await claimEnrichments(db, 3)) {
      const r = await runEnrichment(db, id, { masterKey: MASTER_KEY as string });
      console.log(`[enrich] ${id} → ${r.status} (${r.costUsd.toFixed(4)} USD)`);
    }
  } catch (e) {
    console.error('[enrich]', (e as Error).message);
  } finally {
    enriching = false;
  }
}, 10_000);

// « Auto » scenarios (ADR 0011): approve + push their batches, only when the triple lock is open.
let autoRunning = false;
const autoTimer = setInterval(async () => {
  if (autoRunning) return;
  autoRunning = true;
  try {
    for (const r of await processAutoBatches(db, { masterKey: MASTER_KEY as string })) {
      if (r.outcome !== 'waiting_locks' && r.outcome !== 'waiting_enrichment') console.log(`[auto] lot ${r.batchId} → ${r.outcome}${r.pushed !== undefined ? ` (${r.pushed} poussés, ${r.sentToReview ?? 0} en revue)` : ''}${r.message ? ` — ${r.message}` : ''}`);
    }
  } catch (e) {
    console.error('[auto]', (e as Error).message);
  } finally {
    autoRunning = false;
  }
}, 60_000);
// A sync interrupted by a restart (deploy, crash, file change in dev) would stay « en cours » forever: after 45 min
// without finishing, it is closed as failed with an explicit message. The longest run (registry, ~10 min) is far below.
const STALE_RUN_MS = 45 * 60_000;
async function closeStaleRuns(): Promise<void> {
  const closed = await db
    .update(syncRuns)
    .set({ status: 'failed', finishedAt: new Date(), error: 'Synchronisation interrompue (redémarrage du worker). Relancez-la.' })
    .where(and(eq(syncRuns.status, 'running'), lt(syncRuns.startedAt, new Date(Date.now() - STALE_RUN_MS))))
    .returning({ key: syncRuns.connectorKey });
  if (closed.length) console.log(`[sync] ${closed.length} synchro(s) interrompue(s) clôturée(s) : ${closed.map((c) => c.key).join(', ')}`);
}
await closeStaleRuns().catch((e) => console.error('[sync] stale runs', (e as Error).message));
const staleTimer = setInterval(() => void closeStaleRuns().catch(() => undefined), 5 * 60_000);

// Local health endpoint (CLAUDE.md §12) — bound to loopback only.
const health = createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok', scheduled: Object.fromEntries(scheduled), queues: [...working] }));
});
health.listen(Number(process.env.WORKER_PORT ?? 3002), process.env.WORKER_HOST ?? '127.0.0.1');
console.log('Worker prêt : synchronisations planifiées actives.');

const stop = async (): Promise<void> => {
  clearInterval(timer);
  clearInterval(enrichTimer);
  clearInterval(autoTimer);
  clearInterval(staleTimer);
  health.close();
  await db.delete(systemState).where(eq(systemState.key, 'worker')).catch(() => {});
  await boss.stop({ graceful: true, timeout: 20_000 });
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
