import { resolveMx, resolve4, resolve6 } from 'node:dns/promises';
import { sql } from 'drizzle-orm';
import type { Db } from './index.js';

/**
 * Free email checks, no third-party tool (deliverability first):
 * 1. syntax;
 * 2. the domain can receive mail (MX record, or an A/AAAA record as implicit MX, RFC 5321 §5.1), cached 30 days;
 * 3. evidence from our own campaigns: an active « bounce » entry → invalid; a lemlist lead that opened, clicked,
 *    replied or was tagged interested → the mailbox exists → valid.
 * A reachable domain does not prove the mailbox exists: those emails stay « unknown » (never promoted to « valid »).
 */

const SYNTAX = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const CACHE_KEY = 'email_domains';
const RECHECK_MS = 30 * 86_400_000;

export type DomainVerdict = 'ok' | 'dead' | 'unknown';
export type Resolver = (domain: string) => Promise<DomainVerdict>;

const withTimeout = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
const notFound = (e: unknown) => ['ENOTFOUND', 'ENODATA', 'ENODOMAIN', 'NXDOMAIN'].includes((e as { code?: string }).code ?? '');

/** DNS verdict: « dead » only on a definite answer (no such domain / no mail host); network errors stay « unknown ». */
export const dnsResolver: Resolver = async (domain) => {
  try {
    const mx = await withTimeout(resolveMx(domain), 5000);
    if (mx.some((r) => r.exchange && r.exchange !== '.')) return 'ok';
    if (mx.length) return 'dead'; // « null MX » (RFC 7505): the domain explicitly accepts no mail
  } catch (e) {
    if (!notFound(e)) return 'unknown';
  }
  for (const r of [resolve4, resolve6]) {
    try {
      if ((await withTimeout(r(domain), 5000)).length) return 'ok';
    } catch (e) {
      if (!notFound(e)) return 'unknown';
    }
  }
  return 'dead';
};

export interface EmailCheckReport {
  domainsChecked: number;
  deadDomains: number;
  invalid: number;
  valid: number;
}

export async function checkContactEmails(db: Db, opts: { resolver?: Resolver; now?: Date; concurrency?: number } = {}): Promise<EmailCheckReport> {
  const resolver = opts.resolver ?? dnsResolver;
  const now = opts.now ?? new Date();

  // 1. Syntax.
  const bad = await db.execute(sql`update contacts set email_status = 'invalid', updated_at = ${now}
    where deleted_at is null and email is not null and email_status <> 'invalid' and email !~ ${SYNTAX.source}`);
  let invalid = bad.rowCount ?? 0;

  // 2. Domains (cached).
  const [cacheRow] = (await db.execute<{ value: Record<string, { v: DomainVerdict; at: string }> }>(sql`select value from system_state where key = ${CACHE_KEY}`)).rows;
  const cache: Record<string, { v: DomainVerdict; at: string }> = cacheRow?.value ?? {};
  const domains = (
    await db.execute<{ d: string }>(sql`select distinct split_part(lower(email), '@', 2) as d from contacts
      where deleted_at is null and email is not null and email_status in ('unknown', 'risky') and email ~ ${SYNTAX.source}`)
  ).rows.map((r) => r.d);
  const todo = domains.filter((d) => !cache[d] || cache[d]!.v === 'unknown' || now.getTime() - Date.parse(cache[d]!.at) > RECHECK_MS);
  const conc = opts.concurrency ?? 10;
  for (let i = 0; i < todo.length; i += conc) {
    await Promise.all(todo.slice(i, i + conc).map(async (d) => (cache[d] = { v: await resolver(d), at: now.toISOString() })));
  }
  await db.execute(sql`insert into system_state (key, value) values (${CACHE_KEY}, ${JSON.stringify(cache)}::jsonb)
    on conflict (key) do update set value = excluded.value, updated_at = now()`);
  const dead = domains.filter((d) => cache[d]?.v === 'dead');
  if (dead.length) {
    const r = await db.execute(sql`update contacts set email_status = 'invalid', updated_at = ${now}
      where deleted_at is null and email_status in ('unknown', 'risky') and split_part(lower(email), '@', 2) in ${dead}`);
    invalid += r.rowCount ?? 0;
  }

  // 3. Our own evidence: bounces → invalid.
  const b = await db.execute(sql`update contacts c set email_status = 'invalid', updated_at = ${now}
    where c.deleted_at is null and c.email_status <> 'invalid' and exists (
      select 1 from suppression_entries e where e.list_key = 'bounce' and e.removed_at is null and lower(e.email) = lower(c.email))`);
  invalid += b.rowCount ?? 0;

  return { domainsChecked: todo.length, deadDomains: dead.length, invalid, valid: 0 };
}

/** Emails proven deliverable by an engagement in our campaigns (opened, clicked, replied, interested). */
export async function markDeliveredEmails(db: Db, emails: string[], now = new Date()): Promise<number> {
  const list = [...new Set(emails.map((e) => e.toLowerCase()))];
  let n = 0;
  for (let i = 0; i < list.length; i += 2000) {
    const part = list.slice(i, i + 2000);
    const r = await db.execute(sql`update contacts set email_status = 'valid', updated_at = ${now}
      where deleted_at is null and email_status in ('unknown', 'risky') and lower(email) in ${part}`);
    n += r.rowCount ?? 0;
  }
  return n;
}
