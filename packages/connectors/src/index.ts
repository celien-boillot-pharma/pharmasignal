import { airtableAdapter } from './airtable.js';
import { brevoAdapter } from './brevo.js';
import { calendlyAdapter } from './calendly.js';
import { anthropicAdapter } from './enrich.js';
import { finessAdapter } from './finess.js';
import { hubspotAdapter } from './hubspot.js';
import { lemlistAdapter } from './lemlist.js';
import { mcpAdapter } from './mcp.js';
import { rppsAdapter } from './rpps.js';
import { bodaccAdapter } from './bodacc.js';
import { rechercheEntreprisesAdapter } from './recherche-entreprises.js';
export * from './recherche-entreprises.js';
export * from './bodacc.js';
export * from './mcp-oauth.js';
export * from './oauth2.js';
export * from './crosssell-airtable.js';
import { webflowAdapter } from './webflow.js';
import { linkedinApifyAdapter } from './linkedin-apify.js';
import type { ConnectorAdapter } from './types.js';

export * from './types.js';
export * from './http.js';
export { mapPmej, streamPmej, latestResource, departmentFromInsee } from './finess.js';
export { discoverHubspot, GROWTH_PROPS, toGrowthMeeting, withDefaultMappings } from './hubspot.js';
export { classifyTool, listMcpTools, resultJson } from './mcp.js';
export { mapRppsRow, rppsUrl } from './rpps.js';
export { groupForms, mapSubmission } from './webflow.js';
export { isProspectActor, looksLikeOfficine, mapEngagement, parseTargets, postsToRefresh, DEFAULT_LINKEDIN_TARGETS } from './linkedin-apify.js';
export { mapInvitee, verifyCalendlySignature, type CalInvitee } from './calendly.js';
export { anthropicClient, researchPharmacy, writeHook, type EnrichTarget, type LlmUsage, type ResearchResult } from './enrich.js';
export { campaignKey, lemlistCampaignStats, listLemlistCampaigns, type LemlistCampaign, type LemlistCampaignStats } from './lemlist.js';
// NOTE: the lemlist write client is intentionally NOT exported here: import '@pg/connectors/push' explicitly.

/** Built-in adapters by key; MCP connectors (key `mcp_*`) all use the generic MCP adapter. */
export function adapterFor(key: string): ConnectorAdapter | null {
  // Several Calendly accounts (donateurs, associations…) share one adapter; their bookings are kept apart by `source`.
  if (key.startsWith('calendly')) return calendlyAdapter;
  if (key.startsWith('mcp_')) return mcpAdapter;
  if (key.startsWith('airtable_')) return airtableAdapter;
  return (
    ({ finess: finessAdapter, hubspot: hubspotAdapter, airtable: airtableAdapter, rpps: rppsAdapter, webflow: webflowAdapter, brevo: brevoAdapter, calendly: calendlyAdapter, anthropic: anthropicAdapter, lemlist: lemlistAdapter, bodacc: bodaccAdapter, recherche_entreprises: rechercheEntreprisesAdapter, linkedin_apify: linkedinApifyAdapter } as Record<string, ConnectorAdapter>)[key] ?? null
  );
}
export { airtableAuth } from './airtable.js';
export * from './groupement-airtable.js';
