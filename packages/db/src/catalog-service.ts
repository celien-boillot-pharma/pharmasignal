import { and, desc, eq, sql } from 'drizzle-orm';
import { CONNECTOR_CATALOG, DEFAULT_SCORING_CONFIG, scoringConfigSchema } from '@pg/shared';
import type { Db } from './index.js';
import { auditLog, connectors, credentials, organizations, scores, scoringConfigs, suppressionLists } from './schema.js';
import { refreshPartnerProximity } from './proximity-service.js';
import { recomputeScores } from './scoring-service.js';

// Default read-only configs. IDs are not secrets; tokens are entered in the UI (encrypted).
export const DEFAULT_CONNECTOR_CONFIGS: Record<string, Record<string, unknown>> = {
  // Client base « pharmacies partenaires et donatrices » → clients_actifs.
  airtable: {
    baseId: 'appI8RJh0qCVKlA8o',
    tableId: 'tbl6dWnglWON0gBE5',
    finessField: '',
    siretField: 'SIREN',
    statusField: 'Statut',
    activeStatuses: [],
    statusMap: [],
    motifField: '',
    motifs: [],
    defaultListKey: 'clients_actifs',
  },
  // pharmagreen.fr — simulator and contact forms (roles reviewed in the UI after the first test).
  webflow: {
    siteId: '67a233df13c0bb1f8edf5d9b',
    forms: [
      { elementId: '0f87c0ab-b191-1412-ed36-451621e8a06b', name: 'Simulateur', pages: [], role: 'simulator' },
      { elementId: 'e7ab3505-4b0b-5be0-c206-5de1508b4c93', name: 'Simulateur suite campagne', pages: [], role: 'simulator' },
      { elementId: 'c2cd4b9a-1802-f51e-c502-5776b12ee744', name: 'Contact', pages: [], role: 'contact' },
    ],
    lookbackDays: 365,
    inboundExclusionDays: 30,
  },
  // Brevo list 30 « Simulateur – relance ».
  brevo: { simulatorListIds: [30], inboundExclusionDays: 30 },
};

const OLD_AIRTABLE_BLACKLIST_BASE = 'app5fH0NwiVEaRran';

/**
 * Idempotent: makes sure every built-in connector of the catalog has a row (new connectors appear after an
 * upgrade without reseeding), switches newly available ones to live, and fills empty configs with defaults.
 * Never enables a connector and never touches secrets.
 */
export async function ensureCatalogConnectors(db: Db): Promise<string[]> {
  const changed: string[] = [];
  const rows = new Map((await db.select().from(connectors)).map((r) => [r.key, r]));
  for (const c of CONNECTOR_CATALOG) {
    const row = rows.get(c.key);
    const defaults = DEFAULT_CONNECTOR_CONFIGS[c.key] ?? {};
    const mode = c.availability === 'available' ? ('live' as const) : ('mock' as const);
    if (!row) {
      await db.insert(connectors).values({ key: c.key, label: c.label, kind: 'builtin', scheduleCron: c.defaultCron, mode, enabled: false, config: defaults }).onConflictDoNothing();
      changed.push(c.key);
      continue;
    }
    const cfg = (row.config ?? {}) as Record<string, unknown>;
    const emptyCfg = Object.keys(cfg).length === 0;
    // One-off move of the main Airtable connector from the old blacklist base to the client base, only if never configured.
    let retarget = false;
    if (c.key === 'airtable' && cfg.baseId === OLD_AIRTABLE_BLACKLIST_BASE) {
      const [cred] = await db.select({ key: credentials.key }).from(credentials).where(eq(credentials.key, 'airtable:token'));
      retarget = !cred;
    }
    // A connector that just became available (planned → available) gets its real default frequency.
    const newlyLive = row.mode === 'mock' && mode === 'live' && !row.enabled && row.scheduleCron !== c.defaultCron;
    if (row.mode !== mode || newlyLive || ((emptyCfg || retarget) && Object.keys(defaults).length)) {
      await db
        .update(connectors)
        .set({ mode, label: row.label === c.label ? row.label : c.label, ...(newlyLive ? { scheduleCron: c.defaultCron } : {}), ...((emptyCfg || retarget) && Object.keys(defaults).length ? { config: defaults } : {}) })
        .where(and(eq(connectors.key, c.key), sql`true`));
      changed.push(c.key);
    }
  }
  return changed;
}

/** Blacklists added after the initial seed (created at startup if missing, never modified). */
export const ADDED_SUPPRESSION_LISTS = [
  {
    key: 'sequence_simulateur',
    label: 'Séquence simulateur en cours',
    scope: 'email' as const,
    defaultTtlDays: 8,
    isPermanent: false,
    description: 'Relance Brevo du simulateur (3 emails sur 7 jours) en cours : AUCUN email ni séquence. Blocage absolu, non contournable.',
  },
];

/**
 * Idempotent: creates missing blacklists, and adds signal types introduced by an upgrade to the scoring
 * configuration as a NEW version (audited, existing weights untouched), so scores stay explainable.
 */
export async function ensureReferenceData(db: Db): Promise<{ lists: string[]; signalTypes: string[] }> {
  const lists: string[] = [];
  for (const l of ADDED_SUPPRESSION_LISTS) {
    const r = await db.insert(suppressionLists).values(l).onConflictDoNothing().returning({ key: suppressionLists.key });
    if (r.length) lists.push(l.key);
  }
  const [active] = await db.select().from(scoringConfigs).where(eq(scoringConfigs.active, true)).limit(1);
  if (!active) return { lists, signalTypes: [] };
  const cfg = scoringConfigSchema.parse(active.config);
  // First run after the upgrade: compute partners nearby (no signal on a first computation, see proximity-service).
  const [uncomputed] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(organizations)
    .where(sql`${organizations.deletedAt} is null and ${organizations.nearbyComputedAt} is null`);
  const proximityDone = !!uncomputed?.n && (await refreshPartnerProximity(db), true);
  const known = new Set(cfg.signalTypes.map((t) => t.key));
  const missing = DEFAULT_SCORING_CONFIG.signalTypes.filter((t) => !known.has(t.key));
  if (!missing.length) {
    if (proximityDone) {
      await recomputeScores(db);
      return { lists, signalTypes: [] };
    }
    // Scores computed with an older configuration (e.g. after an automatic version bump) are recomputed once.
    const [stale] = await db.select({ n: sql<number>`count(*)::int` }).from(scores).where(sql`${scores.configVersion} <> ${active.version}`);
    if (stale?.n) await recomputeScores(db);
    return { lists, signalTypes: [] };
  }
  const [last] = await db.select({ v: scoringConfigs.version }).from(scoringConfigs).orderBy(desc(scoringConfigs.version)).limit(1);
  const version = (last?.v ?? 0) + 1;
  const next = { ...cfg, version, signalTypes: [...cfg.signalTypes, ...missing] };
  await db.transaction(async (tx) => {
    await tx.update(scoringConfigs).set({ active: false }).where(eq(scoringConfigs.active, true));
    await tx.insert(scoringConfigs).values({ version, config: next, active: true, note: `Mise à jour : nouveaux types de signaux (${missing.map((t) => t.label).join(', ')})`, activatedAt: new Date() });
    await tx.insert(auditLog).values({ actorId: null, action: 'scoring.add_signal_types', entity: 'scoring_config', entityId: String(version), before: { version: active.version }, after: { version, added: missing.map((t) => t.key) } });
  });
  await recomputeScores(db); // scores always state the configuration version they were computed with
  return { lists, signalTypes: missing.map((t) => t.key) };
}
