import { z } from 'zod';

/**
 * Connector catalog (pure metadata, shared by API, worker and web).
 * Every connector is READ-ONLY: the platform only reads external tools (CLAUDE.md §1, §5).
 */

export type ConnectorCategory = 'public' | 'crm' | 'outbound' | 'mcp' | 'ai';

export interface ConnectorFieldDef {
  key: string;
  label: string;
  type: 'secret' | 'text' | 'url';
  required: boolean;
  placeholder?: string;
  help?: string;
}

export interface ConnectorCatalogEntry {
  key: string;
  label: string;
  category: ConnectorCategory;
  /** available = adapter implemented; planned = shown on the map, implemented later. */
  availability: 'available' | 'planned';
  description: string;
  /** What this connector feeds in the platform. */
  feeds: string[];
  scopes: string[];
  docsUrl: string;
  fields: ConnectorFieldDef[];
  defaultCron: string | null;
}

export const CONNECTOR_CATEGORIES: Record<ConnectorCategory, string> = {
  public: 'Données publiques',
  crm: 'CRM & outils internes',
  outbound: 'Prospection',
  mcp: 'MCP & outils internes',
  ai: 'Intelligence artificielle',
};

export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    key: 'finess',
    label: 'FINESS',
    category: 'public',
    availability: 'available',
    description: 'Référentiel officiel de toutes les officines (flux quotidien data.gouv, catégorie 620). Ouvertures, fermetures, SIRET, adresses.',
    feeds: ['Référentiel des officines', 'Signal « ouverture d’officine »', 'Exclusion des officines fermées'],
    scopes: ['Aucun compte : données publiques (Licence Ouverte)'],
    docsUrl: 'https://www.data.gouv.fr/datasets/finess-structures-1/',
    fields: [],
    defaultCron: '0 5 * * *',
  },
  {
    key: 'hubspot',
    label: 'HubSpot',
    category: 'crm',
    availability: 'available',
    description: 'Lecture des entreprises (FINESS, SIRET, cycle de vie) et des transactions pour tenir à jour les blacklists clients, ex-clients et « en cours ».',
    feeds: ['Blacklist « Clients actifs »', 'Blacklist « Anciens clients »', 'Blacklist « En cours commercial »', 'Lien officine ↔ fiche HubSpot'],
    scopes: ['crm.objects.companies.read', 'crm.objects.deals.read', 'crm.schemas.companies.read', 'crm.objects.contacts.read (emails connus : rattache les simulations)'],
    docsUrl: 'https://developers.hubspot.com/docs/api-reference/crm-companies-v3/guide',
    fields: [{ key: 'token', label: 'Clé de service HubSpot', type: 'secret', required: true, help: 'HubSpot → Paramètres → Intégrations → Clés de service → Créer : ajoutez uniquement les scopes de lecture listés ci-dessous (les applications privées héritées ne sont plus créables).' }],
    defaultCron: '0 */4 * * *',
  },
  {
    key: 'airtable',
    label: 'Airtable',
    category: 'crm',
    availability: 'available',
    description: 'Lecture de la base « PROSPECTION – Blacklist officines » (et de toute table indexée par FINESS ou SIRET).',
    feeds: ['Blacklists selon le motif (client, en cours, refus, Pharmacall…)'],
    scopes: ['data.records:read', 'schema.bases:read (limité à la base)'],
    docsUrl: 'https://airtable.com/developers/web/api/list-records',
    fields: [
      { key: 'token', label: 'Personal Access Token (ou OAuth ci-dessous)', type: 'secret', required: false, placeholder: 'pat…', help: 'Scopes data.records:read + schema.bases:read, accès limité à la base concernée. Inutile si vous vous connectez par OAuth.' },
      { key: 'oauthClientId', label: 'OAuth : Client ID de l’intégration', type: 'text', required: false, placeholder: '…', help: 'airtable.com/create/oauth → enregistrez l’intégration avec l’URL de retour affichée ci-dessous et les seuls scopes data.records:read + schema.bases:read.' },
      { key: 'oauthClientSecret', label: 'OAuth : Client secret (si généré)', type: 'secret', required: false, help: 'Optionnel. Airtable recommande d’en générer un quand les jetons sont demandés par un serveur.' },
      { key: 'baseId', label: 'ID de la base', type: 'text', required: true, placeholder: 'app…' },
      { key: 'tableId', label: 'ID ou nom de la table', type: 'text', required: true, placeholder: 'tbl… ou Officines' },
    ],
    defaultCron: '15 */4 * * *',
  },
  {
    key: 'webflow',
    label: 'Webflow (site)',
    category: 'crm',
    availability: 'available',
    description: 'Soumissions des formulaires de pharmagreen.fr : simulateur et contact. Leads inbound, jamais poussés dans lemlist.',
    feeds: ['Signal « simulateur terminé »', 'Signal « demande sur le site »', 'Blacklist « Lead inbound actif » (30 j)'],
    scopes: ['forms:read (site token)'],
    docsUrl: 'https://developers.webflow.com/data/reference/forms/form-submissions/list-submissions-by-site',
    fields: [
      { key: 'token', label: 'Site token Webflow', type: 'secret', required: true, help: 'Site settings → Apps & integrations → API access → Generate API token, scope forms:read uniquement.' },
      { key: 'siteId', label: 'ID du site', type: 'text', required: true, placeholder: '67a2…' },
    ],
    defaultCron: '0 * * * *',
  },
  {
    key: 'brevo',
    label: 'Brevo',
    category: 'crm',
    availability: 'available',
    description: 'Séquence de relance du simulateur (liste dédiée) et désinscriptions.',
    feeds: ['Signal « simulateur terminé »', 'Blacklist « Lead inbound actif »', 'Blacklist « Désinscrits » (permanent)'],
    scopes: ['Clé API (lecture) — idéalement une clé dédiée'],
    docsUrl: 'https://developers.brevo.com/reference/getcontacts-1',
    fields: [{ key: 'apiKey', label: 'Clé API Brevo', type: 'secret', required: true, placeholder: 'xkeysib-…', help: 'Brevo → SMTP & API → Clés API. La clé n’a pas de scope : l’outil n’utilise que des lectures (garde dans le code).' }],
    defaultCron: '45 */4 * * *',
  },
  {
    key: 'lemlist',
    label: 'lemlist',
    category: 'outbound',
    availability: 'available',
    description: 'Destination des envois. En lecture : campagnes, leads en séquence, désinscriptions. L’envoi réel passe uniquement par l’écran Envois (validation humaine).',
    feeds: ['Liste des campagnes pour les envois', 'Blacklist « En séquence lemlist »', 'Blacklist « Désinscrits »'],
    scopes: ['Clé API lemlist'],
    docsUrl: 'https://developer.lemlist.com/',
    fields: [{ key: 'apiKey', label: 'Clé API lemlist', type: 'secret', required: true, help: 'lemlist → Settings → Integrations → API. Garde-fou : aucun envoi tant que LEMLIST_DRY_RUN=true.' }],
    defaultCron: '30 */4 * * *',
  },
  {
    key: 'calendly',
    label: 'Calendly · Donateurs (pharmacies)',
    category: 'crm',
    availability: 'available',
    description: 'RDV pris, annulés, absents : relus toutes les 5 minutes, et en quelques secondes via le webhook signé une fois en production.',
    feeds: ['Écran « Rendez-vous » (qui a pris quel RDV)', 'Blacklist « RDV planifié » (jusqu’à RDV + 30 j)', 'Signaux « RDV pris / annulé / absent »'],
    scopes: ['scheduled_events:read', 'users:read', 'webhooks:read (optionnel)'],
    docsUrl: 'https://developer.calendly.com/api-docs/calendly-api/scheduled-events/list-scheduled-events.md',
    fields: [
      { key: 'token', label: 'Personal Access Token', type: 'secret', required: true, help: 'Calendly → Profil → Developer (ou Intégrations) → Personal access tokens. Scopes de lecture uniquement. Pour voir les RDV de toute l’équipe, le jeton doit venir d’un admin de l’organisation.' },
      { key: 'webhookSigningKey', label: 'Clé de signature du webhook (production)', type: 'secret', required: false, help: 'Choisie à la création de l’abonnement webhook (voir docs/RUNBOOK.md). Sans elle, le webhook est refusé et seul le relevé toutes les 5 minutes fonctionne.' },
    ],
    defaultCron: '*/5 * * * *',
  },
  {
    key: 'calendly_asso',
    label: 'Calendly · Associations',
    category: 'crm',
    availability: 'available',
    description: 'Second compte Calendly (associations) : RDV pris, annulés, absents, relus toutes les 5 minutes. Sert aux « Résultats growth » (statut et date réelle des RDV).',
    feeds: ['Écran « Rendez-vous » (qui a pris quel RDV)', 'Blacklist « RDV planifié » (jusqu’à RDV + 30 j)', 'Signaux « RDV pris / annulé / absent »'],
    scopes: ['scheduled_events:read', 'users:read', 'webhooks:read (optionnel)'],
    docsUrl: 'https://developer.calendly.com/api-docs/calendly-api/scheduled-events/list-scheduled-events.md',
    fields: [
      { key: 'token', label: 'Personal Access Token', type: 'secret', required: true, help: 'Calendly → Profil → Developer (ou Intégrations) → Personal access tokens. Scopes de lecture uniquement. Pour voir les RDV de toute l’équipe, le jeton doit venir d’un admin de l’organisation.' },
    ],
    defaultCron: '*/5 * * * *',
  },
  {
    key: 'anthropic',
    label: 'Claude (Anthropic)',
    category: 'ai',
    availability: 'available',
    description: 'Enrichissement : recherche de faits publics et sourcés sur l’officine, puis rédaction de l’accroche. Budget mensuel plafonné. Aucune synchronisation : il travaille à la demande (bouton « Enrichir ») ou depuis un scénario.',
    feeds: ['Faits sourcés dans la fiche officine', 'Accroche personnalisée des lots à valider'],
    scopes: ['Clé API Anthropic (console.anthropic.com), idéalement dans un workspace dédié avec une limite de dépense'],
    docsUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool',
    fields: [{ key: 'apiKey', label: 'Clé API Anthropic', type: 'secret', required: true, placeholder: 'sk-ant-…', help: 'Console Anthropic → API keys. Fixez aussi une limite de dépense côté Anthropic : double sécurité avec le plafond de l’outil.' }],
    defaultCron: null,
  },
  {
    key: 'rpps',
    label: 'Annuaire Santé / RPPS',
    category: 'public',
    availability: 'available',
    description: 'Titulaires d’officine (extraction publique quotidienne, API tabulaire data.gouv), rattachés par n° FINESS.',
    feeds: ['Contacts titulaires (nom, RPPS, téléphone et email de l’officine)', 'Signal « nouveau titulaire »'],
    scopes: ['Aucun compte : données publiques'],
    docsUrl: 'https://www.data.gouv.fr/datasets/69025e6c73d1f9b79ca3c365',
    fields: [],
    defaultCron: '30 5 * * *',
  },
  {
    key: 'bodacc',
    label: 'BODACC',
    category: 'public',
    availability: 'available',
    description: 'Annonces légales des pharmacies (bodacc.fr / DILA, Licence Ouverte) : cessions de fonds et procédures collectives, rattachées par SIREN. Premier passage : 90 jours d’historique.',
    feeds: ['Signal « Cession de fonds (BODACC) » (nouveau titulaire)', 'Signal « Redressement judiciaire »', 'Blacklist « Procédure collective »'],
    scopes: ['Aucun compte : données publiques'],
    docsUrl: 'https://bodacc-datadila.opendatasoft.com/explore/dataset/annonces-commerciales/',
    fields: [],
    defaultCron: '0 8 * * *',
  },
  {
    key: 'recherche_entreprises',
    label: 'Recherche d’entreprises',
    category: 'public',
    availability: 'available',
    description: 'Registre des entreprises (API de l’État, sans compte) : chiffre d’affaires publié, effectif et dirigeants de chaque pharmacie, rattachés par SIREN. Passage complet en 5 à 10 minutes.',
    feeds: ['CA et effectif (Fit)', 'Signal « Nouveau dirigeant » (empreinte des dirigeants, jamais leurs noms)', 'Signal « Hausse du CA > 10 % »'],
    scopes: ['Aucun compte : données publiques'],
    docsUrl: 'https://recherche-entreprises.api.gouv.fr/docs/',
    fields: [],
    defaultCron: '0 6 * * 1',
  },
  {
    key: 'linkedin_apify',
    label: 'LinkedIn (Apify)',
    category: 'outbound',
    availability: 'available',
    description: 'Qui like ou commente les posts de la page Pharmagreen et des profils de l’équipe (Apify, sans compte LinkedIn). Rattaché aux officines par le nom du contact ; l’équipe Pharmagreen et les pages entreprises sont ignorées. Environ 0,002 $ par post, like ou commentaire lu.',
    feeds: ['Signal « Engagement sur un post Pharmagreen »', 'File de revue : pharmaciens hors base'],
    scopes: ['Jeton API Apify (Settings → API & Integrations)'],
    docsUrl: 'https://apify.com/harvestapi/linkedin-profile-posts',
    fields: [
      { key: 'token', label: 'Jeton API Apify', type: 'secret', required: true, help: 'apify.com → Settings → API & Integrations → Personal API token.' },
      { key: 'targets', label: 'Pages et profils suivis', type: 'text', required: false, placeholder: 'https://www.linkedin.com/company/pharmagreen-france https://www.linkedin.com/in/…', help: 'Adresses LinkedIn séparées par des espaces. Vide : la page Pharmagreen seule.' },
    ],
    defaultCron: '0 7 * * *',
  },
];

