import { and, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from './index.js';
import { activeSuppression } from './dsl-compiler.js';
import { meetings, signals, suppressionEntries } from './schema.js';

/**
 * Inbound follow-up (ADR 0008).
 * - The Brevo simulator sequence is a HARD block (`sequence_simulateur`) while it runs.
 * - When it ends without a meeting, a « Relance simulateur terminée sans RDV » signal tells sales to call.
 * - « RDV planifié » mirrors the meetings table: active booking → frozen until start + N days; canceled → released.
 */

const DAY = 86_400_000;
const fmtDay = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeZone: 'Europe/Paris' }).format(d);

export async function closeSimulatorSequences(db: Db, now = new Date()): Promise<{ signals: number; withMeeting: number }> {
  const ended = await db
    .select()
    .from(suppressionEntries)
    .where(
      and(
        eq(suppressionEntries.listKey, 'sequence_simulateur'),
        isNull(suppressionEntries.removedAt),
        lte(suppressionEntries.expiresAt, now),
        gte(suppressionEntries.expiresAt, new Date(now.getTime() - 30 * DAY)),
      ),
    );
  let created = 0;
  let withMeeting = 0;
  for (const e of ended) {
    if (!e.organizationId || !e.expiresAt) continue; // unmatched email: waits for the identity review (30 days)
    const dedupKey = `sequence-end:${e.externalRef ?? e.id}`;
    const [already] = await db.select({ id: signals.id }).from(signals).where(eq(signals.dedupKey, dedupKey)).limit(1);
    if (already) continue;
    const [meeting] = await db
      .select({ id: meetings.id })
      .from(meetings)
      .where(
        and(
          or(eq(meetings.organizationId, e.organizationId), e.email ? sql`lower(${meetings.inviteeEmail}) = ${e.email.toLowerCase()}` : sql`false`),
          // Booked during the sequence, or since it ended (the check runs every few minutes): no call-back needed.
          gte(meetings.bookedAt, new Date(e.expiresAt.getTime() - 30 * DAY)),
        ),
      )
      .limit(1);
    if (meeting) {
      withMeeting += 1;
      continue; // the meeting is the answer: nothing to call back
    }
    const r = await db
      .insert(signals)
      .values({
        organizationId: e.organizationId,
        signalTypeKey: 'simulator_sequence_ended',
        occurredAt: e.expiresAt,
        source: 'internal',
        evidence: { excerpt: `Séquence de relance simulateur (3 emails Brevo) terminée le ${fmtDay(e.expiresAt)}, aucun RDV Calendly : à rappeler` },
        dedupKey,
      })
      .onConflictDoNothing()
      .returning({ id: signals.id });
    created += r.length;
  }
  return { signals: created, withMeeting };
}

export async function rebuildMeetingFreeze(db: Db, source: string, freezeDays: number, now = new Date()): Promise<{ added: number; removed: number }> {
  const rows = await db
    .select()
    .from(meetings)
    .where(and(eq(meetings.source, source), eq(meetings.status, 'active'), sql`${meetings.startTime} + (${freezeDays} * interval '1 day') > ${now}`));
  const desired = new Map(
    rows
      .filter((m) => m.organizationId || m.inviteeEmail)
      .map((m) => [
        `calendly:${m.externalId}`,
        {
          orgId: m.organizationId,
          email: m.inviteeEmail?.toLowerCase() ?? null,
          expiresAt: new Date(m.startTime.getTime() + freezeDays * DAY),
          reason: `RDV « ${m.eventName} » le ${fmtDay(m.startTime)}${m.pharmacyName || m.inviteeName ? ` (${m.pharmacyName ?? m.inviteeName})` : ''}`,
        },
      ]),
  );
  const current = await db
    .select({ id: suppressionEntries.id, ref: suppressionEntries.externalRef, orgId: suppressionEntries.organizationId })
    .from(suppressionEntries)
    .where(and(eq(suppressionEntries.source, source), eq(suppressionEntries.listKey, 'rdv_planifie'), activeSuppression));
  const toRemove = current.filter((c) => !c.ref || !desired.has(c.ref)).map((c) => c.id);
  if (toRemove.length) await db.update(suppressionEntries).set({ removedAt: now, removedReason: 'RDV annulé (ou passé depuis plus de la durée de gel)' }).where(inArray(suppressionEntries.id, toRemove));
  const have = new Set(current.map((c) => c.ref));
  // A booking attached to a pharmacy after the identity review: carry the organization over.
  for (const c of current) {
    const d = c.ref ? desired.get(c.ref) : undefined;
    if (d?.orgId && !c.orgId) await db.update(suppressionEntries).set({ organizationId: d.orgId }).where(eq(suppressionEntries.id, c.id));
  }
  const toAdd = [...desired.entries()].filter(([ref]) => !have.has(ref));
  if (toAdd.length) {
    await db.insert(suppressionEntries).values(
      toAdd.map(([ref, d]) => ({ listKey: 'rdv_planifie', organizationId: d.orgId, email: d.email, reason: d.reason, source, externalRef: ref, expiresAt: d.expiresAt })),
    );
  }
  return { added: toAdd.length, removed: toRemove.length };
}
