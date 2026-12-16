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
  /** Any format: matched on the last 9 digits against pharmacy and contact phones. */
  phone?: string | null;
  reason: string;
  externalRef: string;
  /** Additive facts only (not re-synchronized): expiry in days, e.g. inbound leads 30 d. */
  ttlDays?: number | null;
}

export interface ContactUpsert {
  finess: string;
  rpps: string | null;
  firstName: string | null;
  lastName: string | null;
  role: 'titulaire' | 'co_titulaire' | 'adjoint' | 'preparateur' | 'autre';
  email: string | null;
  phone: string | null;
  isDecisionMaker: boolean;
}

export interface SignalFact {
  typeKey: string;
  occurredAt: string;
  finess?: string | null;
  siret?: string | null;
  email?: string | null;
  phone?: string | null;
  /**
   * A person's full name (LinkedIn): matched last, on contacts' « first last » (accents, case and punctuation ignored),
   * only when the name designates a single pharmacy.
   */
  personName?: string | null;
  /** Free text used for identity review when no organization matches (e.g. pharmacy name). */
  label?: string | null;
  evidence: { excerpt?: string; url?: string; value?: string };
  dedupKey: string;
  confidence?: number;
  /** false = not sent to the identity review queue when unmatched (follow-up facts of an already reviewed booking). */
  reviewIfUnmatched?: boolean;
}

export interface LinkFact {
  finess?: string | null;
  siret?: string | null;
  hubspotCompanyId: string;
}

export interface MeetingFact {
  externalId: string;
  eventUri: string | null;
  eventName: string;
  hostName: string | null;
  startTime: string;
  endTime: string | null;
  status: 'active' | 'canceled';
  noShow: boolean;
  rescheduled: boolean;
  inviteeName: string | null;
  email: string | null;
  phone: string | null;
  pharmacyName: string | null;
  bookedAt: string;
  canceledAt: string | null;
  canceledBy: string | null;
  utm: Record<string, string | null>;
}

/**
 * Facts about an organization from a reference source (RPPS counts, company registry). Only the given fields are
 * written, with their provenance. People's names are never carried: the registry managers travel as a hash only.
 */
export interface OrgFact {
  finess?: string | null;
  /** SIRET (14) or SIREN (9). */
  siret?: string | null;
  pharmacistCount?: number;
  lastRevenue?: number;
  revenueYear?: number;
  headcountRange?: string | null;
  /** SHA-256 of the sorted list of registered managers: a change means a new manager (new owner). */
  managersHash?: string;
  /** Date the registry last changed (when known), used as the date of a « new manager » signal. */
  managersChangedAt?: string | null;
  /** Fiscal year end, MM-DD (from the latest accounts filing). */
  fiscalYearEnd?: string;
  /** The closing date (YYYY-MM-DD) it was read from, kept as provenance. */
  fiscalYearClosedOn?: string;
  /** A person running the company is 60 or older (the age itself is never carried). */
  seniorManager?: boolean;
}

/**
 * An email known to belong to a pharmacy (CRM contact attached to a company, lemlist lead with a FINESS). Stored as a
 * non decision-maker contact, so that simulator / form submissions carrying only an email match on their own.
 */
export interface KnownEmail {
  email: string;
  finess?: string | null;
  siret?: string | null;
  hubspotCompanyId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  hubspotContactId?: string | null;
  lemlistLeadId?: string | null;
}

/**
 * A growth meeting (ADR 0018) as recorded in HubSpot by Pharmagreen's workflows: contact with « Apporteur RDV », the
 * Calendly used (segment), the booking date and the Calendly UTMs. One per contact (HubSpot keeps the latest booking).
 */
export interface GrowthMeetingFact {
  hubspotContactId: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  hubspotCompanyId: string | null;
  apporteur: string;
  segment: 'pharmacie' | 'association' | null;
  bookedAt: string;
  canal: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  plannedBy: string | null;
  /** Date the contact became a customer (HubSpot « closedate »), if any. */
  customerAt: string | null;
}

export interface SyncOutput {
  organizations: OrgUpsert[];
  contacts: ContactUpsert[];
  signals: SignalFact[];
  suppressions: SuppressionFact[];
  /** Lists fully owned by this run: entries of these lists from this source that are not re-emitted get removed. */
  ownedLists: string[];
  links: LinkFact[];
  /** Bookings (Calendly): upserted by externalId, state mirrors the source. */
  meetings?: MeetingFact[];
  /** With meetings: the « RDV planifié » blacklist is rebuilt from the meetings table (start + N days). */
  meetingFreezeDays?: number;
  /** Reference facts on organizations (pharmacist count, revenue, registry managers). */
  orgFacts?: OrgFact[];
  /** Emails known to belong to a pharmacy (stored as non decision-maker contacts). */
  knownEmails?: KnownEmail[];
  /** Emails proven deliverable by an engagement (opened, clicked, replied, interested) → contacts marked « valid ». */
  deliveredEmails?: string[];
  /** Growth meetings (HubSpot): a full, authoritative list when present (rows absent from it are marked removed). */
  growthMeetings?: GrowthMeetingFact[];
  read: number;
  notes: string[];
}

export const emptyOutput = (): SyncOutput => ({ organizations: [], contacts: [], signals: [], suppressions: [], ownedLists: [], links: [], read: 0, notes: [] });

/** Persistent incremental cursor, stored in `connectors.cursor`. */
export type Cursor = Record<string, unknown> | null;

export interface ConnectorContext {
  secrets: Record<string, string>;
  config: Record<string, unknown>;
  cursor?: Cursor;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  log?: (msg: string) => void;
  /** OAuth-capable servers (MCP authorization): encrypted store + callback URL. Absent = no OAuth. */
  oauth?: { store: import('./mcp-oauth.js').OAuthStore; redirectUrl: string };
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
  run(ctx: ConnectorContext): Promise<SyncOutput & { nextCursor?: Cursor }>;
}
