import { createHmac, timingSafeEqual } from 'node:crypto';
import { calendlyConfigSchema, type CalendlyConfig } from '@pg/shared';
import { ConnectorHttpError, readJson } from './http.js';
import { emptyOutput, type ConnectorAdapter, type ConnectorContext, type MeetingFact, type SignalFact } from './types.js';

/**
 * Calendly API v2 — READ ONLY (verified 2026-11-27 on developer.calendly.com, see docs/SOURCES.md):
 * - GET /users/me                                  → user + current_organization URIs
 * - GET /scheduled_events?organization|user=…&min_start_time=…&sort=start_time:asc&count=100&page_token=…
 *   (no « updated since » filter: we read a start_time window and compare updated_at ourselves)
 * - GET /scheduled_events/{uuid}/invitees?count=100 → email, name, status, created_at, cancellation, no_show,
 *   rescheduled, questions_and_answers, tracking (UTM)
 * Rate limits: 500 req/user/min (paid), 50 (free) → invitees are only re-read when the event changed or is recent.
 * Webhooks (invitee.created / invitee.canceled / invitee_no_show.*) are verified with `verifyCalendlySignature`
 * and simply trigger this same read: one code path, idempotent.
 */

const BASE = 'https://api.calendly.com';
const DAY = 86_400_000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface CalEvent {
  uri: string;
  name: string;
  status: 'active' | 'canceled';
  start_time: string;
  end_time?: string;
  updated_at?: string;
  event_memberships?: Array<{ user_name?: string; user_email?: string }>;
}
export interface CalInvitee {
  uri: string;
  email?: string | null;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  status: 'active' | 'canceled';
  created_at: string;
  rescheduled?: boolean;
  cancellation?: { canceled_by?: string; canceler_type?: string; created_at?: string } | null;
  no_show?: { created_at?: string } | null;
  questions_and_answers?: Array<{ question: string; answer: string }>;
  text_reminder_number?: string | null;
  tracking?: Record<string, string | null> | null;
}
interface Page<T> {
  collection: T[];
  pagination: { next_page_token?: string | null };
}

const auth = (ctx: ConnectorContext) => {
  if (!ctx.secrets.token) throw new Error('Jeton Calendly manquant.');
  return { authorization: `Bearer ${ctx.secrets.token}` };
};

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const answer = (inv: CalInvitee, needle: string): string | null => {
  if (!needle) return null;
  const qa = inv.questions_and_answers?.find((q) => norm(q.question).includes(norm(needle)));
  const v = qa?.answer?.trim();
  return v ? v.slice(0, 200) : null;
};
const fmt = (iso: string) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' }).format(new Date(iso));

/** Pure mapper: one (event, invitee) → meeting row + signals. Free-text answers are never copied. */
export function mapInvitee(ev: CalEvent, inv: CalInvitee, cfg: CalendlyConfig) {
  const email = inv.email?.trim().toLowerCase() || null;
  const phone = answer(inv, cfg.phoneQuestion) ?? inv.text_reminder_number ?? null;
  const pharmacyName = answer(inv, cfg.pharmacyQuestion);
  const inviteeName = inv.name?.trim() || [inv.first_name, inv.last_name].filter(Boolean).join(' ') || null;
  const canceled = inv.status === 'canceled' || ev.status === 'canceled';
  const canceledAt = inv.cancellation?.created_at ?? (canceled ? (ev.updated_at ?? null) : null);
  const utm = Object.fromEntries(Object.entries(inv.tracking ?? {}).filter(([k, v]) => k.startsWith('utm_') && v)) as Record<string, string | null>;
  const meeting: MeetingFact = {
    externalId: inv.uri,
    eventUri: ev.uri,
    eventName: ev.name,
    hostName: ev.event_memberships?.[0]?.user_name ?? null,
    startTime: ev.start_time,
    endTime: ev.end_time ?? null,
    status: canceled ? 'canceled' : 'active',
    noShow: !!inv.no_show,
    rescheduled: !!inv.rescheduled,
    inviteeName,
    email,
    phone,
    pharmacyName,
    bookedAt: inv.created_at,
    canceledAt,
    canceledBy: canceled ? (inv.cancellation?.canceler_type ?? null) : null,
    utm,
  };
  const base = { email, phone, label: [pharmacyName, inviteeName].filter(Boolean).join(' — ') || email };
  const signals: SignalFact[] = [
    { ...base, typeKey: 'meeting_booked', occurredAt: inv.created_at, evidence: { excerpt: `RDV « ${ev.name} » pris pour le ${fmt(ev.start_time)}` }, dedupKey: `calendly:booked:${inv.uri}` },
  ];
  // A reschedule cancels the old invitee and creates a new one: not a real cancellation.
  if (canceled && !inv.rescheduled) {
    signals.push({ ...base, typeKey: 'meeting_canceled', occurredAt: canceledAt ?? inv.created_at, evidence: { excerpt: `RDV du ${fmt(ev.start_time)} annulé${inv.cancellation?.canceler_type === 'host' ? ' par Pharmagreen' : ''}` }, dedupKey: `calendly:canceled:${inv.uri}`, reviewIfUnmatched: false });
  }
  if (inv.no_show) {
    signals.push({ ...base, typeKey: 'meeting_no_show', occurredAt: inv.no_show.created_at ?? ev.start_time, evidence: { excerpt: `Absent au RDV du ${fmt(ev.start_time)}` }, dedupKey: `calendly:noshow:${inv.uri}`, reviewIfUnmatched: false });
  }
  return { meeting, signals };
}