export const CATALOG_BY_KEY = new Map(CONNECTOR_CATALOG.map((c) => [c.key, c]));
/** Extra instances share their family's catalog entry: `airtable_*` → airtable, `mcp_*` → mcp. */
export const catalogKeyFor = (key: string): string => (key.startsWith('airtable_') ? 'airtable' : key);

// ─── Mapping configurations (editable in the UI) ───────────────────────────────

const listKey = z.string().regex(/^[a-z_]+$/).nullable();

export const hubspotConfigSchema = z.object({
  finessProperty: z.string().default('finess_geographique'),
  siretProperty: z.string().default('siret'),
  lifecycle: z.array(z.object({ value: z.string(), label: z.string(), listKey })).default([]),
  dealStages: z.array(z.object({ id: z.string(), label: z.string(), pipeline: z.string(), listKey })).default([]),
});
export type HubspotConfig = z.infer<typeof hubspotConfigSchema>;

export const airtableConfigSchema = z.object({
  /** OAuth integration registered by the customer at airtable.com/create/oauth (not a secret). */
  oauthClientId: z.string().max(200).optional(),
  /** Base read by the « Cross-sell Exp-Easy » tab (clients, dons, satisfaction, facturation). Default: baseId. */
  crosssellBaseId: z.string().regex(/^app[A-Za-z0-9]{14}$/, 'ID de base Airtable invalide (app…)').optional(),
  baseId: z.string().regex(/^app[A-Za-z0-9]{14}$/, 'ID de base Airtable invalide (app…)').optional(),
  tableId: z.string().min(1).max(100).optional(),
  finessField: z.string().default(''),
  siretField: z.string().default('SIREN'),
  statusField: z.string().default('Statut'),
  /** Only rows whose status is in this list are kept (empty = all rows). */
  activeStatuses: z.array(z.string()).default([]),
  /** Optional: status value → blacklist (e.g. « Ex-client » → ex_clients). Wins over motifs. */
  statusMap: z.array(z.object({ value: z.string(), listKey })).default([]),
  motifField: z.string().default(''),
  motifs: z.array(z.object({ value: z.string(), listKey })).default([]),
  /** Blacklist used when no status/motif mapping applies (client base → clients_actifs). */
  defaultListKey: listKey.default('clients_actifs'),
});
export type AirtableConfig = z.infer<typeof airtableConfigSchema>;

