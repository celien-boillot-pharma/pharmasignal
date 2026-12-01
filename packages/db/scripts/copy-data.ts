/**
 * One-shot data copy between two Postgres databases with the SAME schema (ADR 0017: local → Supabase).
 * Usage: SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… tsx scripts/copy-data.ts [--yes]
 * - Run the migrations on the target first (`DATABASE_URL=<target> pnpm db:migrate`).
 * - Refuses to write into a target whose `public` tables already hold rows (no silent overwrite).
 * - Tables are copied parent-first (foreign keys); self-references are filled in a second pass.
 * - Generated columns are skipped (the target recomputes them). The pg-boss queue is not copied.
 * - Open sessions are never copied (everyone logs in again); test accounts (@example.test) are copied disabled.
 * - Nothing is logged but table names and row counts.
 */
import pg from 'pg';

const SRC = process.env.SOURCE_DATABASE_URL;
const DST = process.env.TARGET_DATABASE_URL;
if (!SRC || !DST) throw new Error('SOURCE_DATABASE_URL et TARGET_DATABASE_URL sont requis.');
if (SRC === DST) throw new Error('Source et cible identiques.');

const BATCH = 1000;
/** Never copied: live session tokens. */
const SKIP = new Set(['sessions']);
const src = new pg.Client({ connectionString: SRC });
const dst = new pg.Client({ connectionString: DST, ssl: /localhost|127\.0\.0\.1/.test(DST) ? undefined : { rejectUnauthorized: false } });
await src.connect();
await dst.connect();

try {
  const tables = (await src.query<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.t);
  const fks = (
    await src.query<{ child: string; parent: string; col: string }>(`
      select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent, a.attname as col
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace`)
  ).rows.map((r) => ({ ...r, child: r.child.replace(/^public\./, '').replace(/"/g, ''), parent: r.parent.replace(/^public\./, '').replace(/"/g, '') }));

  // Target must be empty (migrations seed nothing in public, except what ensure* functions may add at API start).
  const nonEmpty: string[] = [];
  for (const t of tables) {
    const n = Number((await dst.query(`select count(*)::int as n from "${t}"`)).rows[0].n);
    if (n > 0) nonEmpty.push(`${t} (${n})`);
  }
  if (nonEmpty.length && !process.argv.includes('--yes'))
    throw new Error(`La cible contient déjà des données : ${nonEmpty.join(', ')}. Relancez avec --yes pour vider ces tables d'abord.`);
  if (nonEmpty.length) await dst.query(`truncate ${tables.map((t) => `"${t}"`).join(', ')} cascade`);

  // Parent-first order (self-references ignored for ordering).
  const order: string[] = [];
  const pending = new Set(tables);
  while (pending.size) {
    const ready = [...pending].filter((t) => fks.every((f) => f.child !== t || f.parent === t || !pending.has(f.parent)));
    if (!ready.length) throw new Error(`Cycle de clés étrangères : ${[...pending].join(', ')}`);
    for (const t of ready) {
      order.push(t);
      pending.delete(t);
    }
  }

  for (const t of order) {
    if (SKIP.has(t)) {
      console.log(`${t.padEnd(32)} (non copié)`);
      continue;
    }
    const cols = (
      await src.query<{ c: string }>(
        `select attname as c from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = '' order by attnum`,
        [`public."${t}"`],
      )
    ).rows.map((r) => r.c);
    const selfRef = fks.filter((f) => f.child === t && f.parent === t).map((f) => f.col);
    const list = cols.map((c) => `"${c}"`).join(', ');
    const insertCols = cols.map((c) => (selfRef.includes(c) ? 'null' : `"${c}"`)).join(', ');
    let copied = 0;
    for (let offset = 0; ; offset += BATCH) {
      const rows = (await src.query(`select ${list} from "${t}" order by ctid offset ${offset} limit ${BATCH}`)).rows;
      if (!rows.length) break;
      await dst.query(`insert into "${t}" (${list}) select ${insertCols} from json_populate_recordset(null::"${t}", $1::json)`, [JSON.stringify(rows)]);
      if (selfRef.length && rows.some((r) => selfRef.some((c) => r[c] !== null)))
        await dst.query(
          `update "${t}" d set ${selfRef.map((c) => `"${c}" = s."${c}"`).join(', ')} from json_populate_recordset(null::"${t}", $1::json) s where d.id = s.id`,
          [JSON.stringify(rows.filter((r) => selfRef.some((c) => r[c] !== null)))],
        );
      copied += rows.length;
    }
    console.log(`${t.padEnd(32)} ${copied}`);
  }

  // Accounts created by the test suite must never be usable on a public deployment.
  const off = await dst.query(`update users set is_active = false where email ilike '%@example.test' and is_active`);
  console.log(`Comptes de test désactivés : ${off.rowCount ?? 0}`);

  // Serial sequences (if any) follow the copied ids.
  const seqs = (
    await dst.query<{ t: string; c: string; s: string }>(`
      select c.table_name as t, c.column_name as c, pg_get_serial_sequence('public."' || c.table_name || '"', c.column_name) as s
      from information_schema.columns c where c.table_schema = 'public' and c.column_default like 'nextval%'`)
  ).rows;
  for (const s of seqs) if (s.s) await dst.query(`select setval($1, coalesce((select max("${s.c}") from "${s.t}"), 0) + 1, false)`, [s.s]);
  console.log('Copie terminée.');
} finally {
  await src.end();
  await dst.end();
}
