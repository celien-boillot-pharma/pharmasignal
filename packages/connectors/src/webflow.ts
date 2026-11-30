import { suggestWebflowRole, webflowConfigSchema, type WebflowConfig } from '@pg/shared';
import { ConnectorHttpError, readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext } from './types.js';

/**
 * Webflow Data API v2 — READ ONLY, scope `forms:read` (verified 2026-11-27, developers.webflow.com).
 * - GET /v2/sites/{site_id}/forms                                   (list forms)
 * - GET /v2/sites/{site_id}/form_submissions?elementId=&limit=&offset= (all instances of a form, incl. components)
 * Rate limit 60–120 req/min per key → one request per second here.
 */

const BASE = 'https://api.webflow.com/v2';
const DAY = 86_400_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface WfForm {
  id: string;
  displayName: string;
  pageName?: string;
  formElementId: string;
  fields?: Record<string, { displayName: string; type: string }>;
}
interface WfSubmission {
  id: string;
  displayName?: string;
  dateSubmitted: string;
  formResponse: Record<string, unknown>;
}

const auth = (ctx: ConnectorContext) => {
  if (!ctx.secrets.token) throw new Error('Site token Webflow manquant.');
  return { authorization: `Bearer ${ctx.secrets.token}` };
};
const siteIdOf = (ctx: ConnectorContext, cfg: WebflowConfig) => {
  const id = cfg.siteId ?? (ctx.config.siteId as string | undefined);
  if (!id) throw new Error('ID du site Webflow à renseigner.');
  return id;
};

/** Groups the site's forms by formElementId (a component placed on several pages = one form). */
export function groupForms(forms: WfForm[]): WebflowConfig['forms'] {
  const byEl = new Map<string, { name: string; pages: Set<string> }>();
  for (const f of forms) {
    const g = byEl.get(f.formElementId) ?? { name: f.displayName, pages: new Set<string>() };
    if (f.pageName) g.pages.add(f.pageName);
    byEl.set(f.formElementId, g);
  }
  return [...byEl.entries()].map(([elementId, g]) => ({ elementId, name: g.name, pages: [...g.pages], role: suggestWebflowRole(g.name) }));
}

const fieldValue = (resp: Record<string, unknown>, re: RegExp): string | null => {
  const k = Object.keys(resp).find((key) => re.test(key));
  const v = k ? resp[k] : null;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/** Pure mapper: one submission → signal (+ inbound exclusion). */
export function mapSubmission(sub: WfSubmission, role: 'simulator' | 'contact', cfg: WebflowConfig, now = Date.now()) {
  const email = fieldValue(sub.formResponse, /mail/i)?.toLowerCase() ?? null;
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
  const day = sub.dateSubmitted.slice(0, 10);
  const name = [fieldValue(sub.formResponse, /^pr[ée]nom|first/i), fieldValue(sub.formResponse, /^name$|^nom$|last/i)].filter(Boolean).join(' ') || null;
  const signal = {
    typeKey: role === 'simulator' ? 'simulator_completed' : 'contact_form',
    occurredAt: sub.dateSubmitted,
    email,
    label: name,
    // Message content is NOT copied (data minimisation): only the fact that a request was made.
    evidence: { excerpt: role === 'simulator' ? `Simulateur complété sur le site (${sub.displayName ?? 'formulaire'})` : `Demande via « ${sub.displayName ?? 'Contact'} » sur pharmagreen.fr` },
    dedupKey: role === 'simulator' ? `simulator:${email}:${day}` : `webflow:contact:${sub.id}`,
  };
  const ageDays = (now - new Date(sub.dateSubmitted).getTime()) / DAY;
  const suppression =
    ageDays < cfg.inboundExclusionDays
      ? { listKey: 'inbound_actif', email, reason: `Lead inbound (${role === 'simulator' ? 'simulateur' : 'formulaire de contact'}) : traité par les commerciaux`, externalRef: `webflow:${sub.id}:inbound`, ttlDays: Math.ceil(cfg.inboundExclusionDays - ageDays) }
      : null;
  // Simulator → Brevo follow-up sequence (3 emails over ~7 days): hard block for any outbound while it runs.
  const sequence =
    role === 'simulator' && ageDays < cfg.sequenceDays
      ? { listKey: 'sequence_simulateur', email, reason: 'Séquence de relance simulateur (Brevo) en cours : aucun email ni séquence', externalRef: `simulator-sequence:${email}:${day}`, ttlDays: cfg.sequenceDays - ageDays }
      : null;
  return { signal, suppression, sequence };
}

export const webflowAdapter: ConnectorAdapter = {
  key: 'webflow',
  async health(ctx) {
    try {
      const cfg = webflowConfigSchema.parse(ctx.config);
      const siteId = siteIdOf(ctx, cfg);
      const res = await readJson<{ forms: WfForm[] }>(`${BASE}/sites/${siteId}/forms?limit=100`, { headers: auth(ctx), fetchImpl: ctx.fetch, retries: 1 });
      const forms = groupForms(res.forms);
      return { ok: true, message: `Connecté : ${forms.length} formulaires distincts (${forms.filter((f) => f.role === 'simulator').length} simulateur, ${forms.filter((f) => f.role === 'contact').length} contact).`, discovered: { forms } };
    } catch (e) {
      const msg = e instanceof ConnectorHttpError && e.status === 401 ? 'Jeton refusé par Webflow (401) : il est invalide, révoqué ou ce n’est pas un jeton de site. Générez-en un nouveau dans Site settings → Apps & integrations → API access.' : e instanceof ConnectorHttpError && e.status === 403 ? 'Jeton valide mais sans le droit Forms : Read (403). Régénérez-le avec Forms en lecture.' : e instanceof ConnectorHttpError && e.status === 404 ? 'Site introuvable pour ce token.' : (e as Error).message;
      return { ok: false, message: msg };
    }
  },
  async run(ctx) {
    const cfg = webflowConfigSchema.parse(ctx.config);
    const siteId = siteIdOf(ctx, cfg);
    const out = emptyOutput();
    const now = Date.now();
    const active = cfg.forms.filter((f) => f.role !== 'ignore');
    if (!active.length) out.notes.push('Aucun formulaire marqué « simulateur » ou « contact » : testez la connexion puis configurez les formulaires.');
    for (const form of active) {
      let offset = 0;
      let kept = 0;
      for (;;) {
        const page = await readJson<{ formSubmissions: WfSubmission[]; pagination: { total: number } }>(
          `${BASE}/sites/${siteId}/form_submissions?elementId=${encodeURIComponent(form.elementId)}&limit=100&offset=${offset}`,
          { headers: auth(ctx), fetchImpl: ctx.fetch, signal: ctx.signal },
        );
        for (const sub of page.formSubmissions) {
          out.read += 1;
          if (now - new Date(sub.dateSubmitted).getTime() > cfg.lookbackDays * DAY) continue;
          const m = mapSubmission(sub, form.role as 'simulator' | 'contact', cfg, now);
          if (!m) continue;
          kept += 1;
          out.signals.push(m.signal);
          if (m.suppression) out.suppressions.push(m.suppression);
          if (m.sequence) out.suppressions.push(m.sequence);
        }
        offset += page.formSubmissions.length;
        if (page.formSubmissions.length === 0 || offset >= page.pagination.total) break;
        await pause(1000);
      }
      out.notes.push(`« ${form.name} » : ${kept} soumission(s) retenue(s) sur ${cfg.lookbackDays} jours.`);
    }
    return out;
  },
};
