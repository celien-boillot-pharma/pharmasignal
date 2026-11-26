/** What a connector run produces. The sync engine (packages/db) applies it; adapters never touch the DB. */

export interface OrgUpsert {
  finessEt: string;
  finessEj: string | null;
  siret: string | null;
  siren: string | null;
  name: string;
  legalName: string | null;
  addressLine: string | null;
  postalCode: string | null;
  city: string | null;
  inseeCode: string | null;
  department: string | null;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  status: 'active' | 'closed';
  openedAt: string | null;
  closedAt: string | null;
  category: string;
}

export interface SuppressionFact {
  listKey: string;
  /** At least one identifier; matched in order finess → siret → hubspot id → email. */
  finess?: string | null;
  siret?: string | null;
  hubspotCompanyId?: string | null;
  email?: string | null;
  reason: string;
  externalRef: string;
}

export interface LinkFact {
  finess?: string | null;
  siret?: string | null;
  hubspotCompanyId: string;
}

export interface SyncOutput {
  organizations: OrgUpsert[];
  suppressions: SuppressionFact[];
  /** Lists fully owned by this run: entries of these lists from this source that are not re-emitted get removed. */
  ownedLists: string[];
  links: LinkFact[];
  read: number;
  notes: string[];
}

export const emptyOutput = (): SyncOutput => ({ organizations: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [] });

export interface ConnectorContext {
  secrets: Record<string, string>;
  config: Record<string, unknown>;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  log?: (msg: string) => void;
}

export interface HealthResult {
  ok: boolean;
  message: string;
  /** Data discovered from the source (pipelines, tools, fields…) to help configure mappings. */
  discovered?: Record<string, unknown>;
}

export interface ConnectorAdapter {
  key: string;
  health(ctx: ConnectorContext): Promise<HealthResult>;
  run(ctx: ConnectorContext): Promise<SyncOutput>;
}