/**
 * Brevo automation « Simulateur – relance (3 emails) »: +10 min, +2 d, +5 d → 7 d 10 min (read 2026-11-27),
 * + 1 day of margin. During the sequence NO outbound email or sequence may reach the lead (hard block, ADR 0008).
 */
export const SIMULATOR_SEQUENCE_DEFAULT_DAYS = 8;
/** Blacklists that nothing can override: not « ignorer les blacklists », not a manual re-inclusion in a push. */
export const HARD_BLOCK_LISTS = ['sequence_simulateur', 'optout'] as const;
const sequenceDays = z.number().int().min(1).max(60).default(SIMULATOR_SEQUENCE_DEFAULT_DAYS);

export const webflowConfigSchema = z.object({
  siteId: z.string().regex(/^[a-f0-9]{24}$/, 'ID de site Webflow invalide').optional(),
  /** Forms grouped by formElementId (all instances of a component), with their role. */
  forms: z.array(z.object({ elementId: z.string(), name: z.string(), pages: z.array(z.string()).default([]), role: z.enum(['simulator', 'contact', 'ignore']) })).default([]),
  lookbackDays: z.number().int().min(1).max(3650).default(365),
  inboundExclusionDays: z.number().int().min(1).max(365).default(30),
  sequenceDays,
});
export type WebflowConfig = z.infer<typeof webflowConfigSchema>;


