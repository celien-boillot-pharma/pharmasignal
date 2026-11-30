import { createDb, ensureCatalogConnectors, ensureReferenceData, runConnectorSync } from '../src/index.js';
const { db, pool } = createDb();
await ensureCatalogConnectors(db);
await ensureReferenceData(db);
for (const key of ['rpps', 'recherche_entreprises']) {
  const t0 = Date.now();
  const r: any = await runConnectorSync(db, key, { masterKey: process.env.MASTER_KEY!, trigger: 'manual' });
  console.log(key, r.ok ? 'OK' : 'ÉCHEC', r.error ?? '', Math.round((Date.now() - t0) / 1000) + ' s', JSON.stringify({ read: r.read, updated: r.stats?.organizationsUpdated, signals: r.stats?.signalsCreated, unmatched: r.stats?.unmatched }));
}
await pool.end();
