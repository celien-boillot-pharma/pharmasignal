import { airtableAdapter } from './airtable.js';
import { finessAdapter } from './finess.js';
import { hubspotAdapter } from './hubspot.js';
import { mcpAdapter } from './mcp.js';
import type { ConnectorAdapter } from './types.js';

export * from './types.js';
export * from './http.js';
export { mapPmej, streamPmej, latestResource, departmentFromInsee } from './finess.js';
export { discoverHubspot, withDefaultMappings } from './hubspot.js';
export { classifyTool, listMcpTools, resultJson } from './mcp.js';

/** Built-in adapters by key; MCP connectors (key `mcp_*`) all use the generic MCP adapter. */
export function adapterFor(key: string): ConnectorAdapter | null {
  if (key.startsWith('mcp_')) return mcpAdapter;
  return ({ finess: finessAdapter, hubspot: hubspotAdapter, airtable: airtableAdapter } as Record<string, ConnectorAdapter>)[key] ?? null;
}