export const brevoConfigSchema = z.object({
  /** Lists whose members completed the simulator (Webflow → Make → Brevo follow-up). */
  simulatorListIds: z.array(z.number().int().positive()).default([]),
  inboundExclusionDays: z.number().int().min(1).max(365).default(30),
  sequenceDays,
});
export type BrevoConfig = z.infer<typeof brevoConfigSchema>;

export const lemlistConfigSchema = z.object({
  /** Campaign states whose leads are « en séquence » (frozen for any other outbound). */
  /**
   * lemlist lead `state` = last event (verified on the real account, 2026-11-30): emailsSent, emailsOpened,
   * emailsReplied, emailsInterested, linkedinInviteDone, linkedinInterested, linkedinNotInterested, emailsBounced…
   * Every lead of a running or paused campaign is « en séquence », except these states (they left the sequence).
   */
  notInSequenceStates: z.array(z.string()).default(['emailsBounced', 'emailsFailed', 'entityUnsubscribed', 'emailsUnsubscribed']),
  notInterestedStates: z.array(z.string()).default(['emailsNotInterested', 'linkedinNotInterested']),
  bouncedStates: z.array(z.string()).default(['emailsBounced']),
  /** States proving the mailbox exists (an engagement was recorded). */
  deliveredStates: z.array(z.string()).default(['emailsOpened', 'emailsClicked', 'emailsReplied', 'emailsInterested', 'emailsNotInterested']),
  syncSequences: z.boolean().default(true),
});
export type LemlistConfig = z.infer<typeof lemlistConfigSchema>;

