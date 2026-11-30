import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from './index.js';
import { contacts, identityMatches, meetings, signals, suppressionEntries } from './schema.js';

/**
 * Identity review (ADR 0002): accepting a match, by a person or automatically.
 * Automatic acceptance only on certain evidence: an email already known for exactly ONE pharmacy (RPPS, HubSpot
 * contact, lemlist lead, previous decision), or an email domain that belongs to exactly one pharmacy (never a webmail).
 */

/** Free / ISP mailboxes: their domain says nothing about the pharmacy. */
export const WEBMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.fr', 'yahoo.com', 'hotmail.fr', 'hotmail.com', 'outlook.fr', 'outlook.com', 'live.fr', 'live.com', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'neuf.fr', 'club-internet.fr', 'laposte.net', 'bbox.fr',
  'numericable.fr', 'aol.com', 'aol.fr', 'gmx.fr', 'gmx.com', 'protonmail.com', 'proton.me', 'yandex.com', 'mail.com', 'noos.fr', 'cegetel.net',
  'aliceadsl.fr', 'dbmail.com', 'voila.fr', 'nordnet.fr', 'mailo.com', 'ymail.com', 'apicrypt.org', 'mssante.fr', 'pharmacien.mssante.fr',
]);

export const emailDomain = (email: string): string | null => {
  const d = email.split('@')[1]?.trim().toLowerCase();
  return d && d.includes('.') && !WEBMAIL_DOMAINS.has(d) && !d.endsWith('.mssante.fr') ? d : null;
};

/** email → organization, only when the email (or its own domain) points to a single pharmacy. */
export async function emailOwners(db: Db, emails: string[]): Promise<{ byEmail: Map<string, string>; byDomain: Map<string, string> }> {
  const byEmail = new Map<string, string>();
  const byDomain = new Map<string, string>();
  const list = [...new Set(emails.map((e) => e.toLowerCase()))];
  for (let i = 0; i < list.length; i += 2000) {
    const part = list.slice(i, i + 2000);
    const rows = (
      await db.execute<{ e: string; org: string }>(sql`
        select lower(c.email) as e, min(c.organization_id::text) as org
        from contacts c join organizations o on o.id = c.organization_id
        where c.deleted_at is null and o.deleted_at is null and lower(c.email) in ${part}
        group by lower(c.email) having count(distinct c.organization_id) = 1`)
    ).rows;
    for (const r of rows) byEmail.set(r.e, r.org);
  }
  const domains = [...new Set(list.map(emailDomain).filter(Boolean) as string[])];
  for (let i = 0; i < domains.length; i += 2000) {
    const part = domains.slice(i, i + 2000);
    const rows = (
      await db.execute<{ d: string; org: string }>(sql`
        select split_part(lower(c.email), '@', 2) as d, min(c.organization_id::text) as org
        from contacts c join organizations o on o.id = c.organization_id
        where c.deleted_at is null and o.deleted_at is null and c.email like '%@%'
          and split_part(lower(c.email), '@', 2) in ${part}
        group by 1 having count(distinct c.organization_id) = 1`)
    ).rows;
    for (const r of rows) byDomain.set(r.d, r.org);
  }
  return { byEmail, byDomain };
}

export interface AcceptResult {
  signalCreated: boolean;
}

/** Releases the pending signal, remembers the email as a contact, and attaches blacklist entries / bookings by email. */
export async function acceptIdentityMatch(
  db: Db,
  m: typeof identityMatches.$inferSelect,
  orgId: string,
  opts: { decidedBy: string | null; note?: string | null; method?: (typeof identityMatches.$inferSelect)['method']; confidence?: number },
): Promise<AcceptResult> {
  await db
    .update(identityMatches)
    .set({ status: 'accepted', candidateOrgId: orgId, decidedBy: opts.decidedBy, decidedAt: new Date(), note: opts.note ?? null, ...(opts.method ? { method: opts.method } : {}), ...(opts.confidence !== undefined ? { confidence: opts.confidence } : {}) })
    .where(eq(identityMatches.id, m.id));
  let signalCreated = false;
  const data = (m.externalData ?? {}) as Record<string, string | null>;
  if (data.signal) {
    const p = JSON.parse(data.signal) as { typeKey: string; occurredAt: string; evidence: Record<string, unknown>; dedupKey: string; confidence?: number };
    const r = await db
      .insert(signals)
      .values({ organizationId: orgId, signalTypeKey: p.typeKey, occurredAt: new Date(p.occurredAt), source: m.source, evidence: p.evidence, confidence: p.confidence ?? 1, dedupKey: p.dedupKey })
      .onConflictDoNothing()
      .returning({ id: signals.id });
    signalCreated = r.length > 0;
  }
  const email = data.email?.toLowerCase();
  if (email) {
    const [known] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.organizationId, orgId), sql`lower(${contacts.email}) = ${email}`));
    if (!known) await db.insert(contacts).values({ organizationId: orgId, email, emailStatus: 'unknown', role: 'autre', isDecisionMaker: false });
    await db.update(suppressionEntries).set({ organizationId: orgId }).where(and(isNull(suppressionEntries.organizationId), sql`lower(${suppressionEntries.email}) = ${email}`));
    await db.update(meetings).set({ organizationId: orgId }).where(and(isNull(meetings.organizationId), sql`lower(${meetings.inviteeEmail}) = ${email}`));
  }
  return { signalCreated };
}

/**
 * Re-tries every pending match that carries an email: known email first, then a pharmacy-specific domain.
 * Run after each sync (new contacts may have arrived) and on demand (`pnpm cli identity:auto`).
 */
export async function autoResolvePendingMatches(db: Db): Promise<{ checked: number; byEmail: number; byDomain: number; orgIds: string[] }> {
  const pending = await db.select().from(identityMatches).where(and(eq(identityMatches.status, 'pending'), sql`coalesce(${identityMatches.externalData}->>'email', '') <> ''`));
  if (!pending.length) return { checked: 0, byEmail: 0, byDomain: 0, orgIds: [] };
  const { byEmail, byDomain } = await emailOwners(db, pending.map((m) => (m.externalData as Record<string, string>).email!));
  let nEmail = 0, nDomain = 0;
  const touched = new Set<string>();
  for (const m of pending) {
    const email = (m.externalData as Record<string, string>).email!.toLowerCase();
    const viaEmail = byEmail.get(email);
    const d = emailDomain(email);
    const viaDomain = !viaEmail && d ? byDomain.get(d) : undefined;
    const orgId = viaEmail ?? viaDomain;
    if (!orgId) continue;
    await acceptIdentityMatch(db, m, orgId, {
      decidedBy: null,
      method: viaEmail ? 'email' : 'domain',
      confidence: viaEmail ? 0.95 : 0.85,
      note: viaEmail ? 'Rattaché automatiquement : email déjà connu pour cette officine.' : `Rattaché automatiquement : domaine « ${d} » propre à cette officine.`,
    });
    touched.add(orgId);
    if (viaEmail) nEmail += 1;
    else nDomain += 1;
  }
  return { checked: pending.length, byEmail: nEmail, byDomain: nDomain, orgIds: [...touched] };
}

/** Pending matches still waiting for a person (for notes and the dashboard). */
export async function pendingMatchCount(db: Db, sources?: string[]): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(identityMatches)
    .where(and(eq(identityMatches.status, 'pending'), sources ? inArray(identityMatches.source, sources) : undefined));
  return r?.n ?? 0;
}
