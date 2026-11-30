import { airtableConfigSchema, suggestListForAirtableMotif } from '@pg/shared';
import { ConnectorHttpError, normFiness, normSiret, readJson } from './http.js';
import { AIRTABLE_OAUTH, oauth2AccessToken } from './oauth2.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext } from './types.js';

/**
 * Airtable Web API — READ ONLY (GET list records + base schema). Rate limit 5 req/s per base → ~4 req/s here.
 * Docs: airtable.com/developers/web/api/list-records
 */

const BASE = 'https://api.airtable.com/v0';
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface RecordsPage {
  records: Array<{ id: string; fields: Record<string, unknown> }>;
  offset?: string;
}

/** A pasted Personal Access Token wins; otherwise OAuth (authorized once with the person's account, refreshed here). */
export const airtableAuth = async (ctx: ConnectorContext): Promise<Record<string, string>> => {
  // Only a real personal access token (« pat… ») takes priority; a value pasted in the wrong field is ignored.
  if (ctx.secrets.token?.startsWith('pat')) return { authorization: `Bearer ${ctx.secrets.token}` };
  const clientId = airtableConfigSchema.parse(ctx.config).oauthClientId;
  if (clientId && ctx.oauth) {
    const access = await oauth2AccessToken(AIRTABLE_OAUTH, { clientId, clientSecret: ctx.secrets.oauthClientSecret ?? null, redirectUrl: ctx.oauth.redirectUrl }, ctx.oauth.store, ctx.fetch ?? fetch);
    if (access) return { authorization: `Bearer ${access}` };
    throw new Error('Autorisation requise : cliquez « Se connecter avec mon compte » (OAuth Airtable).');
  }
  throw new Error('Jeton Airtable manquant : collez un Personal Access Token ou configurez la connexion OAuth.');
};

function target(ctx: ConnectorContext) {
  const cfg = airtableConfigSchema.parse(ctx.config);
  const baseId = cfg.baseId ?? ctx.secrets.baseId;
  const tableId = cfg.tableId ?? ctx.secrets.tableId;
  if (!baseId || !tableId) throw new Error('Base et table Airtable à renseigner.');
  return { cfg, baseId, tableId };
}

const asText = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object' && 'name' in (v as object)) return String((v as { name: unknown }).name);
  if (Array.isArray(v)) return asText(v[0]);
  return null;
};

export const airtableAdapter: ConnectorAdapter = {
  key: 'airtable',
  async health(ctx) {
    try {
      const { baseId, tableId } = target(ctx);
      const page = await readJson<RecordsPage>(`${BASE}/${baseId}/${encodeURIComponent(tableId)}?pageSize=3`, { headers: await airtableAuth(ctx), fetchImpl: ctx.fetch, retries: 1 });
      let fields: Array<{ name: string; type: string; choices: string[] }> = [];
      try {
        const meta = await readJson<{ tables: Array<{ id: string; name: string; fields: Array<{ name: string; type: string; options?: { choices?: Array<{ name: string }> } }> }> }>(`${BASE}/meta/bases/${baseId}/tables`, { headers: await airtableAuth(ctx), fetchImpl: ctx.fetch, retries: 1 });
        const table = meta.tables.find((t) => t.id === tableId || t.name === tableId);
        fields = (table?.fields ?? []).map((f) => ({ name: f.name, type: f.type, choices: f.options?.choices?.map((c) => c.name) ?? [] }));
      } catch {
        fields = [...new Set(page.records.flatMap((r) => Object.keys(r.fields)))].map((name) => ({ name, type: 'unknown', choices: [] }));
      }
      return { ok: true, message: `Connecté : table lisible, ${fields.length} champs détectés.`, discovered: { fields } };
    } catch (e) {
      const msg = e instanceof ConnectorHttpError && (e.status === 401 || e.status === 403) ? 'Jeton refusé ou base non autorisée pour ce jeton.' : e instanceof ConnectorHttpError && e.status === 404 ? 'Base ou table introuvable.' : (e as Error).message;
      return { ok: false, message: msg };
    }
  },
  async run(ctx) {
    const { cfg, baseId, tableId } = target(ctx);
    const out = emptyOutput();
    const motifMap = new Map(cfg.motifs.map((m) => [m.value, m.listKey]));
    const statusMap = new Map(cfg.statusMap.map((m) => [m.value, m.listKey]));
    const active = new Set(cfg.activeStatuses);
    const lists = new Set<string>();
    let offset: string | undefined;
    let skipped = 0;
    do {
      const page = await readJson<RecordsPage>(`${BASE}/${baseId}/${encodeURIComponent(tableId)}?pageSize=100${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`, {
        headers: await airtableAuth(ctx),
        fetchImpl: ctx.fetch,
        signal: ctx.signal,
      });
      for (const r of page.records) {
        out.read += 1;
        const status = cfg.statusField ? asText(r.fields[cfg.statusField]) : null;
        if (active.size && (!status || !active.has(status))) continue;
        const finess = cfg.finessField ? normFiness(asText(r.fields[cfg.finessField])) : null;
        const siret = normSiret(asText(r.fields[cfg.siretField]));
        if (!finess && !siret) {
          skipped += 1;
          continue;
        }
        const motif = cfg.motifField ? (asText(r.fields[cfg.motifField]) ?? '') : '';
        const listKey = status && statusMap.has(status)
          ? statusMap.get(status)
          : cfg.motifField
            ? ((motifMap.has(motif) ? motifMap.get(motif) : suggestListForAirtableMotif(motif)) ?? cfg.defaultListKey)
            : cfg.defaultListKey;
        if (!listKey) continue;
        lists.add(listKey);
        out.suppressions.push({ listKey, finess, siret, reason: `Airtable : ${status ?? ''}${motif ? ` — ${motif}` : ''}`, externalRef: `record:${r.id}` });
      }
      offset = page.offset;
      if (offset) await pause(250);
    } while (offset);
    out.ownedLists = [...lists];
    out.notes.push(`${out.read} lignes lues, ${out.suppressions.length} retenues, ${skipped} sans FINESS ni SIRET.`);
    return out;
  },
};
