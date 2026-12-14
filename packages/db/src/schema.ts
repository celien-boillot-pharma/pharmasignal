import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { Contribution, EnrichmentFact, EnrichmentHook, HardTriggerResult, ScoringConfig } from '@pg/shared';

const id = () => uuid('id').primaryKey().defaultRandom();
const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};
const softDelete = { deletedAt: timestamp('deleted_at', { withTimezone: true }) };

// ─── Auth & audit ──────────────────────────────────────────────────────────────

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    /** Permission level (what the user may do). Kept in sync with the level of `roleId` when one is set. */
    role: text('role', { enum: ['admin', 'growth', 'reader'] }).notNull(),
    /** Custom role (ADR 0019): which pages the user sees. Null = every page allowed by the level. */
    roleId: uuid('role_id').references((): AnyPgColumn => appRoles.id),
    /** Per-user exceptions: pages hidden for this person on top of the role. */
    hiddenPages: text('hidden_pages').array().notNull().default(sql`'{}'::text[]`),
    isActive: boolean('is_active').notNull().default(true),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`)],
);

/** Custom roles (ADR 0019): a permission level plus the pages people with this role see. */
export const appRoles = pgTable(
  'app_roles',
  {
    id: id(),
    label: text('label').notNull(),
    description: text('description'),
    level: text('level', { enum: ['admin', 'growth', 'reader'] }).notNull(),
    /** Visible page keys (see APP_PAGES). Ignored for the admin level, which always sees everything. */
    pages: text('pages').array().notNull().default(sql`'{}'::text[]`),
    /** Built-in role (Admin, Growth, Lecture): can be edited but not deleted. */
    isSystem: boolean('is_system').notNull().default(false),
    ...timestamps,
  },
  (t) => [uniqueIndex('app_roles_label_lower_uq').on(sql`lower(${t.label})`)],
);

export const sessions = pgTable(
  'sessions',
  {
    /** sha256 of the opaque session token (the token itself is only in the cookie). */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    actorId: uuid('actor_id').references(() => users.id),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: text('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('audit_created_idx').on(t.createdAt)],
);

// ─── Core entities ─────────────────────────────────────────────────────────────

export const organizations = pgTable(
  'organizations',
  {
    id: id(),
    type: text('type', { enum: ['pharmacy', 'association'] }).notNull().default('pharmacy'),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    normalizedName: text('normalized_name').notNull(),
    finessEt: text('finess_et'),
    finessEj: text('finess_ej'),
    siret: text('siret'),
    siren: text('siren'),
    nafCode: text('naf_code'),
    nafVersion: text('naf_version'),
    addressLine: text('address_line'),
    postalCode: text('postal_code'),
    city: text('city'),
    inseeCode: text('insee_code'),
    department: text('department'),
    region: text('region'),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    phone: text('phone'),
    website: text('website'),
    emailGeneric: text('email_generic'),
    groupement: text('groupement'),
    status: text('status', { enum: ['active', 'closed', 'unknown'] }).notNull().default('active'),
    openedAt: date('opened_at'),
    closedAt: date('closed_at'),
    fiscalYearEnd: text('fiscal_year_end'),
    lastRevenue: numeric('last_revenue', { mode: 'number' }),
    revenueYear: integer('revenue_year'),
    headcountRange: text('headcount_range'),
    pharmacistCount: integer('pharmacist_count'),
    hubspotCompanyId: text('hubspot_company_id'),
    airtableRecordId: text('airtable_record_id'),
    lemlistCompanyId: text('lemlist_company_id'),
    customerStatus: text('customer_status', { enum: ['prospect', 'client', 'ex_client'] }).notNull().default('prospect'),
    dataQualityScore: integer('data_quality_score'),
    mergedIntoId: uuid('merged_into_id'),
    /** Pharmagreen clients within the configured radius (ADR 0012). Recomputed after every sync cycle. */
    nearbyPartnersCount: integer('nearby_partners_count'),
    nearbyPartnerIds: uuid('nearby_partner_ids').array(),
    nearestPartnerKm: doublePrecision('nearest_partner_km'),
    nearestPartnerCity: text('nearest_partner_city'),
    /** Clients in the same department (fallback when coordinates are missing). */
    departmentPartnersCount: integer('department_partners_count'),
    nearbyComputedAt: timestamp('nearby_computed_at', { withTimezone: true }),
    /** SHA-256 of the registered managers (company registry); names are never stored. */
    managersHash: text('managers_hash'),
    /** Fictitious demo row (seed). Real rows come from connectors (FINESS, HubSpot…). */
    isDemo: boolean('is_demo').notNull().default(false),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex('org_finess_et_uq').on(t.finessEt).where(sql`${t.finessEt} is not null and ${t.deletedAt} is null`),
    // Not unique: the real FINESS feed has SIRETs shared by several establishments (docs/SOURCES.md, FINESS risks).
    index('org_siret_idx').on(t.siret),
    index('org_hubspot_idx').on(t.hubspotCompanyId),
    index('org_siren_idx').on(t.siren),
    index('org_department_idx').on(t.department),
    index('org_name_trgm_idx').using('gin', sql`${t.normalizedName} gin_trgm_ops`),
  ],
);

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    firstName: text('first_name'),
    lastName: text('last_name'),
    role: text('role', { enum: ['titulaire', 'co_titulaire', 'adjoint', 'preparateur', 'autre'] }).notNull(),
    rpps: text('rpps'),
    email: text('email'),
    emailStatus: text('email_status', { enum: ['valid', 'risky', 'invalid', 'unknown'] }).notNull().default('unknown'),
    phone: text('phone'),
    linkedinUrl: text('linkedin_url'),
    isDecisionMaker: boolean('is_decision_maker').notNull().default(false),
    startedRoleAt: date('started_role_at'),
    hubspotContactId: text('hubspot_contact_id'),
    lemlistLeadId: text('lemlist_lead_id'),
    optOut: boolean('opt_out').notNull().default(false),
    optOutAt: timestamp('opt_out_at', { withTimezone: true }),
    optOutSource: text('opt_out_source'),
    mergedIntoId: uuid('merged_into_id'),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    index('contacts_org_idx').on(t.organizationId),
    index('contacts_email_idx').on(sql`lower(${t.email})`),
  ],
);

export const fieldProvenance = pgTable(
  'field_provenance',
  {
    id: id(),
    entity: text('entity', { enum: ['organization', 'contact'] }).notNull(),
    entityId: uuid('entity_id').notNull(),
    field: text('field').notNull(),
    value: text('value'),
    source: text('source').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
    confidence: doublePrecision('confidence').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('prov_entity_idx').on(t.entity, t.entityId, t.field)],
);

// ─── Ingestion ─────────────────────────────────────────────────────────────────

export const rawEvents = pgTable(
  'raw_events',
  {
    id: id(),
    source: text('source').notNull(),
    externalId: text('external_id'),
    payload: jsonb('payload').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    idempotencyHash: text('idempotency_hash').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
  },
  (t) => [uniqueIndex('raw_events_idem_uq').on(t.idempotencyHash), index('raw_events_unprocessed_idx').on(t.processedAt)],
);

export const connectors = pgTable('connectors', {
  key: text('key').primaryKey(),
  label: text('label').notNull(),
  kind: text('kind', { enum: ['builtin', 'mcp'] }).notNull().default('builtin'),
  /** Non-secret configuration (mappings, base ids, MCP url…). Secrets live in `credentials`. */
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  /** Last health-check discovery (pipelines, fields, tools…). */
  discovered: jsonb('discovered').$type<Record<string, unknown>>(),
  lastTestAt: timestamp('last_test_at', { withTimezone: true }),
  lastTestOk: boolean('last_test_ok'),
  lastTestMessage: text('last_test_message'),
  enabled: boolean('enabled').notNull().default(false),
  mode: text('mode', { enum: ['mock', 'live'] }).notNull().default('mock'),
  scheduleCron: text('schedule_cron'),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
  lastError: text('last_error'),
  cursor: jsonb('cursor'),
  quotaUsed: integer('quota_used').notNull().default(0),
  ...timestamps,
});

export const syncRuns = pgTable(
  'sync_runs',
  {
    id: id(),
    connectorKey: text('connector_key').notNull(),
    job: text('job').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: text('status', { enum: ['running', 'success', 'failed'] }).notNull().default('running'),
    readCount: integer('read_count').notNull().default(0),
    createdCount: integer('created_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    errorCount: integer('error_count').notNull().default(0),
    estimatedCost: numeric('estimated_cost', { mode: 'number' }).notNull().default(0),
    error: text('error'),
    trigger: text('trigger', { enum: ['schedule', 'manual'] }).notNull().default('manual'),
    details: jsonb('details').$type<{ notes?: string[]; removed?: number; unmatched?: number; unmatchedSample?: string[]; organizationsCreated?: number; organizationsUpdated?: number; closed?: number; contactsCreated?: number; signalsCreated?: number; pendingReview?: number; meetings?: number }>(),
  },
  (t) => [index('sync_runs_connector_idx').on(t.connectorKey, t.startedAt)],
);

/** Third-party secrets, AES-256-GCM encrypted. Never returned in clear to the front. */
export const credentials = pgTable('credentials', {
  key: text('key').primaryKey(),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  keyId: text('key_id').notNull(),
  last4: text('last4').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id),
  ...timestamps,
});

// ─── Signals & scoring ─────────────────────────────────────────────────────────

export const scoringConfigs = pgTable(
  'scoring_configs',
  {
    version: integer('version').primaryKey(),
    config: jsonb('config').$type<ScoringConfig>().notNull(),
    active: boolean('active').notNull().default(false),
    note: text('note'),
    createdBy: uuid('created_by').references(() => users.id),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('scoring_configs_one_active').on(t.active).where(sql`${t.active}`)],
);

export const signals = pgTable(
  'signals',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    signalTypeKey: text('signal_type_key').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    source: text('source').notNull(),
    evidence: jsonb('evidence').$type<{ url?: string; excerpt?: string; value?: string }>().notNull().default({}),
    confidence: doublePrecision('confidence').notNull().default(1),
    reviewStatus: text('review_status', { enum: ['auto', 'pending', 'accepted', 'rejected'] }).notNull().default('auto'),
    rawEventId: uuid('raw_event_id').references(() => rawEvents.id),
    dedupKey: text('dedup_key').notNull(),
  },
  (t) => [
    uniqueIndex('signals_dedup_uq').on(t.dedupKey),
    index('signals_org_time_idx').on(t.organizationId, t.occurredAt),
    index('signals_detected_idx').on(t.detectedAt),
  ],
);

export const scores = pgTable(
  'scores',
  {
    organizationId: uuid('organization_id')
      .primaryKey()
      .references(() => organizations.id),
    fit: integer('fit').notNull(),
    intent: integer('intent').notNull(),
    intentRaw: doublePrecision('intent_raw').notNull(),
    total: integer('total').notNull(),
    temperature: text('temperature', { enum: ['hot', 'warm', 'cold'] }).notNull(),
    excluded: boolean('excluded').notNull().default(false),
    hardTriggers: jsonb('hard_triggers').$type<HardTriggerResult[]>().notNull(),
    explanation: jsonb('explanation').$type<Contribution[]>().notNull(),
    topSignalKey: text('top_signal_key'),
    topSignalAt: timestamp('top_signal_at', { withTimezone: true }),
    configVersion: integer('config_version').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('scores_temp_total_idx').on(t.temperature, t.total)],
);

export const scoreHistory = pgTable(
  'score_history',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    day: date('day').notNull(),
    fit: integer('fit').notNull(),
    intent: integer('intent').notNull(),
    total: integer('total').notNull(),
    temperature: text('temperature').notNull(),
    configVersion: integer('config_version').notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.day] })],
);

// ─── Suppression (blacklists) ──────────────────────────────────────────────────

export const suppressionLists = pgTable('suppression_lists', {
  key: text('key').primaryKey(),
  label: text('label').notNull(),
  scope: text('scope', { enum: ['org', 'contact', 'email', 'domain'] }).notNull(),
  defaultTtlDays: integer('default_ttl_days'),
  isPermanent: boolean('is_permanent').notNull().default(false),
  description: text('description').notNull().default(''),
  ...timestamps,
});

export const suppressionRules = pgTable('suppression_rules', {
  id: id(),
  name: text('name').notNull(),
  source: text('source', { enum: ['hubspot', 'airtable', 'lemlist', 'brevo', 'calendly', 'internal'] }).notNull(),
  condition: jsonb('condition').notNull(),
  action: text('action', { enum: ['add', 'remove'] }).notNull().default('add'),
  targetListKey: text('target_list_key')
    .notNull()
    .references(() => suppressionLists.key),
  ttlDays: integer('ttl_days'),
  enabled: boolean('enabled').notNull().default(false),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id),
  ...timestamps,
});

export const suppressionEntries = pgTable(
  'suppression_entries',
  {
    id: id(),
    listKey: text('list_key')
      .notNull()
      .references(() => suppressionLists.key),
    organizationId: uuid('organization_id').references(() => organizations.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    email: text('email'),
    domain: text('domain'),
    reason: text('reason').notNull(),
    source: text('source').notNull(),
    ruleId: uuid('rule_id').references(() => suppressionRules.id),
    /** Stable id of the fact in the source (e.g. `deal:123:456`), for re-sync. */
    externalRef: text('external_ref'),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedReason: text('removed_reason'),
    addedBy: uuid('added_by').references(() => users.id),
  },
  (t) => [
    index('supp_org_idx').on(t.organizationId).where(sql`${t.removedAt} is null`),
    index('supp_contact_idx').on(t.contactId).where(sql`${t.removedAt} is null`),
    index('supp_email_idx').on(sql`lower(${t.email})`).where(sql`${t.removedAt} is null`),
    index('supp_source_list_idx').on(t.source, t.listKey).where(sql`${t.removedAt} is null`),
  ],
);

// ─── Lists, personalization, pushes (phases 6-7, schema ready) ─────────────────

export const personalizationTemplates = pgTable('personalization_templates', {
  id: id(),
  name: text('name').notNull(),
  prompt: text('prompt').notNull(),
  fewShots: jsonb('few_shots').notNull().default([]),
  guardrails: jsonb('guardrails').notNull().default({}),
  ...timestamps,
});

export const lists = pgTable('lists', {
  id: id(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  definition: jsonb('definition').notNull(),
  refresh: text('refresh', { enum: ['manual', 'every_run'] }).notNull().default('every_run'),
  personalizationTemplateId: uuid('personalization_template_id').references(() => personalizationTemplates.id),
  lemlistCampaignId: text('lemlist_campaign_id'),
  ownerId: uuid('owner_id').references(() => users.id),
  ...timestamps,
  ...softDelete,
});

export const listMemberships = pgTable(
  'list_memberships',
  {
    id: id(),
    listId: uuid('list_id')
      .notNull()
      .references(() => lists.id),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
    exitedAt: timestamp('exited_at', { withTimezone: true }),
    triggerSignalId: uuid('trigger_signal_id').references(() => signals.id),
  },
  (t) => [index('list_members_list_idx').on(t.listId).where(sql`${t.exitedAt} is null`)],
);

export const pushBatches = pgTable('push_batches', {
  id: id(),
  listId: uuid('list_id').references(() => lists.id),
  lemlistCampaignId: text('lemlist_campaign_id').notNull(),
  status: text('status', {
    enum: ['draft', 'pending_review', 'approved', 'pushing', 'pushed', 'partially_failed', 'cancelled'],
  })
    .notNull()
    .default('draft'),
  createdBy: uuid('created_by').references(() => users.id),
  approvedBy: uuid('approved_by').references(() => users.id),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  itemCount: integer('item_count').notNull().default(0),
  dryRun: boolean('dry_run').notNull().default(true),
  /** Batch prepared by a scenario (ADR 0009); `autoApproved` = approved by an « Auto » scenario under its triple lock (ADR 0011). */
  scenarioId: uuid('scenario_id'),
  autoApproved: boolean('auto_approved').notNull().default(false),
  ...timestamps,
});

export const pushItems = pgTable(
  'push_items',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => pushBatches.id),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id),
    variables: jsonb('variables').notNull(),
    excluded: boolean('excluded').notNull().default(false),
    exclusionReason: text('exclusion_reason'),
    status: text('status', { enum: ['pending', 'pushed', 'failed', 'deferred', 'skipped'] }).notNull().default('pending'),
    lemlistResponse: jsonb('lemlist_response'),
    error: text('error'),
    ...timestamps,
  },
  (t) => [uniqueIndex('push_items_batch_contact_uq').on(t.batchId, t.contactId)],
);

export const llmCalls = pgTable('llm_calls', {
  id: id(),
  model: text('model').notNull(),
  purpose: text('purpose').notNull(),
  entityId: uuid('entity_id'),
  promptHash: text('prompt_hash').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costUsd: numeric('cost_usd', { mode: 'number' }).notNull().default(0),
  status: text('status').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Identity review (ADR 0002) ────────────────────────────────────────────────

export const identityMatches = pgTable(
  'identity_matches',
  {
    id: id(),
    source: text('source').notNull(),
    externalId: text('external_id'),
    externalLabel: text('external_label').notNull(),
    externalData: jsonb('external_data').$type<Record<string, string | null>>().notNull().default({}),
    candidateOrgId: uuid('candidate_org_id').references(() => organizations.id),
    method: text('method', { enum: ['finess', 'siret', 'siren_cp', 'phone', 'domain', 'fuzzy', 'email'] }).notNull(),
    confidence: doublePrecision('confidence').notNull(),
    status: text('status', { enum: ['pending', 'accepted', 'rejected', 'new_org'] }).notNull().default('pending'),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('identity_matches_status_idx').on(t.status, t.confidence)],
);

/** Small key/value store for system state (worker heartbeat…). */
export const systemState = pgTable('system_state', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ─── Meetings (Calendly, read-only, ADR 0008) ─────────────────────────────────

/**
 * One row per booking (Calendly invitee). State mirrors the source (re-read every 5 min + signed webhook).
 * Free-text answers are NOT stored (data minimisation): only pharmacy name and phone.
 */
export const meetings = pgTable(
  'meetings',
  {
    id: id(),
    source: text('source').notNull(),
    /** Invitee URI in Calendly: stable, unique per booking. */
    externalId: text('external_id').notNull(),
    eventUri: text('event_uri'),
    eventName: text('event_name').notNull(),
    hostName: text('host_name'),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }),
    status: text('status', { enum: ['active', 'canceled'] }).notNull(),
    noShow: boolean('no_show').notNull().default(false),
    rescheduled: boolean('rescheduled').notNull().default(false),
    inviteeName: text('invitee_name'),
    inviteeEmail: text('invitee_email'),
    inviteePhone: text('invitee_phone'),
    pharmacyName: text('pharmacy_name'),
    organizationId: uuid('organization_id').references(() => organizations.id),
    bookedAt: timestamp('booked_at', { withTimezone: true }).notNull(),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    canceledBy: text('canceled_by'),
    utm: jsonb('utm').$type<Record<string, string | null>>().notNull().default({}),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('meetings_source_external_uq').on(t.source, t.externalId),
    index('meetings_start_idx').on(t.startTime),
    index('meetings_booked_idx').on(t.bookedAt),
    index('meetings_org_idx').on(t.organizationId),
    index('meetings_email_idx').on(sql`lower(${t.inviteeEmail})`),
  ],
);

// ─── Scenarios (ADR 0009) ──────────────────────────────────────────────────────

export const scenarios = pgTable('scenarios', {
  id: id(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  /** Condition DSL (same as lists), validated by `scenarioInputSchema`. */
  condition: jsonb('condition').notNull(),
  mode: text('mode', { enum: ['shadow', 'manual', 'semi_auto', 'auto'] }).notNull().default('shadow'),
  enabled: boolean('enabled').notNull().default(false),
  /** The scenario's own list (definition = condition, blacklists excluded, reachable decision maker). */
  listId: uuid('list_id')
    .notNull()
    .references(() => lists.id),
  lemlistCampaignId: text('lemlist_campaign_id'),
  dailyCap: integer('daily_cap').notNull().default(20),
  cooldownDays: integer('cooldown_days').notNull().default(90),
  /** Enrich handled pharmacies with Claude (ADR 0010). */
  enrich: boolean('enrich').notNull().default(false),
  createdBy: uuid('created_by').references(() => users.id),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  lastRunSummary: jsonb('last_run_summary').$type<{ matched: number; handled: number; skippedCap: number; batchId: string | null; mode: string }>(),
  ...timestamps,
  ...softDelete,
});

/** Journal: one row per account handled (or that would have been, in shadow mode). Also the cooldown memory. */
export const scenarioEvents = pgTable(
  'scenario_events',
  {
    id: id(),
    scenarioId: uuid('scenario_id')
      .notNull()
      .references(() => scenarios.id),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    mode: text('mode', { enum: ['shadow', 'manual', 'semi_auto', 'auto'] }).notNull(),
    action: text('action', { enum: ['would_handle', 'added', 'batch_prepared', 'skipped_cap', 'auto_pushed', 'sent_to_review'] }).notNull(),
    batchId: uuid('batch_id').references(() => pushBatches.id),
    detail: text('detail'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('scenario_events_scenario_idx').on(t.scenarioId, t.createdAt), index('scenario_events_org_idx').on(t.scenarioId, t.organizationId)],
);

// ─── Enrichment with Claude (ADR 0010) ─────────────────────────────────────────

export const enrichments = pgTable(
  'enrichments',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id),
    contactId: uuid('contact_id').references(() => contacts.id),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed', 'skipped_budget'] }).notNull().default('queued'),
    trigger: text('trigger', { enum: ['manual', 'scenario'] }).notNull(),
    scenarioId: uuid('scenario_id').references(() => scenarios.id),
    requestedBy: uuid('requested_by').references(() => users.id),
    /** Sourced facts; the user can keep or discard each one. */
    facts: jsonb('facts').$type<EnrichmentFact[]>().notNull().default([]),
    hook: jsonb('hook').$type<EnrichmentHook | null>(),
    website: text('website'),
    droppedUnsourced: integer('dropped_unsourced').notNull().default(0),
    costUsd: numeric('cost_usd', { mode: 'number' }).notNull().default(0),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('enrichments_org_idx').on(t.organizationId, t.createdAt), index('enrichments_status_idx').on(t.status, t.createdAt)],
);

// ─── Cross-sell Exp-Easy (ADR 0015) — our clients only, read from Airtable; follow-up lives here, never in Airtable ──

export const crosssellAccounts = pgTable(
  'crosssell_accounts',
  {
    id: id(),
    airtableRecordId: text('airtable_record_id').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id),
    name: text('name').notNull(),
    city: text('city'),
    department: text('department'),
    groupement: text('groupement'),
    siren: text('siren'),
    contactName: text('contact_name'),
    email: text('email'),
    phone: text('phone'),
    metrics: jsonb('metrics').notNull(),
    score: integer('score').notNull().default(0),
    tier: text('tier', { enum: ['prioritaire', 'a_travailler', 'plus_tard', 'exclu'] }).notNull().default('plus_tard'),
    explanation: jsonb('explanation').notNull().default([]),
    angle: text('angle'),
    /** Team follow-up (Laurent): stored in the platform only. */
    followUp: text('follow_up', { enum: ['a_appeler', 'appele', 'repondu', 'pas_repondu', 'rdv', 'essai', 'client', 'pas_interesse'] }),
    followUpNote: text('follow_up_note'),
    followUpBy: uuid('follow_up_by').references(() => users.id),
    followUpAt: timestamp('follow_up_at', { withTimezone: true }),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex('crosssell_airtable_uq').on(t.airtableRecordId), index('crosssell_score_idx').on(t.score)],
);

/** Groupement health (ADR 0016): partner groupements read from Airtable (read only), scored; follow-up kept here. */
export const groupementHealth = pgTable(
  'groupement_health',
  {
    id: id(),
    airtableRecordId: text('airtable_record_id').notNull(),
    name: text('name').notNull(),
    comment: text('comment'),
    metrics: jsonb('metrics').notNull(),
    /** Our pharmacies in the groupement, with their state (active / ralenti / endormie / jamais) for the drill-down. */
    pharmacies: jsonb('pharmacies').notNull().default([]),
    score: integer('score').notNull().default(50),
    tier: text('tier', { enum: ['action', 'a_surveiller', 'sain', 'petit'] }).notNull().default('petit'),
    alerts: jsonb('alerts').notNull().default([]),
    explanation: jsonb('explanation').notNull().default([]),
    action: text('action'),
    potential: integer('potential'),
    followUp: text('follow_up', { enum: ['contacte', 'plan_action', 'ras'] }),
    followUpNote: text('follow_up_note'),
    followUpBy: uuid('follow_up_by').references(() => users.id),
    followUpAt: timestamp('follow_up_at', { withTimezone: true }),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex('groupement_health_airtable_uq').on(t.airtableRecordId), index('groupement_health_score_idx').on(t.score)],
);

/** Growth meetings (ADR 0018), mirrored from HubSpot (contacts with « Apporteur RDV »). Read only from the tool side. */
export const growthMeetings = pgTable(
  'growth_meetings',
  {
    id: id(),
    hubspotContactId: text('hubspot_contact_id').notNull(),
    email: text('email'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    companyName: text('company_name'),
    hubspotCompanyId: text('hubspot_company_id'),
    organizationId: uuid('organization_id').references(() => organizations.id),
    apporteur: text('apporteur').notNull(),
    segment: text('segment', { enum: ['pharmacie', 'association'] }),
    bookedAt: timestamp('booked_at', { withTimezone: true }).notNull(),
    canal: text('canal'),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    utmContent: text('utm_content'),
    utmTerm: text('utm_term'),
    plannedBy: text('planned_by'),
    customerAt: timestamp('customer_at', { withTimezone: true }),
    /** Manual correction of the attribution { family, detail, call }, audited. Wins over the rules. */
    override: jsonb('override'),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex('growth_meetings_contact_uq').on(t.hubspotContactId), index('growth_meetings_booked_idx').on(t.bookedAt)],
);

/** Saved views of « Résultats growth »: a name and filters, personal or shared with the team. */
export const growthViews = pgTable(
  'growth_views',
  {
    id: id(),
    name: text('name').notNull(),
    ownerId: uuid('owner_id').notNull().references(() => users.id),
    shared: boolean('shared').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    filters: jsonb('filters').notNull(),
    ...timestamps,
  },
  (t) => [index('growth_views_owner_idx').on(t.ownerId)],
);

// ─── Actions sent to HubSpot (ADR 0020) ────────────────────────────────────────
/** One « Envoyer vers HubSpot » click: the action, its settings, who sent it and the outcome. */
export const hubspotActionBatches = pgTable(
  'hubspot_action_batches',
  {
    id: id(),
    /** Page the selection came from (crosssell for now). */
    source: text('source').notNull(),
    kind: text('kind', { enum: ['task', 'note'] }).notNull(),
    /** Task type, owner, due date, priority, subject and body templates… (no secret, no personal data beyond ids). */
    params: jsonb('params').notNull(),
    dryRun: boolean('dry_run').notNull(),
    createdBy: uuid('created_by').references(() => users.id),
    counts: jsonb('counts').notNull().default({}),
    ...timestamps,
  },
  (t) => [index('hubspot_action_batches_created_idx').on(t.createdAt)],
);

export const hubspotActionItems = pgTable(
  'hubspot_action_items',
  {
    id: id(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => hubspotActionBatches.id, { onDelete: 'cascade' }),
    /** Row of the source page (crosssell_accounts.id…). */
    sourceId: uuid('source_id').notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id),
    hubspotCompanyId: text('hubspot_company_id'),
    hubspotContactId: text('hubspot_contact_id'),
    /** Same action on the same target → skipped for a while (see DEDUP_DAYS). */
    dedupKey: text('dedup_key').notNull(),
    /** pending = recorded before the HubSpot call; unknown = no clear answer (may exist in HubSpot). Both block a resend. */
    status: text('status', { enum: ['sent', 'simulated', 'skipped', 'failed', 'unknown', 'pending'] }).notNull(),
    reason: text('reason'),
    hubspotObjectId: text('hubspot_object_id'),
    ...timestamps,
  },
  (t) => [index('hubspot_action_items_batch_idx').on(t.batchId), index('hubspot_action_items_dedup_idx').on(t.dedupKey, t.status)],
);
