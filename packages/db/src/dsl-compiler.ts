import { and, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, not, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { FIELD_BY_KEY, type ConditionNode, type ListDefinition, type RuleNode } from '@pg/shared';
import { contacts, organizations, scores, signals, suppressionEntries } from './schema.js';

/**
 * Compiles the condition DSL to a parameterized SQL predicate over `organizations` LEFT JOIN `scores`.
 * Only whitelisted fields (FIELD_DEFS) can be referenced; every user value is a bound parameter.
 */

export const activeSuppression = sql`(${suppressionEntries.removedAt} is null and (${suppressionEntries.expiresAt} is null or ${suppressionEntries.expiresAt} > now()))`;

const suppressedExists = (listKeys?: string[]): SQL =>
  sql`exists (select 1 from ${suppressionEntries} where ${suppressionEntries.organizationId} = ${organizations.id} and ${activeSuppression}${
    listKeys ? sql` and ${inArray(suppressionEntries.listKey, listKeys)}` : sql``
  })`;

const decisionMakerExists = (extra: SQL): SQL =>
  sql`exists (select 1 from ${contacts} where ${contacts.organizationId} = ${organizations.id} and ${contacts.isDecisionMaker}
    and ${contacts.deletedAt} is null and not ${contacts.optOut} and ${extra})`;

const signalExists = (type: string, days: number): SQL =>
  sql`exists (select 1 from ${signals} where ${signals.organizationId} = ${organizations.id} and ${signals.signalTypeKey} = ${type}
    and ${signals.reviewStatus} in ('auto', 'accepted') and ${signals.occurredAt} >= now() - (${days} * interval '1 day'))`;

const hardTriggerActive = sql`exists (select 1 from jsonb_array_elements(coalesce(${scores.hardTriggers}, '[]'::jsonb)) e
  where (e->>'applied')::boolean and (e->>'expiresAt')::timestamptz > now())`;

const COLUMNS: Record<string, AnyPgColumn | SQL> = {
  total: scores.total,
  fit: scores.fit,
  intent: scores.intent,
  temperature: scores.temperature,
  top_signal: scores.topSignalKey,
  department: organizations.department,
  region: organizations.region,
  city: organizations.city,
  groupement: organizations.groupement,
  customer_status: organizations.customerStatus,
  revenue: organizations.lastRevenue,
  pharmacist_count: organizations.pharmacistCount,
  data_quality: organizations.dataQualityScore,
  nearby_partners: sql`coalesce(${organizations.nearbyPartnersCount}, 0)`,
  nearest_partner_km: organizations.nearestPartnerKm,
  department_partners: sql`coalesce(${organizations.departmentPartnersCount}, 0)`,
  fiscal_days: sql`days_until_mmdd(${organizations.fiscalYearEnd})`,
};

function numeric(col: AnyPgColumn | SQL, op: string, v: unknown): SQL {
  const c = col as AnyPgColumn;
  switch (op) {
    case 'gt': return gt(c, v as number);
    case 'gte': return gte(c, v as number);
    case 'lt': return lt(c, v as number);
    case 'lte': return lte(c, v as number);
    case 'eq': return eq(c, v as number);
    case 'neq': return ne(c, v as number);
    case 'between': {
      const [a, b] = v as [number, number];
      return and(gte(c, Math.min(a, b)), lte(c, Math.max(a, b))) as SQL;
    }
    case 'exists': return isNotNull(c);
    case 'not_exists': return isNull(c);
    default: throw new Error(`Unsupported numeric operator ${op}`);
  }
}

function compileRule(r: RuleNode): SQL {
  const def = FIELD_BY_KEY.get(r.field);
  if (!def || !def.operators.includes(r.operator)) throw new Error(`Invalid rule ${r.field}/${r.operator}`);
  const v = r.value;

  switch (r.field) {
    case 'signal': {
      const { type, days } = v as { type: string; days: number };
      const e = signalExists(type, days);
      return r.operator === 'within_days' ? e : not(e);
    }
    case 'hard_trigger':
      return r.operator === 'is_true' ? hardTriggerActive : not(hardTriggerActive);
    case 'has_valid_email':
    case 'has_linkedin':
    case 'has_phone': {
      const extra =
        r.field === 'has_valid_email' ? sql`${contacts.emailStatus} = 'valid'` : r.field === 'has_linkedin' ? sql`${contacts.linkedinUrl} is not null` : sql`${contacts.phone} is not null`;
      const e = decisionMakerExists(extra);
      return r.operator === 'is_true' ? e : not(e);
    }
    case 'suppressed':
      return r.operator === 'is_true' ? suppressedExists() : not(suppressedExists());
    case 'is_demo':
      return r.operator === 'is_true' ? sql`${organizations.isDemo} = true` : sql`${organizations.isDemo} = false`;
    case 'suppression_list': {
      const e = suppressedExists(v as string[]);
      return r.operator === 'in' ? e : not(e);
    }
  }

  const col = COLUMNS[r.field];
  if (!col) throw new Error(`No column for ${r.field}`);
  if (def.type === 'number') return numeric(col, r.operator, v);
  const c = col as AnyPgColumn;
  switch (r.operator) {
    case 'in': return inArray(c, v as string[]);
    case 'not_in': return or(notInArray(c, v as string[]), isNull(c)) as SQL;
    case 'eq': return sql`lower(${c}) = lower(${String(v)})`;
    case 'neq': return ne(c, String(v));
    case 'contains': return ilike(c, `%${String(v).replace(/[%_\\]/g, '\\$&')}%`);
    case 'exists': return isNotNull(c);
    case 'not_exists': return isNull(c);
    default: throw new Error(`Unsupported operator ${r.operator} for ${r.field}`);
  }
}

export function compileCondition(node: ConditionNode): SQL {
  if (node.kind === 'rule') return compileRule(node);
  const parts = node.children.map(compileCondition);
  if (parts.length === 0) return sql`true`;
  return (node.op === 'and' ? and(...parts) : or(...parts)) as SQL;
}

/** Full WHERE for a list definition (soft-delete, closed pharmacies, blacklists, reachable contact). */
export function compileListWhere(def: ListDefinition): SQL {
  const parts: SQL[] = [isNull(organizations.deletedAt), ne(organizations.status, 'closed'), compileCondition(def.condition)];
  if (def.excludeSuppressed) parts.push(not(suppressedExists()));
  // Reachable = a decision maker with an email that is not known to be invalid. Dead domains and bounces are marked
  // invalid by the free checks (email-check-service); unverified emails pass and are flagged at review.
  if (def.requireContact) parts.push(decisionMakerExists(sql`${contacts.email} is not null and ${contacts.emailStatus} <> 'invalid'`));
  return and(...parts) as SQL;
}

export const LIST_SORTS = {
  total: desc(scores.total),
  intent: desc(scores.intent),
  fit: desc(scores.fit),
  signal_at: sql`${scores.topSignalAt} desc nulls last`,
} as const;
