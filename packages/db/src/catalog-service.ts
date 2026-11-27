import { and, eq, sql } from 'drizzle-orm';
import { CONNECTOR_CATALOG } from '@pg/shared';
import type { Db } from './index.js';
import { connectors, credentials } from './schema.js';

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
    if (row.mode !== mode || ((emptyCfg || retarget) && Object.keys(defaults).length)) {
      await db
        .update(connectors)
        .set({ mode, label: row.label === c.label ? row.label : c.label, ...((emptyCfg || retarget) && Object.keys(defaults).length ? { config: defaults } : {}) })
        .where(and(eq(connectors.key, c.key), sql`true`));
      changed.push(c.key);
    }
  }
  return changed;
}
