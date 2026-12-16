import { and, eq, inArray, isNotNull, isNull, like, or, sql } from 'drizzle-orm';
import { adapterFor, type ConnectorContext, type OAuthStore, type OrgFact, type OrgUpsert, type SyncOutput } from '@pg/connectors';
import type { Db } from './index.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { activeSuppression } from './dsl-compiler.js';
import { recomputeScores } from './scoring-service.js';
import { refreshList } from './lists-service.js';
import { runEnabledRules } from './rules-service.js';
import { storeGrowthMeetings } from './growth-service.js';
import { connectors, contacts, credentials, fieldProvenance, identityMatches, lists, meetings, organizations, signals, suppressionEntries, suppressionLists, syncRuns } from './schema.js';
import { closeSimulatorSequences, rebuildMeetingFreeze } from './inbound-service.js';
import { runEnabledScenarios } from './scenario-service.js';
import { autoResolvePendingMatches, emailDomain, emailOwners } from './identity-service.js';
import { checkContactEmails, markDeliveredEmails } from './email-check-service.js';
import { refreshPartnerProximity } from './proximity-service.js';
import { addressKey, distanceMeters, hasMoved } from './address.js';

/**
 * Sync engine: runs a READ-ONLY connector and applies its output to the platform DB.
 * Owned blacklists are re-synchronized per source: facts no longer present are removed (with a reason), never deleted.
 */

const DAY = 86_400_000;
const chunk = <T>(arr: T[], n: number): T[][] => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const normalizeName = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/\b(pharmacie|grande|principale|selarl|selas|snc|sarl|eurl|sas)\b/g, '').replace(/\s+/g, ' ').trim();

export async function connectorContext(db: Db, key: string, masterKey: string): Promise<ConnectorContext & { label: string }> {
  const [row] = await db.select().from(connectors).where(eq(connectors.key, key));
  if (!row) throw new Error(`Connecteur inconnu : ${key}`);
  const creds = await db.select().from(credentials).where(like(credentials.key, `${key}:%`));
  const secrets: Record<string, string> = Object.fromEntries(creds.map((c) => [c.key.slice(key.length + 1), decryptSecret(c, masterKey)]));
  // Extra Airtable tables reuse the main Airtable access (token, or OAuth integration + authorization) unless they have their own.
  let config = (row.config ?? {}) as Record<string, unknown>;
  let oauthKey = key;
  if (key.startsWith('airtable_')) {
    if (!secrets.token) {
      const [main] = await db.select().from(credentials).where(eq(credentials.key, 'airtable:token'));
      if (main) secrets.token = decryptSecret(main, masterKey);
    }
    if (!config.oauthClientId) {
      const [mainRow] = await db.select({ config: connectors.config }).from(connectors).where(eq(connectors.key, 'airtable'));
      const mainCfg = (mainRow?.config ?? {}) as Record<string, unknown>;
      if (mainCfg.oauthClientId) {
        config = { ...config, oauthClientId: mainCfg.oauthClientId };
        oauthKey = 'airtable';
        const [sec] = await db.select().from(credentials).where(eq(credentials.key, 'airtable:oauthClientSecret'));
        if (sec && !secrets.oauthClientSecret) secrets.oauthClientSecret = decryptSecret(sec, masterKey);
      }
    }
  }
  // OAuth material (registered client, tokens, PKCE verifier) is not a « secret field » of the form: kept apart.
  for (const k of Object.keys(secrets)) if (k.startsWith('oauth_')) delete secrets[k];
  return { label: row.label, secrets, config, oauth: { store: oauthStore(db, oauthKey, masterKey), redirectUrl: oauthRedirectUrl() } };
}

/** Where the authorization server sends the person back (must be reachable by their browser). */
// Same origin as the web app by default: the dev server proxies /api to the API, and Caddy does the same in production.
export const oauthRedirectUrl = (): string =>
  `${(process.env.API_PUBLIC_URL ?? process.env.WEB_ORIGIN ?? `http://localhost:${process.env.API_PORT ?? 3001}`).replace(/\/$/, '')}/api/connectors/oauth/callback`;

/** Encrypted OAuth store in `credentials` (`<connector>:oauth_*`), same AES-256-GCM key as every other secret. */
export function oauthStore(db: Db, key: string, masterKey: string): OAuthStore {
  const full = (field: string) => `${key}:${field}`;
  return {
    async get(field) {
      const [r] = await db.select().from(credentials).where(eq(credentials.key, full(field)));
      return r ? decryptSecret(r, masterKey) : null;
    },
    async set(field, value) {
      if (value === null) {
        await db.delete(credentials).where(eq(credentials.key, full(field)));
        return;
      }
      const enc = encryptSecret(value, masterKey, process.env.MASTER_KEY_ID ?? 'k1');
      await db
        .insert(credentials)
        .values({ key: full(field), ...enc, last4: '····' })
        .onConflictDoUpdate({ target: credentials.key, set: { ...enc, last4: '····', updatedAt: new Date() } });
    },
  };
}

