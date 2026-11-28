import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  computeScore,
  scoringConfigSchema,
  type OrganizationInput,
  type ScoreResult,
  type ScoringConfig,
  type SignalInput,
} from '@pg/shared';
import type { Db } from './index.js';
import { contacts, organizations, scoringConfigs, scores, signals } from './schema.js';

export async function getActiveConfig(db: Db): Promise<ScoringConfig> {
  const [row] = await db.select().from(scoringConfigs).where(eq(scoringConfigs.active, true)).limit(1);
  if (!row) throw new Error('No active scoring configuration');
  return scoringConfigSchema.parse(row.config);
}

export interface ScoringInputs {
  org: OrganizationInput;
  signals: Array<SignalInput & { occurredAt: Date }>;
}

/** Loads everything the pure engine needs, for all (or some) organizations. */
export async function loadScoringInputs(db: Db, orgIds?: string[]): Promise<ScoringInputs[]> {
  const orgFilter = and(isNull(organizations.deletedAt), orgIds ? inArray(organizations.id, orgIds) : undefined);
  const orgRows = await db.select().from(organizations).where(orgFilter);
  const ids = orgRows.map((o) => o.id);
  if (ids.length === 0) return [];
  const contactRows = await db
    .select()
    .from(contacts)
    .where(and(isNull(contacts.deletedAt), inArray(contacts.organizationId, ids)));
  const signalRows = await db
    .select({ id: signals.id, organizationId: signals.organizationId, typeKey: signals.signalTypeKey, occurredAt: signals.occurredAt })
    .from(signals)
    .where(and(inArray(signals.organizationId, ids), inArray(signals.reviewStatus, ['auto', 'accepted'])))
    .orderBy(desc(signals.occurredAt));

  const contactsByOrg = Map.groupBy(contactRows, (c) => c.organizationId);
  const signalsByOrg = Map.groupBy(signalRows, (s) => s.organizationId);

  return orgRows.map((o) => {
    const orgContacts = contactsByOrg.get(o.id) ?? [];
    // Target contact = reachable decision maker (valid email first).
    const target =
      orgContacts
        .filter((c) => c.isDecisionMaker && !c.optOut)
        .sort((a, b) => Number(b.emailStatus === 'valid') - Number(a.emailStatus === 'valid'))[0] ?? null;
    return {
      org: {
        id: o.id,
        status: o.status,
        lastRevenue: o.lastRevenue,
        pharmacistCount: o.pharmacistCount,
        groupement: o.groupement,
        department: o.department,
        fiscalYearEnd: o.fiscalYearEnd,
        dataQualityScore: o.dataQualityScore,
        nearbyPartners: o.nearbyPartnersCount,
        targetContact: target
          ? { emailStatus: target.emailStatus, hasLinkedin: !!target.linkedinUrl, hasDirectPhone: !!target.phone }
          : null,
      },
      signals: (signalsByOrg.get(o.id) ?? []).map((s) => ({ id: s.id, typeKey: s.typeKey, occurredAt: s.occurredAt })),
    };
  });
}

export function scoreAll(inputs: ScoringInputs[], config: ScoringConfig, now: Date): ScoreResult[] {
  return inputs.map((i) => computeScore(i.org, i.signals, config, now));
}

function topSignal(r: ScoreResult, inputs: ScoringInputs): { key: string | null; at: Date | null } {
  const top = r.explanation
    .filter((c) => c.axis === 'intent' && c.counted && c.value > 0)
    .sort((a, b) => b.value - a.value)[0];
  if (!top) return { key: null, at: null };
  const sig = top.signalId ? inputs.signals.find((s) => s.id === top.signalId) : undefined;
  return { key: top.key, at: sig?.occurredAt ?? r.computedAt };
}

/** Recomputes and upserts scores. Returns the number of organizations scored. */
export async function recomputeScores(db: Db, now = new Date(), orgIds?: string[]): Promise<number> {
  const config = await getActiveConfig(db);
  const inputs = await loadScoringInputs(db, orgIds);
  const results = scoreAll(inputs, config, now);
  const rows = results.map((r, i) => {
    const t = topSignal(r, inputs[i] as ScoringInputs);
    return {
      organizationId: r.organizationId,
      fit: r.fit,
      intent: r.intent,
      intentRaw: r.intentRaw,
      total: r.total,
      temperature: r.temperature,
      excluded: r.excluded,
      hardTriggers: r.hardTriggers,
      explanation: r.explanation,
      topSignalKey: t.key,
      topSignalAt: t.at,
      configVersion: r.configVersion,
      computedAt: r.computedAt,
    };
  });
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await db
      .insert(scores)
      .values(chunk)
      .onConflictDoUpdate({
        target: scores.organizationId,
        set: {
          fit: sqlExcluded('fit'),
          intent: sqlExcluded('intent'),
          intentRaw: sqlExcluded('intent_raw'),
          total: sqlExcluded('total'),
          temperature: sqlExcluded('temperature'),
          excluded: sqlExcluded('excluded'),
          hardTriggers: sqlExcluded('hard_triggers'),
          explanation: sqlExcluded('explanation'),
          topSignalKey: sqlExcluded('top_signal_key'),
          topSignalAt: sqlExcluded('top_signal_at'),
          configVersion: sqlExcluded('config_version'),
          computedAt: sqlExcluded('computed_at'),
        },
      });
  }
  return rows.length;
}

const sqlExcluded = (col: string) => sql.raw(`excluded.${col}`);
