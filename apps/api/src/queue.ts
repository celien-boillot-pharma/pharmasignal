import PgBoss from 'pg-boss';

/** Send-only pg-boss client (the worker executes jobs). Lazily started so tests never need it. */
let boss: PgBoss | null = null;
let starting: Promise<PgBoss> | null = null;

export const syncQueue = (key: string): string => `sync.${key.replace(/[^a-z0-9_]/gi, '_')}`;

async function getBoss(url: string): Promise<PgBoss> {
  if (boss) return boss;
  starting ??= (async () => {
    const b = new PgBoss({ connectionString: url, schema: 'pgboss', supervise: false, schedule: false, max: 2 }); // send-only: 2 connections are enough
    b.on('error', () => {});
    await b.start();
    boss = b;
    return b;
  })();
  return starting;
}

export async function enqueueSync(url: string, key: string): Promise<string | null> {
  const b = await getBoss(url);
  const q = syncQueue(key);
  await b.createQueue(q, { name: q, policy: 'stately', retryLimit: 1, retryDelay: 300, expireInSeconds: 3600 });
  return b.send(q, { trigger: 'manual' });
}

export async function stopQueue(): Promise<void> {
  await boss?.stop({ graceful: false });
  boss = null;
  starting = null;
}