/** Last 9 digits of a French phone number (« 06 12 34 56 78 », « +33 6 12… » → « 612345678 »). */
export const phoneKey = (p: string | null | undefined): string | null => {
  const d = (p ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
};

/** « Jean-Éric DUPONT 💊 » → « jean eric dupont » (same normalization as the SQL side); one word only → null. */
export const nameKey = (v: string | null | undefined): string | null => {
  const k = (v ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
  return k.includes(' ') ? k : null;
};

export interface ApplyStats {
  meetingsUpserted: number;
  contactsCreated: number;
  contactsUpdated: number;
  signalsCreated: number;
  pendingReview: number;
  organizationsCreated: number;
  organizationsUpdated: number;
  closed: number;
  linked: number;
  suppressionsAdded: number;
  removed: number;
  unmatched: number;
  unmatchedSample: string[];
}

const fullAddress = (a: { addressLine: string | null; postalCode: string | null; city: string | null }) => [a.addressLine, [a.postalCode, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
const frDay = (d: Date | string) => new Date(d).toISOString().slice(0, 10).split('-').reverse().join('/');
const phone9 = (p: string | null) => (p ? p.replace(/\D/g, '').slice(-9) : '');

/** Window, in days, between a closure and an opening for them to count as one transfer or regroupement. */
export const TRANSFER_WINDOW_DAYS = 120;
/** A new pharmacy within this distance of one that closed (same commune, same window) is treated as its transfer. */
export const TRANSFER_MAX_METERS = 1000;
/** Pharmacies of the same commune within this distance of a closed one get « Fermeture d'une officine voisine ». */
export const NEIGHBOUR_MAX_METERS = 1500;
export const NEIGHBOURS_MAX = 8;

/**
 * FINESS changes → transfer and regroupement signals (ADR 0023), then genuine openings.
 * - A new FINESS opening in the commune of a pharmacy closed within ±120 days, run by the same company (SIREN, FINESS
 *   EJ or phone) or less than 1 km away, is the transfer of that pharmacy: « Transfert » signal instead of « Ouverture ».
 * - A pharmacy that closes while another establishment of the same company (SIREN or FINESS EJ) stays open in the same
 *   department: « Regroupement » signal on the one that stays.
 */
async function insertTransfersAndOpenings(
  db: Db,
  source: string,
  input: { openingCandidates: Array<{ id: string; o: OrgUpsert }>; closedNow: Array<{ id: string; o: OrgUpsert }>; moves: Array<typeof signals.$inferInsert> },
): Promise<number> {
  const rows: Array<typeof signals.$inferInsert> = [...input.moves];
  for (const { id, o } of input.openingCandidates) {
    const openedAt = new Date(o.openedAt as string);
    const closed = o.inseeCode
      ? await db
          .select({ finessEt: organizations.finessEt, siren: organizations.siren, finessEj: organizations.finessEj, phone: organizations.phone, closedAt: organizations.closedAt, addressLine: organizations.addressLine, postalCode: organizations.postalCode, city: organizations.city, lat: organizations.lat, lng: organizations.lng })
          .from(organizations)
          .where(
            and(
              eq(organizations.inseeCode, o.inseeCode),
              eq(organizations.status, 'closed'),
              eq(organizations.isDemo, false),
              isNull(organizations.deletedAt),
              sql`${organizations.closedAt} between ${new Date(openedAt.getTime() - TRANSFER_WINDOW_DAYS * DAY).toISOString().slice(0, 10)} and ${new Date(openedAt.getTime() + TRANSFER_WINDOW_DAYS * DAY).toISOString().slice(0, 10)}`,
            ),
          )
      : [];
    const from = closed.find(
      (c) =>
        (!!o.siren && c.siren === o.siren) ||
        (!!o.finessEj && c.finessEj === o.finessEj) ||
        (!!phone9(o.phone) && phone9(c.phone) === phone9(o.phone)) ||
        (c.lat != null && c.lng != null && o.lat != null && o.lng != null && distanceMeters({ lat: c.lat, lng: c.lng }, { lat: o.lat, lng: o.lng }) <= TRANSFER_MAX_METERS),
    );
    if (from) {
      rows.push({
        organizationId: id,
        signalTypeKey: 'pharmacy_transfer',
        occurredAt: openedAt,
        source,
        evidence: { excerpt: `Transfert : nouvel établissement FINESS ${o.finessEt} ouvert le ${frDay(openedAt)} à « ${fullAddress(o)} », l’officine FINESS ${from.finessEt} (« ${fullAddress(from)} ») a fermé le ${from.closedAt ? frDay(from.closedAt) : '?'}`, value: o.finessEt },
        dedupKey: `${source}:transfer:${from.finessEt}:${o.finessEt}`,
      });
    } else {
      rows.push({ organizationId: id, signalTypeKey: 'pharmacy_opening', occurredAt: openedAt, source, evidence: { excerpt: `Nouvel établissement FINESS ${o.finessEt} (catégorie 620)` }, dedupKey: `${source}:opening:${o.finessEt}` });
    }
  }
  for (const { id, o } of input.closedNow) {
    const same = [o.siren ? eq(organizations.siren, o.siren) : null, o.finessEj ? eq(organizations.finessEj, o.finessEj) : null].filter((x) => x !== null);
    const survivors = !same.length || !o.department ? [] : await db
      .select({ id: organizations.id, finessEt: organizations.finessEt })
      .from(organizations)
      .where(and(or(...same), eq(organizations.department, o.department), eq(organizations.status, 'active'), eq(organizations.isDemo, false), isNull(organizations.deletedAt), sql`${organizations.id} <> ${id}`));
    for (const s of survivors) {
      rows.push({
        organizationId: s.id,
        signalTypeKey: 'pharmacy_transfer',
        occurredAt: o.closedAt ? new Date(o.closedAt) : new Date(),
        source,
        evidence: { excerpt: `Regroupement : l’officine FINESS ${o.finessEt} (« ${fullAddress(o)} ») de la même société a fermé${o.closedAt ? ` le ${frDay(o.closedAt)}` : ''}`, value: o.finessEt },
        dedupKey: `${source}:transfer:${o.finessEt}:${s.finessEt}`,
      });
    }
    // Neither a regroupement nor a transfer: its patients go to the pharmacies nearby (ADR 0024).
    const replaced = input.openingCandidates.some((x) => rows.some((r) => r.organizationId === x.id && r.dedupKey === `${source}:transfer:${o.finessEt}:${x.o.finessEt}`));
    if (survivors.length || replaced || !o.inseeCode) continue;
    const neighbours = await db
      .select({ id: organizations.id, lat: organizations.lat, lng: organizations.lng })
      .from(organizations)
      .where(and(eq(organizations.inseeCode, o.inseeCode), eq(organizations.status, 'active'), eq(organizations.isDemo, false), isNull(organizations.deletedAt), sql`${organizations.id} <> ${id}`));
    const near = neighbours
      .map((n) => ({ id: n.id, d: n.lat != null && n.lng != null && o.lat != null && o.lng != null ? distanceMeters({ lat: n.lat, lng: n.lng }, { lat: o.lat, lng: o.lng }) : null }))
      .filter((n) => n.d === null || n.d <= NEIGHBOUR_MAX_METERS)
      .sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity))
      .slice(0, NEIGHBOURS_MAX);
    for (const n of near) {
      rows.push({
        organizationId: n.id,
        signalTypeKey: 'nearby_pharmacy_closed',
        occurredAt: o.closedAt ? new Date(o.closedAt) : new Date(),
        source,
        evidence: { excerpt: `Fermeture d’une officine voisine${n.d !== null ? ` à ${Math.max(100, Math.round(n.d / 100) * 100)} m` : ''} (FINESS ${o.finessEt}, « ${fullAddress(o)} »${o.closedAt ? `, le ${frDay(o.closedAt)}` : ''})`, value: o.finessEt },
        dedupKey: `${source}:neighbour_closed:${o.finessEt}:${n.id}`,
      });
    }
  }
  if (!rows.length) return 0;
  let created = 0;
  for (const part of chunk(rows, 1000)) created += (await db.insert(signals).values(part).onConflictDoNothing().returning({ id: signals.id })).length;
  return created;
}

export async function applySyncOutput(db: Db, source: string, out: SyncOutput, now = new Date()): Promise<ApplyStats> {
  const stats: ApplyStats = { meetingsUpserted: 0, contactsCreated: 0, contactsUpdated: 0, signalsCreated: 0, pendingReview: 0, organizationsCreated: 0, organizationsUpdated: 0, closed: 0, linked: 0, suppressionsAdded: 0, removed: 0, unmatched: 0, unmatchedSample: [] };

  // 1. Organizations (referential, e.g. FINESS) — upsert by FINESS ET.
  if (out.organizations.length) {
    const [{ realCount } = { realCount: 0 }] = await db
      .select({ realCount: sql<number>`count(*)::int` })
      .from(organizations)
      .where(and(eq(organizations.isDemo, false), isNotNull(organizations.finessEt)));
    const firstImport = realCount === 0;
    const openingCandidates: Array<{ id: string; o: OrgUpsert }> = [];
    const closedNow: Array<{ id: string; o: OrgUpsert }> = [];
    const moves: Array<typeof signals.$inferInsert> = [];
    for (const part of chunk(out.organizations, 1000)) {
      const existing = await db
        .select({ id: organizations.id, finessEt: organizations.finessEt, status: organizations.status, addressLine: organizations.addressLine, postalCode: organizations.postalCode, city: organizations.city, inseeCode: organizations.inseeCode, lat: organizations.lat, lng: organizations.lng })
        .from(organizations)
        .where(inArray(organizations.finessEt, part.map((o) => o.finessEt)));
      const byFiness = new Map(existing.map((e) => [e.finessEt, e]));
      const toInsert = part.filter((o) => !byFiness.has(o.finessEt));
      const inserted = toInsert.length
        ? await db
            .insert(organizations)
            .values(
              toInsert.map((o) => ({
                name: o.name,
                legalName: o.legalName,
                normalizedName: normalizeName(o.name),
                finessEt: o.finessEt,
                finessEj: o.finessEj,
                siret: o.siret,
                siren: o.siren,
                nafCode: '47.73Z',
                nafVersion: 'NAF2008',
                addressLine: o.addressLine,
                postalCode: o.postalCode,
                city: o.city,
                inseeCode: o.inseeCode,
                department: o.department,
                lat: o.lat,
                lng: o.lng,
                phone: o.phone,
                status: o.status,
                openedAt: o.openedAt,
                closedAt: o.closedAt,
                isDemo: false,
              })),
            )
            .returning({ id: organizations.id, finessEt: organizations.finessEt })
        : [];
      stats.organizationsCreated += inserted.length;
      if (inserted.length) {
        await db.insert(fieldProvenance).values(
          inserted.flatMap((r) => ['name', 'siret', 'address'].map((field) => ({ entity: 'organization' as const, entityId: r.id, field, value: null, source, fetchedAt: now, confidence: 1 }))),
        );
      }
      // Opening candidates: new establishment opened recently (skipped on the very first import). Decided after the
      // loop: a new FINESS replacing a pharmacy closed nearby is a transfer, not an opening (ADR 0023).
      if (!firstImport) {
        for (const r of inserted) {
          const o = toInsert.find((x) => x.finessEt === r.finessEt)!;
          if (o.status === 'active' && o.openedAt && now.getTime() - new Date(o.openedAt).getTime() < 180 * DAY) openingCandidates.push({ id: r.id, o });
        }
      }
      for (const o of part.filter((x) => byFiness.has(x.finessEt))) {
        const e = byFiness.get(o.finessEt)!;
        if (e.status !== 'closed' && o.status === 'closed') {
          stats.closed += 1;
          closedNow.push({ id: e.id, o });
        }
        // Same FINESS, new address: a transfer (ADR 0023). Rewordings and geocoding noise are ignored.
        if (e.status === 'active' && o.status === 'active' && hasMoved(e, o)) {
          moves.push({
            organizationId: e.id,
            signalTypeKey: 'pharmacy_transfer',
            occurredAt: now,
            source,
            evidence: { excerpt: `Transfert : adresse modifiée dans FINESS, de « ${fullAddress(e)} » à « ${fullAddress(o)} »`, value: o.finessEt },
            dedupKey: `${source}:transfer:${o.finessEt}:${addressKey(o.addressLine).slice(0, 80)}`,
          });
        }
        await db
          .update(organizations)
          .set({
            name: o.name,
            legalName: o.legalName ?? undefined,
            siret: o.siret ?? undefined,
            siren: o.siren ?? undefined,
            finessEj: o.finessEj ?? undefined,
            addressLine: o.addressLine ?? undefined,
            postalCode: o.postalCode ?? undefined,
            city: o.city ?? undefined,
            inseeCode: o.inseeCode ?? undefined,
            department: o.department ?? undefined,
            lat: o.lat ?? undefined,
            lng: o.lng ?? undefined,
            phone: o.phone ?? undefined,
            status: o.status,
            closedAt: o.closedAt ?? undefined,
          })
          .where(eq(organizations.id, e.id));
        stats.organizationsUpdated += 1;
      }
    }
    stats.signalsCreated += await insertTransfersAndOpenings(db, source, { openingCandidates, closedNow, moves });
  }

  // 2. Resolve identifiers → organization ids (FINESS → SIRET → SIREN → HubSpot id), ADR 0002 order.
  const idFacts: Array<{ finess?: string | null; siret?: string | null }> = [...out.suppressions, ...out.links, ...out.signals, ...out.contacts, ...(out.orgFacts ?? []), ...(out.knownEmails ?? [])];
  const finessSet = [...new Set(idFacts.map((f) => f.finess).filter(Boolean) as string[])];
  const siretSet = [...new Set(idFacts.map((f) => f.siret).filter(Boolean) as string[])];
  const meetingFacts = out.meetings ?? [];
  const emailSet = [...new Set([...out.suppressions, ...out.signals, ...meetingFacts].map((f) => f.email?.toLowerCase()).filter(Boolean) as string[])];
  const phoneSet = [...new Set([...out.suppressions, ...out.signals, ...meetingFacts].map((f) => phoneKey(f.phone)).filter(Boolean) as string[])];
  const hsSet = [...new Set([...out.suppressions, ...(out.knownEmails ?? [])].map((f) => f.hubspotCompanyId).filter(Boolean) as string[])];
  const byFiness = new Map<string, string>();
  const bySiret = new Map<string, string>();
  const bySiren = new Map<string, string>();
  const byHs = new Map<string, string>();
  for (const part of chunk(finessSet, 2000)) {
    for (const r of await db.select({ id: organizations.id, f: organizations.finessEt }).from(organizations).where(and(inArray(organizations.finessEt, part), isNull(organizations.deletedAt)))) if (r.f) byFiness.set(r.f, r.id);
  }
  // Many CRMs store the legal-entity FINESS (EJ) in the « FINESS » field. Fallback (ADR 0002): an EJ that designates
  // exactly one real, live pharmacy is as good as its establishment number. Ambiguous EJs are ignored.
  const missingFiness = finessSet.filter((f) => !byFiness.has(f));
  for (const part of chunk(missingFiness, 2000)) {
    const rows = await db
      .select({ ej: organizations.finessEj, id: sql<string>`min(${organizations.id}::text)`, n: sql<number>`count(*)::int` })
      .from(organizations)
      .where(and(inArray(organizations.finessEj, part), isNull(organizations.deletedAt), eq(organizations.isDemo, false)))
      .groupBy(organizations.finessEj);
    for (const r of rows) if (r.ej && r.n === 1) byFiness.set(r.ej, r.id);
  }
  const sirets = siretSet.filter((s) => s.length === 14);
  const sirens = siretSet.filter((s) => s.length === 9);
  for (const part of chunk(sirets, 2000)) {
    for (const r of await db.select({ id: organizations.id, s: organizations.siret }).from(organizations).where(and(inArray(organizations.siret, part), isNull(organizations.deletedAt)))) if (r.s) bySiret.set(r.s, r.id);
  }
  for (const part of chunk(sirens, 2000)) {
    for (const r of await db.select({ id: organizations.id, s: organizations.siren }).from(organizations).where(and(inArray(organizations.siren, part), isNull(organizations.deletedAt)))) if (r.s) bySiren.set(r.s, r.id);
  }
  for (const part of chunk(hsSet, 2000)) {
    for (const r of await db.select({ id: organizations.id, h: organizations.hubspotCompanyId }).from(organizations).where(inArray(organizations.hubspotCompanyId, part))) if (r.h) byHs.set(r.h, r.id);
  }
  // Email → organization: exact contact email, then the pharmacy's generic email (ADR 0002, step 5).
  const byEmail = new Map<string, string>();
  for (const part of chunk(emailSet, 2000)) {
    for (const r of await db.select({ id: contacts.organizationId, e: contacts.email }).from(contacts).where(and(inArray(sql`lower(${contacts.email})`, part), isNull(contacts.deletedAt)))) if (r.e) byEmail.set(r.e.toLowerCase(), r.id);
    for (const r of await db.select({ id: organizations.id, e: organizations.emailGeneric }).from(organizations).where(and(inArray(sql`lower(${organizations.emailGeneric})`, part), isNull(organizations.deletedAt)))) if (r.e && !byEmail.has(r.e.toLowerCase())) byEmail.set(r.e.toLowerCase(), r.id);
  }
  // Phone → organization (ADR 0002, step 4): pharmacy phone, then a contact's phone. Ambiguous numbers are ignored.
  const byPhone = new Map<string, string | null>();
  const digits = (col: typeof organizations.phone | typeof contacts.phone) => sql<string>`right(regexp_replace(${col}, '[^0-9]', '', 'g'), 9)`;
  for (const part of chunk(phoneSet, 2000)) {
    const rows = [
      ...(await db.select({ id: organizations.id, k: digits(organizations.phone) }).from(organizations).where(and(inArray(digits(organizations.phone), part), isNull(organizations.deletedAt)))),
      ...(await db.select({ id: contacts.organizationId, k: digits(contacts.phone) }).from(contacts).where(and(inArray(digits(contacts.phone), part), isNull(contacts.deletedAt)))),
    ];
    for (const r of rows) byPhone.set(r.k, byPhone.has(r.k) && byPhone.get(r.k) !== r.id ? null : r.id);
  }
  // Domain → organization (ADR 0002, step 5): only a domain that belongs to a single pharmacy, never a webmail.
  const byDomain = (await emailOwners(db, emailSet)).byDomain;
  // Person name → organization (LinkedIn engagement): a contact's « first last », accents / case / punctuation ignored.
  // A name carried by contacts of several pharmacies is ambiguous and ignored (homonyms).
  const byName = new Map<string, string | null>();
  const nameSet = [...new Set(out.signals.map((f) => nameKey(f.personName)).filter(Boolean) as string[])];
  const contactName = sql<string>`trim(regexp_replace(lower(unaccent(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, ''))), '[^a-z]+', ' ', 'g'))`;
  for (const part of chunk(nameSet, 1000)) {
    for (const r of await db.select({ id: contacts.organizationId, k: contactName }).from(contacts).where(and(inArray(contactName, part), isNull(contacts.deletedAt))))
      byName.set(r.k, byName.has(r.k) && byName.get(r.k) !== r.id ? null : r.id);
  }
  const resolve = (f: { finess?: string | null; siret?: string | null; hubspotCompanyId?: string | null; email?: string | null; phone?: string | null; personName?: string | null }): string | null =>
    (f.finess && byFiness.get(f.finess)) ||
    (f.siret && (f.siret.length === 14 ? bySiret.get(f.siret) : bySiren.get(f.siret))) ||
    (f.hubspotCompanyId && byHs.get(f.hubspotCompanyId)) ||
    (f.email && byEmail.get(f.email.toLowerCase())) ||
    (phoneKey(f.phone) && byPhone.get(phoneKey(f.phone)!)) ||
    (f.email && byDomain.get(emailDomain(f.email) ?? '')) ||
    (nameKey(f.personName) && byName.get(nameKey(f.personName)!)) ||
    null;

  // 2-. Known emails (HubSpot contacts with a company, lemlist leads with a FINESS) → non decision-maker contacts.
  //     Matched by the pharmacy identifiers only (never by the email itself), then usable to match emails below.
  if (out.knownEmails?.length) {
    const wanted = new Map<string, { orgId: string; k: (typeof out.knownEmails)[number] }>();
    for (const k of out.knownEmails) {
      const orgId = resolve({ finess: k.finess, siret: k.siret, hubspotCompanyId: k.hubspotCompanyId });
      if (orgId) wanted.set(`${orgId}|${k.email.toLowerCase()}`, { orgId, k });
    }
    const emails = [...new Set([...wanted.values()].map((w) => w.k.email.toLowerCase()))];
    const existing = new Set<string>();
    for (const part of chunk(emails, 2000)) {
      for (const r of await db.select({ o: contacts.organizationId, e: contacts.email }).from(contacts).where(and(inArray(sql`lower(${contacts.email})`, part), isNull(contacts.deletedAt))))
        if (r.e) existing.add(`${r.o}|${r.e.toLowerCase()}`);
    }
    const rows = [...wanted.entries()]
      .filter(([key]) => !existing.has(key))
      .map(([, { orgId, k }]) => ({
        organizationId: orgId,
        email: k.email.toLowerCase(),
        firstName: k.firstName ?? null,
        lastName: k.lastName ?? null,
        hubspotContactId: k.hubspotContactId ?? null,
        lemlistLeadId: k.lemlistLeadId ?? null,
        role: 'autre' as const,
        emailStatus: 'unknown' as const,
        isDecisionMaker: false,
      }));
    for (const part of chunk(rows, 1000)) await db.insert(contacts).values(part);
    for (const w of wanted.values()) if (!byEmail.has(w.k.email.toLowerCase())) byEmail.set(w.k.email.toLowerCase(), w.orgId);
    stats.contactsCreated += rows.length;
  }
  if (out.deliveredEmails?.length) stats.contactsUpdated += await markDeliveredEmails(db, out.deliveredEmails, now);

  // 2a. Meetings (Calendly) — upsert by booking id; a previously reviewed attachment is kept if nothing matches now.
  for (const m of meetingFacts) {
    const orgId = resolve(m);
    const row = {
      source,
      externalId: m.externalId,
      eventUri: m.eventUri,
      eventName: m.eventName,
      hostName: m.hostName,
      startTime: new Date(m.startTime),
      endTime: m.endTime ? new Date(m.endTime) : null,
      status: m.status,
      noShow: m.noShow,
      rescheduled: m.rescheduled,
      inviteeName: m.inviteeName,
      inviteeEmail: m.email,
      inviteePhone: m.phone,
      pharmacyName: m.pharmacyName,
      bookedAt: new Date(m.bookedAt),
      canceledAt: m.canceledAt ? new Date(m.canceledAt) : null,
      canceledBy: m.canceledBy,
      utm: m.utm,
    };
    await db
      .insert(meetings)
      .values({ ...row, organizationId: orgId })
      .onConflictDoUpdate({ target: [meetings.source, meetings.externalId], set: { ...row, organizationId: sql`coalesce(${orgId}::uuid, ${meetings.organizationId})`, updatedAt: now } });
    stats.meetingsUpserted += 1;
  }

  // 2b. Contacts (RPPS titulaires) — upsert by RPPS within the organization.
  if (out.contacts.length) {
    const [{ known } = { known: 0 }] = await db.select({ known: sql<number>`count(*)::int` }).from(contacts).where(isNotNull(contacts.rpps));
    const firstContactImport = known === 0;
    const byOrg = Map.groupBy(out.contacts.filter((c) => byFiness.has(c.finess)), (c) => byFiness.get(c.finess)!);
    for (const orgChunk of chunk([...byOrg.keys()], 1000)) {
      const existing = await db.select().from(contacts).where(and(inArray(contacts.organizationId, orgChunk), isNull(contacts.deletedAt)));
      const exByOrg = Map.groupBy(existing, (c) => c.organizationId);
      const inserts: Array<typeof contacts.$inferInsert> = [];
      const newOwnerSignals: Array<typeof signals.$inferInsert> = [];
      for (const orgId of orgChunk) {
        const incoming = byOrg.get(orgId) ?? [];
        const ex = exByOrg.get(orgId) ?? [];
        const exRpps = new Map(ex.filter((c) => c.rpps).map((c) => [c.rpps as string, c]));
        const hadTitulaire = ex.some((c) => c.rpps && c.role === 'titulaire');
        const incomingRpps = new Set(incoming.map((c) => c.rpps).filter(Boolean) as string[]);
        for (const c of incoming) {
          const found = c.rpps ? exRpps.get(c.rpps) : undefined;
          if (found) {
            if (found.role !== 'titulaire' || !found.isDecisionMaker || (c.phone && found.phone !== c.phone)) {
              await db.update(contacts).set({ role: 'titulaire', isDecisionMaker: true, phone: c.phone ?? found.phone, email: found.email ?? c.email }).where(eq(contacts.id, found.id));
              stats.contactsUpdated += 1;
            }
            continue;
          }
          inserts.push({ organizationId: orgId, firstName: c.firstName, lastName: c.lastName, role: c.role, rpps: c.rpps, email: c.email, emailStatus: 'unknown', phone: c.phone, isDecisionMaker: c.isDecisionMaker });
          if (!firstContactImport && hadTitulaire && c.rpps) {
            newOwnerSignals.push({ organizationId: orgId, signalTypeKey: 'ownership_change_rpps', occurredAt: now, source, evidence: { excerpt: `Nouveau titulaire au RPPS : ${[c.firstName, c.lastName].filter(Boolean).join(' ')}` }, dedupKey: `${source}:titulaire:${orgId}:${c.rpps}` });
          }
        }
        // Former titulaires (no longer in the annuaire for this pharmacy) are kept but no longer decision makers.
        const gone = ex.filter((c) => c.rpps && c.role === 'titulaire' && !incomingRpps.has(c.rpps)).map((c) => c.id);
        if (gone.length) await db.update(contacts).set({ role: 'autre', isDecisionMaker: false }).where(inArray(contacts.id, gone));
        // The pharmacy's generic email/phone help email matching and outreach.
        const withEmail = incoming.find((c) => c.email);
        if (withEmail) await db.update(organizations).set({ emailGeneric: withEmail.email }).where(and(eq(organizations.id, orgId), isNull(organizations.emailGeneric)));
      }
      for (const part of chunk(inserts, 1000)) await db.insert(contacts).values(part);
      stats.contactsCreated += inserts.length;
      if (newOwnerSignals.length) {
        const r = await db.insert(signals).values(newOwnerSignals).onConflictDoNothing().returning({ id: signals.id });
        stats.signalsCreated += r.length;
      }
    }
    const unmatchedContacts = out.contacts.filter((c) => !byFiness.has(c.finess)).length;
    if (unmatchedContacts) out.notes.push(`${unmatchedContacts} titulaire(s) rattaché(s) à un FINESS absent du référentiel (importez FINESS d’abord).`);
  }

  // 2c. Signals — matched ones are created; unmatched ones wait in the identity review queue.
  for (const f of out.signals) {
    const orgId = resolve(f);
    if (orgId) {
      const r = await db
        .insert(signals)
        .values({ organizationId: orgId, signalTypeKey: f.typeKey, occurredAt: new Date(f.occurredAt), source, evidence: f.evidence, confidence: f.confidence ?? 1, dedupKey: f.dedupKey })
        .onConflictDoNothing()
        .returning({ id: signals.id });
      stats.signalsCreated += r.length;
      continue;
    }
    if (f.reviewIfUnmatched === false) continue;
    const [exists] = await db.select({ id: identityMatches.id }).from(identityMatches).where(and(eq(identityMatches.source, source), eq(identityMatches.externalId, f.dedupKey))).limit(1);
    if (exists) continue;
    await db.insert(identityMatches).values({
      source,
      externalId: f.dedupKey,
      externalLabel: f.label || f.email || f.finess || f.siret || 'Inconnu',
      externalData: { email: f.email ?? null, label: f.label ?? null, signal: JSON.stringify({ typeKey: f.typeKey, occurredAt: f.occurredAt, evidence: f.evidence, dedupKey: f.dedupKey, confidence: f.confidence ?? 1 }) },
      candidateOrgId: null,
      method: 'email',
      confidence: 0,
    });
    stats.pendingReview += 1;
  }

  // 3. Links (HubSpot company ↔ organization).
  for (const l of out.links) {
    const id = resolve(l);
    if (!id) continue;
    await db.update(organizations).set({ hubspotCompanyId: l.hubspotCompanyId }).where(and(eq(organizations.id, id), sql`${organizations.hubspotCompanyId} is distinct from ${l.hubspotCompanyId}`));
    byHs.set(l.hubspotCompanyId, id);
    stats.linked += 1;
  }

  // 3b. Reference facts (RPPS counts, company registry): only changed values are written, each with its provenance.
  //     Two derived signals: a new registered manager (only when a previous hash existed) and a revenue up > 10 %.
  if (out.orgFacts?.length) {
    const facts = new Map<string, OrgFact>();
    for (const f of out.orgFacts) {
      const id = resolve(f);
      if (!id) {
        stats.unmatched += 1;
        continue;
      }
      facts.set(id, { ...facts.get(id), ...f });
    }
    const ids = [...facts.keys()];
    const current = new Map<string, { pharmacistCount: number | null; lastRevenue: number | null; revenueYear: number | null; headcountRange: string | null; managersHash: string | null; fiscalYearEnd: string | null }>();
    for (const part of chunk(ids, 2000)) {
      for (const r of await db
        .select({ id: organizations.id, pharmacistCount: organizations.pharmacistCount, lastRevenue: organizations.lastRevenue, revenueYear: organizations.revenueYear, headcountRange: organizations.headcountRange, managersHash: organizations.managersHash, fiscalYearEnd: organizations.fiscalYearEnd })
        .from(organizations)
        .where(inArray(organizations.id, part)))
        current.set(r.id, r);
    }
    const updates: Array<Record<string, unknown> & { id: string }> = [];
    const prov: Array<typeof fieldProvenance.$inferInsert> = [];
    const derived: Array<typeof signals.$inferInsert> = [];
    for (const [id, f] of facts) {
      const c = current.get(id);
      if (!c) continue;
      const u: Record<string, unknown> & { id: string } = { id };
      const set = (field: string, key: keyof typeof c, v: unknown, shown?: string) => {
        if (v === undefined || v === c[key]) return;
        u[key] = v;
        prov.push({ entity: 'organization', entityId: id, field, value: key === 'managersHash' ? null : (shown ?? String(v)), source, fetchedAt: now, confidence: 1 });
      };
      if (f.fiscalYearEnd && /^\d{2}-\d{2}$/.test(f.fiscalYearEnd)) set('fiscal_year_end', 'fiscalYearEnd', f.fiscalYearEnd, f.fiscalYearClosedOn ? `${f.fiscalYearEnd} (exercice clos le ${f.fiscalYearClosedOn})` : undefined);
      set('pharmacist_count', 'pharmacistCount', f.pharmacistCount);
      if (f.lastRevenue !== undefined && f.revenueYear !== undefined && (c.revenueYear === null || f.revenueYear >= c.revenueYear)) {
        if (c.lastRevenue && c.revenueYear !== null && f.revenueYear > c.revenueYear && f.lastRevenue > c.lastRevenue * 1.1) {
          derived.push({ organizationId: id, signalTypeKey: 'revenue_growth', occurredAt: now, source, evidence: { excerpt: `CA ${f.revenueYear} en hausse de ${Math.round((f.lastRevenue / c.lastRevenue - 1) * 100)} % sur ${c.revenueYear} (comptes publiés)` }, dedupKey: `revenue_growth:${id}:${f.revenueYear}` });
        }
        set('last_revenue', 'lastRevenue', f.lastRevenue);
        set('revenue_year', 'revenueYear', f.revenueYear);
      }
      set('headcount_range', 'headcountRange', f.headcountRange);
      if (f.managersHash !== undefined && f.managersHash !== c.managersHash) {
        if (c.managersHash) {
          const at = f.managersChangedAt && !Number.isNaN(Date.parse(f.managersChangedAt)) ? new Date(f.managersChangedAt) : now;
          derived.push({ organizationId: id, signalTypeKey: 'new_manager_registry', occurredAt: at > now ? now : at, source, evidence: { excerpt: 'Changement de dirigeant inscrit au registre des entreprises' }, dedupKey: `new_manager:${id}:${f.managersHash.slice(0, 16)}` });
        }
        set('managers', 'managersHash', f.managersHash);
      }
      if (f.seniorManager) {
        derived.push({ organizationId: id, signalTypeKey: 'senior_manager', occurredAt: now, source, evidence: { excerpt: 'Un gérant inscrit au registre des entreprises a 60 ans ou plus' }, dedupKey: `senior_manager:${id}:${(f.managersHash ?? c.managersHash ?? '').slice(0, 16)}` });
      }
      if (Object.keys(u).length > 1) updates.push(u);
    }
    for (const u of updates) {
      const { id, ...patch } = u;
      await db.update(organizations).set(patch as Partial<typeof organizations.$inferInsert>).where(eq(organizations.id, id));
    }
    for (const part of chunk(prov, 1000)) await db.insert(fieldProvenance).values(part);
    if (derived.length) {
      const ins = await db.insert(signals).values(derived).onConflictDoNothing({ target: signals.dedupKey }).returning({ id: signals.id });
      stats.signalsCreated += ins.length;
    }
    stats.organizationsUpdated += updates.length;
  }

  // 4. Blacklists, re-synchronized per (source, list).
  const listRows = await db.select().from(suppressionLists);
  const listByKey = new Map(listRows.map((l) => [l.key, l]));
  const desired = new Map<string, { orgId: string | null; email: string | null; reason: string; externalRef: string; listKey: string }>();
  const owned = new Set(out.ownedLists);
  const additive: Array<{ orgId: string | null; email: string | null; reason: string; externalRef: string; listKey: string; ttlDays: number | null }> = [];
  for (const f of out.suppressions) {
    if (!listByKey.has(f.listKey)) continue;
    if (!owned.has(f.listKey)) {
      const orgId = resolve(f);
      if (!orgId && !f.email) {
        stats.unmatched += 1;
        continue;
      }
      additive.push({ orgId, email: f.email?.toLowerCase() ?? null, reason: f.reason, externalRef: f.externalRef, listKey: f.listKey, ttlDays: f.ttlDays ?? null });
      continue;
    }
    const orgId = resolve(f);
    const email = f.email ?? null;
    if (!orgId && !email) {
      stats.unmatched += 1;
      if (stats.unmatchedSample.length < 10) stats.unmatchedSample.push(f.finess ?? f.siret ?? f.hubspotCompanyId ?? '?');
      continue;
    }
    desired.set(`${f.listKey}|${orgId ?? email}`, { orgId, email, reason: f.reason, externalRef: f.externalRef, listKey: f.listKey });
  }
  for (const listKey of out.ownedLists) {
    const current = await db
      .select({ id: suppressionEntries.id, orgId: suppressionEntries.organizationId, email: suppressionEntries.email })
      .from(suppressionEntries)
      .where(and(eq(suppressionEntries.source, source), eq(suppressionEntries.listKey, listKey), activeSuppression));
    const currentKeys = new Set<string>();
    const toRemove: string[] = [];
    for (const c of current) {
      const k = `${listKey}|${c.orgId ?? c.email}`;
      if (desired.has(k)) currentKeys.add(k);
      else toRemove.push(c.id);
    }
    for (const part of chunk(toRemove, 1000)) {
      await db.update(suppressionEntries).set({ removedAt: now, removedReason: `Plus présent dans la source (${source})` }).where(inArray(suppressionEntries.id, part));
    }
    stats.removed += toRemove.length;
    const toAdd = [...desired.entries()].filter(([k, v]) => v.listKey === listKey && !currentKeys.has(k)).map(([, v]) => v);
    for (const part of chunk(toAdd, 1000)) {
      await db.insert(suppressionEntries).values(
        part.map((v) => ({
          listKey,
          organizationId: v.orgId,
          email: v.email,
          reason: v.reason,
          source,
          externalRef: v.externalRef,
          // Re-synchronized lists are state-based: no expiry while the source says so.
          expiresAt: null,
        })),
      );
    }
    stats.suppressionsAdded += toAdd.length;
  }

  // 5. Additive facts (opt-outs, inbound leads): added once, never removed by a sync; expiry from ttlDays.
  for (const part of chunk(additive, 500)) {
    const keys = part.map((a) => a.externalRef);
    const already = new Set(
      (
        await db
          .select({ ref: suppressionEntries.externalRef })
          .from(suppressionEntries)
          // A simulator sequence seen by both Webflow and Brevo is one entry (same externalRef), whichever source wrote it.
          .where(and(or(eq(suppressionEntries.source, source), like(suppressionEntries.externalRef, 'simulator-sequence:%')), inArray(suppressionEntries.externalRef, keys), activeSuppression))
      ).map((r) => r.ref),
    );
    const toInsert = part.filter((a) => !already.has(a.externalRef));
    if (toInsert.length) {
      await db.insert(suppressionEntries).values(
        toInsert.map((a) => ({
          listKey: a.listKey,
          organizationId: a.orgId,
          email: a.email,
          reason: a.reason,
          source,
          externalRef: a.externalRef,
          expiresAt: listByKey.get(a.listKey)?.isPermanent || !a.ttlDays ? null : new Date(now.getTime() + a.ttlDays * DAY),
        })),
      );
      stats.suppressionsAdded += toInsert.length;
    }
  }

  // Growth meetings (HubSpot, ADR 0018): authoritative list when present.
  if (out.growthMeetings) {
    const g = await storeGrowthMeetings(db, out.growthMeetings, now);
    out.notes.push(`Résultats growth : ${g.upserted} RDV à jour, ${g.removed} retiré(s).`);
  }

  // 6. « RDV planifié » rebuilt from the meetings table (bookings of this source), then end of simulator sequences.
  if (out.meetingFreezeDays !== undefined) {
    const r = await rebuildMeetingFreeze(db, source, out.meetingFreezeDays, now);
    stats.suppressionsAdded += r.added;
    stats.removed += r.removed;
  }
  const ended = await closeSimulatorSequences(db, now);
  stats.signalsCreated += ended.signals;
  return stats;
}

export async function runConnectorSync(db: Db, key: string, opts: { masterKey: string; trigger: 'schedule' | 'manual'; log?: (m: string) => void }) {
  const [run] = await db.insert(syncRuns).values({ connectorKey: key, job: 'sync', trigger: opts.trigger }).returning();
  try {
    const adapter = adapterFor(key);
    if (!adapter) throw new Error(`Aucun adaptateur pour ${key}`);
    const ctx = await connectorContext(db, key, opts.masterKey);
    const [row] = await db.select({ cursor: connectors.cursor }).from(connectors).where(eq(connectors.key, key));
    const out = await adapter.run({ ...ctx, cursor: (row?.cursor as Record<string, unknown> | null) ?? null, log: opts.log });
    const stats = await applySyncOutput(db, key, out);
    if (out.nextCursor !== undefined) await db.update(connectors).set({ cursor: out.nextCursor }).where(eq(connectors.key, key));
    // Downstream: internal rules, scores, every-run lists. A high-frequency run (Calendly, every 5 min) that changed
    // nothing skips this heavy part: the next regular cycle does it anyway.
    const changed = stats.meetingsUpserted + stats.signalsCreated + stats.suppressionsAdded + stats.removed + stats.organizationsCreated + stats.organizationsUpdated + stats.contactsCreated > 0;
    if (changed || !key.startsWith('calendly')) {
      // Contacts may have changed: free email checks (syntax, mail domain, our bounces), domain verdicts cached 30 days.
      if (['rpps', 'hubspot', 'lemlist'].includes(key)) {
        const ec = await checkContactEmails(db);
        if (ec.invalid) out.notes.push(`Emails : ${ec.invalid} marqué(s) invalide(s) (syntaxe, domaine sans messagerie ou bounce).`);
      }
      const auto = await autoResolvePendingMatches(db);
      if (auto.byEmail + auto.byDomain) out.notes.push(`Revue d’identité : ${auto.byEmail + auto.byDomain} rattachement(s) automatique(s) (${auto.byEmail} par email connu, ${auto.byDomain} par domaine).`);
      await runEnabledRules(db);
      const prox = await refreshPartnerProximity(db);
      if (prox.signalsCreated) out.notes.push(`Partenaires proches : ${prox.signalsCreated} nouveau(x) signal(aux).`);
      if (prox.bulkImport) out.notes.push(`Partenaires proches : ${prox.newPartners} nouveaux clients d'un coup, traités comme un import (aucun signal).`);
      await recomputeScores(db);
      for (const l of await db.select({ id: lists.id }).from(lists).where(and(isNull(lists.deletedAt), eq(lists.refresh, 'every_run')))) await refreshList(db, l.id);
      // Scenarios last (fresh scores and lists). They never push: at most a batch « à valider » (ADR 0009).
      const runs = await runEnabledScenarios(db, { dryRun: process.env.LEMLIST_DRY_RUN !== 'false' });
      const handled = runs.reduce((n, r) => n + (r.summary?.handled ?? 0), 0);
      if (runs.length) out.notes.push(`Scénarios : ${runs.length} exécuté(s), ${handled} officine(s) traitée(s)${runs.some((r) => r.error) ? `, ${runs.filter((r) => r.error).length} en erreur` : ''}.`);
    }
    await db
      .update(syncRuns)
      .set({
        finishedAt: new Date(),
        status: 'success',
        readCount: out.read,
        createdCount: stats.organizationsCreated + stats.suppressionsAdded + stats.contactsCreated + stats.signalsCreated,
        updatedCount: stats.organizationsUpdated + stats.linked + stats.contactsUpdated,
        errorCount: stats.unmatched,
        details: {
          notes: out.notes,
          removed: stats.removed,
          unmatched: stats.unmatched,
          unmatchedSample: stats.unmatchedSample,
          organizationsCreated: stats.organizationsCreated,
          organizationsUpdated: stats.organizationsUpdated,
          closed: stats.closed,
          contactsCreated: stats.contactsCreated,
          signalsCreated: stats.signalsCreated,
          pendingReview: stats.pendingReview,
          meetings: stats.meetingsUpserted,
        },
      })
      .where(eq(syncRuns.id, run!.id));
    await db.update(connectors).set({ lastSuccessAt: new Date(), lastError: null }).where(eq(connectors.key, key));
    return { runId: run!.id, ok: true as const, stats, read: out.read };
  } catch (e) {
    const message = (e as Error).message.slice(0, 1000);
    await db.update(syncRuns).set({ finishedAt: new Date(), status: 'failed', error: message }).where(eq(syncRuns.id, run!.id));
    await db.update(connectors).set({ lastError: message }).where(eq(connectors.key, key));
    return { runId: run!.id, ok: false as const, error: message };
  }
}