export const calendlyConfigSchema = z.object({
  /** History read on each run (signals); the « RDV planifié » blacklist only keeps RDV + freezeDaysAfter. */
  lookbackDays: z.number().int().min(1).max(365).default(90),
  freezeDaysAfter: z.number().int().min(0).max(180).default(30),
  /** Calendly custom questions used for matching (case-insensitive « contains »). */
  pharmacyQuestion: z.string().max(100).default('pharmacie'),
  phoneQuestion: z.string().max(100).default('téléphone'),
});
export type CalendlyConfig = z.infer<typeof calendlyConfigSchema>;

export const suggestWebflowRole = (name: string): 'simulator' | 'contact' | 'ignore' => (/simu/i.test(name) ? 'simulator' : /contact/i.test(name) ? 'contact' : 'ignore');

export const mcpSourceSchema = z.object({
  id: z.string().max(40),
  tool: z.string().min(1).max(120),
  args: z.record(z.string(), z.unknown()).default({}),
  /** Dot path to the array of items in the tool's JSON result ('' = the result itself). */
  itemsPath: z.string().max(200).default(''),
  idType: z.enum(['finess', 'siret', 'email']),
  idPath: z.string().min(1).max(200),
  reasonPath: z.string().max(200).default(''),
  listKey: z.string().regex(/^[a-z_]+$/),
});
export const mcpConfigSchema = z.object({
  url: z.string().url().refine((u) => u.startsWith('https://') || u.startsWith('http://localhost') || u.startsWith('http://127.0.0.1'), 'HTTPS obligatoire (sauf localhost)'),
  sources: z.array(mcpSourceSchema).max(20).default([]),
});
export type McpConfig = z.infer<typeof mcpConfigSchema>;

export const CRON_PRESETS = [
  { value: '*/5 * * * *', label: 'Toutes les 5 minutes' },
  { value: '0 * * * *', label: 'Toutes les heures' },
  { value: '0 */4 * * *', label: 'Toutes les 4 heures' },
  { value: '15 */4 * * *', label: 'Toutes les 4 heures (à h+15)' },
  { value: '0 5 * * *', label: 'Tous les jours à 5 h' },
  { value: '30 5 * * *', label: 'Tous les jours à 5 h 30' },
  { value: '30 */4 * * *', label: 'Toutes les 4 heures (à h+30)' },
  { value: '45 */4 * * *', label: 'Toutes les 4 heures (à h+45)' },
  { value: '0 6 * * *', label: 'Tous les jours à 6 h' },
  { value: '0 6 * * 1', label: 'Tous les lundis à 6 h' },
] as const;