/** Calendly-Webhook-Signature: `t=<unix>,v1=<hex>` = HMAC-SHA256(key, `${t}.${rawBody}`). Tolerance 3 min (docs example). */
export function verifyCalendlySignature(header: string | undefined, rawBody: string, signingKey: string, nowMs = Date.now(), toleranceSec = 180): boolean {
  if (!header || !signingKey) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=', 2) as [string, string]));
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || !v1 || !/^[a-f0-9]+$/i.test(v1)) return false;
  if (Math.abs(nowMs / 1000 - t) > toleranceSec) return false;
  const expected = createHmac('sha256', signingKey).update(`${parts.t}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(v1, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function whoAmI(ctx: ConnectorContext) {
  const me = await readJson<{ resource: { uri: string; name: string; current_organization: string } }>(`${BASE}/users/me`, { headers: auth(ctx), fetchImpl: ctx.fetch, retries: 1 });
  return me.resource;
}

export const calendlyAdapter: ConnectorAdapter = {
  key: 'calendly',
  async health(ctx) {
    try {
      const me = await whoAmI(ctx);
      type Types = { collection: Array<{ name: string; custom_questions?: Array<{ name: string }> }> };
      const get = (q: string) => readJson<Types>(`${BASE}/event_types?${q}&active=true&count=100`, { headers: auth(ctx), fetchImpl: ctx.fetch, retries: 1 });
      // Informative only (needs event_types:read): the sync itself works without it.
      const types = await get(`organization=${encodeURIComponent(me.current_organization)}`)
        .catch(() => get(`user=${encodeURIComponent(me.uri)}`))
        .catch((): Types => ({ collection: [] }));
      return {
        ok: true,
        message: `Connecté en tant que « ${me.name} » : ${types.collection.length} type(s) de RDV actif(s).`,
        discovered: { eventTypes: types.collection.map((t) => ({ name: t.name, questions: (t.custom_questions ?? []).map((q) => q.name) })) },
      };
    } catch (e) {
      const msg = e instanceof ConnectorHttpError && e.status === 401 ? 'Jeton refusé (401) : vérifiez qu’il est valide et non révoqué.' : e instanceof ConnectorHttpError && e.status === 403 ? 'Scope manquant (403) : il faut au moins scheduled_events:read et users:read.' : (e as Error).message;
      return { ok: false, message: msg };
    }
  },
  async run(ctx) {
    const cfg = calendlyConfigSchema.parse(ctx.config);
    const out = emptyOutput();
    out.meetings = [];
    const now = Date.now();
    const me = await whoAmI(ctx);
    const seen = (ctx.cursor?.events ?? {}) as Record<string, string>;
    const nextSeen: Record<string, string> = {};
    const minStart = new Date(now - Math.max(cfg.lookbackDays, cfg.freezeDaysAfter) * DAY).toISOString();
    // Organization scope needs an org admin token; fall back to the token owner's own events.
    let scope = `organization=${encodeURIComponent(me.current_organization)}`;
    const list = async (token: string | null) =>
      readJson<Page<CalEvent>>(`${BASE}/scheduled_events?${scope}&min_start_time=${encodeURIComponent(minStart)}&sort=start_time:asc&count=100${token ? `&page_token=${encodeURIComponent(token)}` : ''}`, { headers: auth(ctx), fetchImpl: ctx.fetch, signal: ctx.signal });
    let first: Page<CalEvent>;
    try {
      first = await list(null);
    } catch (e) {
      if (!(e instanceof ConnectorHttpError && e.status === 403)) throw e;
      scope = `user=${encodeURIComponent(me.uri)}`;
      out.notes.push('Jeton non administrateur : seuls les RDV de son propriétaire sont lus.');
      first = await list(null);
    }
    const events: CalEvent[] = [];
    for (let page: Page<CalEvent> | null = first; page; ) {
      events.push(...page.collection);
      const next: string | null = page.pagination.next_page_token ?? null;
      page = next ? await list(next) : null;
    }
    // Invitees are re-read only if the event is new, changed, or around now (no-show is marked after the meeting).
    // Unchanged bookings stay as they are in the `meetings` table; the « RDV planifié » blacklist is rebuilt from it.
    let fetched = 0;
    for (const ev of events) {
      const stamp = ev.updated_at ?? ev.start_time;
      const recent = Math.abs(new Date(ev.start_time).getTime() - now) < 3 * DAY;
      nextSeen[ev.uri] = stamp;
      if (seen[ev.uri] === stamp && !recent) continue;
      const uuid = ev.uri.split('/').pop()!;
      let tok: string | null = null;
      do {
        const p: Page<CalInvitee> = await readJson<Page<CalInvitee>>(`${BASE}/scheduled_events/${uuid}/invitees?count=100${tok ? `&page_token=${encodeURIComponent(tok)}` : ''}`, { headers: auth(ctx), fetchImpl: ctx.fetch, signal: ctx.signal });
        for (const inv of p.collection) {
          out.read += 1;
          const m = mapInvitee(ev, inv, cfg);
          out.meetings.push(m.meeting);
          out.signals.push(...m.signals);
        }
        tok = p.pagination.next_page_token ?? null;
        fetched += 1;
        await pause(150);
      } while (tok);
    }
    out.meetingFreezeDays = cfg.freezeDaysAfter;
    out.notes.push(`${events.length} RDV sur la période, ${fetched} lecture(s) d’invités (${out.meetings.length} réservation(s) nouvelles ou modifiées).`);
    return { ...out, nextCursor: { events: nextSeen } };
  },
};
