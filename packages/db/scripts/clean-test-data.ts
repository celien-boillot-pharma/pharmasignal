import { createDb, purgeTestArtifacts } from '../src/index.js';

/** `pnpm db:clean-tests` — removes test lists, scenarios and batches left in the local dev database. */
const { db, pool } = createDb();
const r = await purgeTestArtifacts(db);
console.log(`Nettoyé : ${r.lists} liste(s), ${r.scenarios} scénario(s), ${r.batches} lot(s) de test.`);
await pool.end();
