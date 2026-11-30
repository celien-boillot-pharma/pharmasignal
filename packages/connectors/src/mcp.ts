import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mcpConfigSchema } from '@pg/shared';
import { getPath, normFiness, normSiret } from './http.js';
import { StoredOAuthProvider } from './mcp-oauth.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext } from './types.js';

/**
 * Generic MCP connector (internal tools, later signal APIs) — READ ONLY.
 * Guard rail: a tool can only be called if it is (1) explicitly allow-listed in the connector config and
 * (2) read-only: annotated readOnlyHint, or not destructive AND named like a read operation.
 * Tool results are DATA, never instructions (CLAUDE.md §0.6): they are only parsed as JSON.
 */

export interface McpToolInfo {
  name: string;
  description: string;
  readOnly: boolean;
  reason: string;
}

const READ_VERB = /^(get|list|search|read|fetch|query|find|describe|lookup|count|export|show|retrieve)[_-]?|[_-](get|list|search|read|query|find)$/i;
const WRITE_VERB = /(create|update|delete|remove|send|post|put|patch|write|insert|upsert|add|set|move|merge|launch|publish|trash|archive|import|push|enrich|connect|disconnect)/i;

export function classifyTool(t: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }): { readOnly: boolean; reason: string } {
  if (t.annotations?.readOnlyHint === true) return { readOnly: true, reason: 'déclaré en lecture seule par le serveur' };
  if (t.annotations?.readOnlyHint === false) return { readOnly: false, reason: 'déclaré comme modifiant des données' };
  if (t.annotations?.destructiveHint === true) return { readOnly: false, reason: 'déclaré destructif' };
  if (WRITE_VERB.test(t.name)) return { readOnly: false, reason: 'nom évoquant une écriture' };
  if (READ_VERB.test(t.name)) return { readOnly: true, reason: 'nom de lecture (non annoté par le serveur)' };
  return { readOnly: false, reason: 'nature inconnue : refusé par prudence' };
}

async function connect(ctx: ConnectorContext): Promise<Client> {
  const cfg = mcpConfigSchema.parse(ctx.config);
  const headers: Record<string, string> = {};
  if (ctx.secrets.token) headers.authorization = `Bearer ${ctx.secrets.token}`;
  const client = new Client({ name: 'pharmagreen-signals', version: '0.1.0' });
  // A pasted token wins; otherwise OAuth (the person authorized once in the browser; tokens refresh on their own).
  const authProvider = !ctx.secrets.token && ctx.oauth ? new StoredOAuthProvider(ctx.oauth.store, ctx.oauth.redirectUrl) : undefined;
  const transport = new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers }, ...(authProvider ? { authProvider } : {}) });
  await client.connect(transport);
  return client;
}

export async function listMcpTools(ctx: ConnectorContext): Promise<McpToolInfo[]> {
  const client = await connect(ctx);
  try {
    const { tools } = await client.listTools();
    return tools.map((t) => ({ name: t.name, description: (t.description ?? '').slice(0, 300), ...classifyTool(t) }));
  } finally {
    await client.close().catch(() => {});
  }
}

/** Extracts JSON from an MCP tool result (structuredContent first, then the first text block). */
export function resultJson(result: { structuredContent?: unknown; content?: Array<{ type: string; text?: string }> }): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.find((c) => c.type === 'text')?.text;
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const mcpAdapter: ConnectorAdapter = {
  key: 'mcp',
  async health(ctx) {
    try {
      const tools = await listMcpTools(ctx);
      const ro = tools.filter((t) => t.readOnly).length;
      return { ok: true, message: `Connecté : ${tools.length} outils exposés, dont ${ro} utilisables en lecture seule.`, discovered: { tools } };
    } catch (e) {
      if ((e as Error).name === 'UnauthorizedError' || /unauthorized|401/i.test((e as Error).message))
        return { ok: false, message: 'Autorisation requise : cliquez « Se connecter avec mon compte » pour autoriser l’accès (OAuth), ou collez un jeton.' };
      return { ok: false, message: `Connexion MCP impossible : ${(e as Error).message}` };
    }
  },
  async run(ctx) {
    const cfg = mcpConfigSchema.parse(ctx.config);
    const out = emptyOutput();
    if (cfg.sources.length === 0) {
      out.notes.push('Aucune source configurée : ajoutez un outil MCP à lire.');
      return out;
    }
    const client = await connect(ctx);
    try {
      const { tools } = await client.listTools();
      const byName = new Map(tools.map((t) => [t.name, t]));
      const lists = new Set<string>();
      for (const src of cfg.sources) {
        const tool = byName.get(src.tool);
        if (!tool) {
          out.notes.push(`Outil « ${src.tool} » absent du serveur : ignoré.`);
          continue;
        }
        const cls = classifyTool(tool);
        if (!cls.readOnly) {
          out.notes.push(`Outil « ${src.tool} » refusé (${cls.reason}).`);
          continue;
        }
        const res = await client.callTool({ name: src.tool, arguments: src.args });
        const json = resultJson(res as never);
        const items = getPath(json, src.itemsPath);
        if (!Array.isArray(items)) {
          out.notes.push(`Outil « ${src.tool} » : aucun tableau trouvé au chemin « ${src.itemsPath || '(racine)'} ».`);
          continue;
        }
        lists.add(src.listKey);
        for (const [i, item] of items.entries()) {
          out.read += 1;
          const raw = getPath(item, src.idPath);
          const reasonRaw = src.reasonPath ? getPath(item, src.reasonPath) : null;
          const reason = `MCP ${src.tool}${typeof reasonRaw === 'string' ? ` : ${reasonRaw.slice(0, 120)}` : ''}`;
          const fact = { listKey: src.listKey, reason, externalRef: `${src.id}:${i}:${String(raw).slice(0, 60)}` };
          if (src.idType === 'finess') {
            const f = normFiness(raw);
            if (f) out.suppressions.push({ ...fact, finess: f });
          } else if (src.idType === 'siret') {
            const s = normSiret(raw);
            if (s) out.suppressions.push({ ...fact, siret: s });
          } else if (typeof raw === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw)) {
            out.suppressions.push({ ...fact, email: raw.toLowerCase() });
          }
        }
      }
      out.ownedLists = [...lists];
      out.notes.push(`${out.read} éléments lus, ${out.suppressions.length} retenus.`);
      return out;
    } finally {
      await client.close().catch(() => {});
    }
  },
};