/** Label-based default mapping for HubSpot deal stages (no portal-specific IDs in code). */
export function suggestListForStage(label: string): string | null {
  const l = label.toLowerCase();
  if (/client actif|contrat sign|gagn|won/.test(l)) return 'clients_actifs';
  if (/perdu|lost/.test(l)) return 'ex_clients';
  if (/rdv|module|install|n[ée]gociation|test|go no go|contact [ée]tabli|[ée]change/.test(l)) return 'en_cours_commercial';
  return null;
}

export function suggestListForLifecycle(value: string, label: string): string | null {
  if (value === 'customer') return 'clients_actifs';
  if (/perdu|lost|former/i.test(label)) return 'ex_clients';
  return null;
}

export function suggestListForAirtableMotif(motif: string): string | null {
  const m = motif.toLowerCase();
  if (m.includes('client')) return 'clients_actifs';
  if (m.includes('en cours')) return 'en_cours_commercial';
  if (m.includes('refus') || m.includes('perdu')) return 'pas_interesse';
  if (m.includes('pharmacall')) return 'pharmacall';
  return 'manuel';
}

// ─── Enrichment with Claude (ADR 0010) ─────────────────────────────────────────

export const CLAUDE_MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — économique' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 — équilibré' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 — le plus fin' },
] as const;
export type ClaudeModelId = (typeof CLAUDE_MODELS)[number]['id'];

/** USD per million tokens (Anthropic pricing page, read 2026-11-27). Haiku 5.5: higher tier above 100k input tokens. */
export const CLAUDE_PRICING: Record<ClaudeModelId, { input: number; output: number; inputLong?: number; outputLong?: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, inputLong: 0.5, outputLong: 2.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
};
/** Web search: 10 USD per 1,000 searches. Web fetch: no tool fee (tokens only). */
export const WEB_SEARCH_USD = 0.01;

export function claudeCostUsd(model: string, inputTokens: number, outputTokens: number, webSearches = 0): number {
  const p = CLAUDE_PRICING[model as ClaudeModelId] ?? CLAUDE_PRICING['claude-opus-5-5'];
  const long = inputTokens > 100_000 && p.inputLong !== undefined;
  const inRate = long ? p.inputLong! : p.input;
  const outRate = long ? (p.outputLong ?? p.output) : p.output;
  return (inputTokens * inRate + outputTokens * outRate) / 1_000_000 + webSearches * WEB_SEARCH_USD;
}

const modelId = z.enum(CLAUDE_MODELS.map((m) => m.id) as [ClaudeModelId, ...ClaudeModelId[]]);
export const anthropicConfigSchema = z.object({
  /** Web research + fact extraction. */
  researchModel: modelId.default('claude-haiku-5-5'),
  /** Writing the icebreaker / accroche. */
  writingModel: modelId.default('claude-sonnet-5-5'),
  monthlyBudgetEur: z.number().min(0).max(5000).default(20),
  /** Approximate conversion used for the budget display (USD invoices). */
  eurPerUsd: z.number().min(0.5).max(1.5).default(0.92),
  maxSearches: z.number().int().min(0).max(5).default(2),
  /** An enriched pharmacy is not re-searched before N days (cache). */
  cacheDays: z.number().int().min(1).max(365).default(90),
  /** Facts below this confidence start « écartés » (the user can keep them). */
  minConfidence: z.number().min(0).max(1).default(0.6),
});
export type AnthropicConfig = z.infer<typeof anthropicConfigSchema>;

export const FACT_KINDS = ['presse', 'site', 'groupement', 'reprise', 'travaux', 'recrutement', 'avis', 'engagement', 'autre'] as const;
export interface EnrichmentFact {
  id: string;
  text: string;
  url: string;
  sourceTitle: string | null;
  kind: (typeof FACT_KINDS)[number];
  confidence: number;
  kept: boolean;
}
export interface EnrichmentHook {
  icebreaker: string;
  accroche: string;
  model: string;
  generatedAt: string;
}
