/**
 * Demo data on/off — `pnpm db:demo hide` | `pnpm db:demo restore` | `pnpm db:demo status`.
 *
 * Hiding is a soft delete (reversible): the ~600 fictitious pharmacies and their contacts get `deleted_at`, their
 * active blacklist entries are closed with the reason « Démo masquée », their scores and list memberships are removed
 * (both are derived data, rebuilt on restore). Nothing real is touched: every statement is scoped to `is_demo = true`.
 */
import { sql } from 'drizzle-orm';
import { createDb, recomputeScores, refreshPartnerProximity } from '../src/index.js';

const MARK = 'Démo masquée';
const [cmd = 'status'] = process.argv.slice(2);
const { db, pool } = createDb();

async function status() {
  const [r] = (
    await db.execute<{ visible: number; hidden: number }>(sql`
      select count(*) filter (where deleted_at is null)::int as visible, count(*) filter (where deleted_at is not null)::int as hidden
      from organizations where is_demo`)
  ).rows;
  return r ?? { visible: 0, hidden: 0 };
}

try {
  if (cmd === 'hide') {
    await db.transaction(async (tx) => {
      const now = new Date();
      await tx.execute(sql`update contacts set deleted_at = ${now} where deleted_at is null and organization_id in (select id from organizations where is_demo)`);
      await tx.execute(sql`update suppression_entries set removed_at = ${now}, removed_reason = ${MARK}
        where removed_at is null and organization_id in (select id from organizations where is_demo)`);
      await tx.execute(sql`update list_memberships set exited_at = ${now} where exited_at is null and organization_id in (select id from organizations where is_demo)`);
      await tx.execute(sql`delete from scores where organization_id in (select id from organizations where is_demo)`);
      await tx.execute(sql`update organizations set deleted_at = ${now} where is_demo and deleted_at is null`);
      await tx.execute(sql`insert into audit_log (action, entity, entity_id, after) values ('demo.hide', 'system', 'demo', ${JSON.stringify({ at: now })}::jsonb)`);
    });
    await refreshPartnerProximity(db);
    console.log('Démo masquée.', await status());
  } else if (cmd === 'restore') {
    await db.transaction(async (tx) => {
      const [h] = (await tx.execute<{ at: Date | null }>(sql`select max(deleted_at) as at from organizations where is_demo`)).rows;
      if (!h?.at) return;
      await tx.execute(sql`update organizations set deleted_at = null where is_demo and deleted_at = ${h.at}`);
      await tx.execute(sql`update contacts set deleted_at = null where deleted_at = ${h.at} and organization_id in (select id from organizations where is_demo)`);
      await tx.execute(sql`update suppression_entries set removed_at = null, removed_reason = null
        where removed_reason = ${MARK} and organization_id in (select id from organizations where is_demo)`);
      await tx.execute(sql`insert into audit_log (action, entity, entity_id, after) values ('demo.restore', 'system', 'demo', '{}'::jsonb)`);
    });
    await refreshPartnerProximity(db);
    await recomputeScores(db);
    console.log('Démo restaurée (les listes se reconstruisent au prochain cycle).', await status());
  } else {
    console.log(await status());
  }
} finally {
  await pool.end();
}
