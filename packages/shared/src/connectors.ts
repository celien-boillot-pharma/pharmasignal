import { z } from 'zod';

/**
 * Connector catalog (pure metadata, shared by API, worker and web).
 * Every connector is READ-ONLY: the platform only reads external tools (CLAUDE.md §1, §5).
 */

export type ConnectorCategory = 'public' | 'crm' | 'outbound' | 'mcp';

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
    scopes: ['crm.objects.companies.read', 'crm.objects.deals.read', 'crm.schemas.companies.read'],
    docsUrl: 'https://developers.hubspot.com/docs/api-reference/crm-companies-v3/guide',
    fields: [{ key: 'token', label: 'Jeton d’accès (app privée ou app de projet)', type: 'secret', required: true, placeholder: 'pat-eu1-…', help: 'Créez une app avec uniquement les scopes de lecture listés ci-dessous.' }],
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
      { key: 'token', label: 'Personal Access Token', type: 'secret', required: true, placeholder: 'pat…', help: 'Scopes data.records:read + schema.bases:read, accès limité à la base concernée.' },
      { key: 'baseId', label: 'ID de la base', type: 'text', required: true, placeholder: 'app…' },
      { key: 'tableId', label: 'ID ou nom de la table', type: 'text', required: true, placeholder: 'tbl… ou Officines' },
    ],
    defaultCron: '15 */4 * * *',
  },
  { key: 'lemlist', label: 'lemlist', category: 'outbound', availability: 'planned', description: 'Statuts des leads, désinscriptions, Watch Lists, puis push validé.', feeds: ['Blacklists « En séquence », « Désinscrits », « Bounce »'], scopes: ['Clé API'], docsUrl: 'https://developer.lemlist.com/', fields: [], defaultCron: '30 */4 * * *' },
  { key: 'brevo', label: 'Brevo', category: 'outbound', availability: 'planned', description: 'Désinscriptions et bounces de la séquence simulateur.', feeds: ['Blacklists « Désinscrits », « Bounce »'], scopes: ['Clé API (lecture)'], docsUrl: 'https://developers.brevo.com/', fields: [], defaultCron: '45 */4 * * *' },
  { key: 'calendly', label: 'Calendly', category: 'crm', availability: 'planned', description: 'RDV planifiés, annulés, no-show.', feeds: ['Blacklist « RDV planifié »'], scopes: ['PAT scopé lecture'], docsUrl: 'https://developer.calendly.com/', fields: [], defaultCron: '50 */4 * * *' },
  { key: 'rpps', label: 'Annuaire Santé / RPPS', category: 'public', availability: 'planned', description: 'Titulaires et adjoints rattachés à chaque officine.', feeds: ['Contacts titulaires', 'Signal « nouveau titulaire »'], scopes: ['Aucun compte (fichiers) / clé API FHIR'], docsUrl: 'https://annuaire.sante.fr/', fields: [], defaultCron: '30 5 * * *' },
  { key: 'bodacc', label: 'BODACC', category: 'public', availability: 'planned', description: 'Cessions, dépôts des comptes, procédures collectives.', feeds: ['Signaux légaux'], scopes: ['Aucun compte'], docsUrl: 'https://bodacc-datadila.opendatasoft.com/', fields: [], defaultCron: '0 8 * * *' },
  { key: 'recherche_entreprises', label: 'Recherche d’entreprises', category: 'public', availability: 'planned', description: 'SIREN/SIRET, état administratif, dirigeants.', feeds: ['Complétion SIRET'], scopes: ['Aucun compte'], docsUrl: 'https://recherche-entreprises.api.gouv.fr/docs/', fields: [], defaultCron: '0 6 * * *' },
];

export const CATALOG_BY_KEY = new Map(CONNECTOR_CATALOG.map((c) => [c.key, c]));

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
  baseId: z.string().regex(/^app[A-Za-z0-9]{14}$/, 'ID de base Airtable invalide (app…)').optional(),
  tableId: z.string().min(1).max(100).optional(),
  finessField: z.string().default('FINESS géographique'),
  siretField: z.string().default('SIREN'),
  statusField: z.string().default('Statut'),
  /** Only rows whose status is in this list are blacklisted. */
  activeStatuses: z.array(z.string()).default(['Exclue', 'À vérifier']),
  motifField: z.string().default('Motif principal'),
  motifs: z.array(z.object({ value: z.string(), listKey })).default([]),
  defaultListKey: listKey.default('manuel'),
});
export type AirtableConfig = z.infer<typeof airtableConfigSchema>;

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
  { value: '0 * * * *', label: 'Toutes les heures' },
  { value: '0 */4 * * *', label: 'Toutes les 4 heures' },
  { value: '15 */4 * * *', label: 'Toutes les 4 heures (à h+15)' },
  { value: '0 5 * * *', label: 'Tous les jours à 5 h' },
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
