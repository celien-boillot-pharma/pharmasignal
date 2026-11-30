/**
 * Production bootstrap — idempotent, NO demo data (`pnpm db:bootstrap`, run by the `migrate` service after migrations).
 * Creates what an empty database needs: the scoring configuration v1, the default blacklists, the connector catalog
 * and the first Admin account (from BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD, only if no Admin exists yet).
 * Never truncates, never overwrites: safe to run at every deployment.
 */
import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { DEFAULT_SCORING_CONFIG } from '@pg/shared';
import { ADDED_SUPPRESSION_LISTS, auditLog, createDb, ensureCatalogConnectors, ensureReferenceData, scoringConfigs, SUPPRESSION_LISTS, suppressionLists, users } from '../src/index.js';

const { db, pool } = createDb();
try {
  const done: string[] = [];
  const [cfg] = await db.select({ v: scoringConfigs.version }).from(scoringConfigs).limit(1);
  if (!cfg) {
    await db.insert(scoringConfigs).values({ version: 1, config: { ...DEFAULT_SCORING_CONFIG, version: 1 }, active: true, note: 'Configuration initiale (CLAUDE.md §7)', activatedAt: new Date() });
    done.push('configuration de scoring v1');
  }
  const lists = await db.insert(suppressionLists).values([...SUPPRESSION_LISTS, ...ADDED_SUPPRESSION_LISTS].map((l) => ({ ...l }))).onConflictDoNothing().returning({ key: suppressionLists.key });
  if (lists.length) done.push(`${lists.length} blacklists`);
  const connectorsChanged = await ensureCatalogConnectors(db);
  if (connectorsChanged.length) done.push(`connecteurs : ${connectorsChanged.join(', ')}`);

  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, 'admin')).limit(1);
  if (!admin) {
    const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
    if (!email || !password || password.length < 12) throw new Error('Aucun Admin : définissez BOOTSTRAP_ADMIN_EMAIL et BOOTSTRAP_ADMIN_PASSWORD (12 caractères minimum), puis relancez.');
    const [u] = await db.insert(users).values({ email: email.toLowerCase(), name: 'Admin', role: 'admin', passwordHash: await hash(password, { algorithm: 2 }) }).returning({ id: users.id });
    await db.insert(auditLog).values({ actorId: null, action: 'user.bootstrap_admin', entity: 'user', entityId: u!.id, before: null, after: { email: email.toLowerCase(), role: 'admin' } });
    done.push(`compte Admin ${email.toLowerCase()} (changez le mot de passe après la première connexion et retirez BOOTSTRAP_ADMIN_PASSWORD)`);
  }
  await ensureReferenceData(db);
  console.log(done.length ? `Initialisation : ${done.join(' ; ')}.` : 'Initialisation : rien à faire, la base est déjà prête.');
} finally {
  await pool.end();
}
