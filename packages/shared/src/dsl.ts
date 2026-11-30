import { z } from 'zod';

/**
 * Condition DSL shared by dynamic lists (§9) and suppression rules (§8).
 * One AST, one validator, one SQL compiler (packages/db) — never string interpolation.
 */

export type FieldType = 'number' | 'enum' | 'text' | 'boolean' | 'signal';

export const OPERATORS = {
  eq: 'est',
  neq: 'n’est pas',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  between: 'entre',
  in: 'parmi',
  not_in: 'hors de',
  contains: 'contient',
  is_true: 'oui',
  is_false: 'non',
  exists: 'renseigné',
  not_exists: 'non renseigné',
  within_days: 'reçu depuis moins de',
  not_within_days: 'aucun depuis',
} as const;
export type Operator = keyof typeof OPERATORS;

export interface FieldDef {
  key: string;
  label: string;
  group: 'Score' | 'Signaux' | 'Officine' | 'Réseau' | 'Contact' | 'Blacklists';
  type: FieldType;
  operators: readonly Operator[];
  /** Static options for enum fields (dynamic ones are provided by the API). */
  options?: ReadonlyArray<{ value: string; label: string }>;
  unit?: string;
  description?: string;
}

const NUM: readonly Operator[] = ['gte', 'lte', 'gt', 'lt', 'eq', 'between'];
const ENUM: readonly Operator[] = ['in', 'not_in'];
const BOOL: readonly Operator[] = ['is_true', 'is_false'];

export const FIELD_DEFS: readonly FieldDef[] = [
  { key: 'temperature', label: 'Température', group: 'Score', type: 'enum', operators: ENUM, options: [{ value: 'hot', label: 'Chaud' }, { value: 'warm', label: 'Tiède' }, { value: 'cold', label: 'Froid' }] },
  { key: 'total', label: 'Score global', group: 'Score', type: 'number', operators: NUM },
  { key: 'fit', label: 'Fit', group: 'Score', type: 'number', operators: NUM },
  { key: 'intent', label: 'Intent', group: 'Score', type: 'number', operators: NUM },
  { key: 'hard_trigger', label: 'Déclencheur prioritaire actif', group: 'Score', type: 'boolean', operators: BOOL },
  { key: 'signal', label: 'Signal', group: 'Signaux', type: 'signal', operators: ['within_days', 'not_within_days'], description: 'Un signal de ce type reçu dans les N derniers jours.' },
  { key: 'top_signal', label: 'Signal principal', group: 'Signaux', type: 'enum', operators: ENUM },
  { key: 'fiscal_days', label: 'Jours avant la clôture d’exercice', group: 'Signaux', type: 'number', operators: NUM, unit: 'j' },
  { key: 'department', label: 'Département', group: 'Officine', type: 'enum', operators: ENUM },
  { key: 'region', label: 'Région', group: 'Officine', type: 'enum', operators: ENUM },
  { key: 'city', label: 'Ville', group: 'Officine', type: 'text', operators: ['contains', 'eq'] },
  { key: 'groupement', label: 'Groupement', group: 'Officine', type: 'enum', operators: [...ENUM, 'exists', 'not_exists'] },
  { key: 'customer_status', label: 'Statut client', group: 'Officine', type: 'enum', operators: ENUM, options: [{ value: 'prospect', label: 'Prospect' }, { value: 'client', label: 'Client' }, { value: 'ex_client', label: 'Ex-client' }] },
  { key: 'revenue', label: 'CA connu', group: 'Officine', type: 'number', operators: [...NUM, 'exists', 'not_exists'], unit: '€' },
  { key: 'pharmacist_count', label: 'Nombre de pharmaciens', group: 'Officine', type: 'number', operators: NUM },
  { key: 'data_quality', label: 'Qualité des données', group: 'Officine', type: 'number', operators: NUM, unit: '%' },
  { key: 'is_demo', label: 'Officine de démo (fictive)', group: 'Officine', type: 'boolean', operators: BOOL, description: 'Pour exclure les 600 officines fictives d’une liste réelle.' },
  { key: 'nearby_partners', label: 'Partenaires Pharmagreen à proximité', group: 'Réseau', type: 'number', operators: NUM, description: 'Clients Pharmagreen dans le rayon réglé dans Scoring (5 km par défaut).' },
  { key: 'nearest_partner_km', label: 'Distance du partenaire le plus proche', group: 'Réseau', type: 'number', operators: [...NUM, 'exists', 'not_exists'], unit: 'km' },
  { key: 'department_partners', label: 'Partenaires dans le département', group: 'Réseau', type: 'number', operators: NUM },
  { key: 'has_valid_email', label: 'Titulaire avec email valide', group: 'Contact', type: 'boolean', operators: BOOL },
  { key: 'has_linkedin', label: 'Titulaire avec LinkedIn', group: 'Contact', type: 'boolean', operators: BOOL },
  { key: 'has_phone', label: 'Titulaire avec téléphone direct', group: 'Contact', type: 'boolean', operators: BOOL },
  { key: 'suppressed', label: 'Dans une blacklist active', group: 'Blacklists', type: 'boolean', operators: BOOL },
  { key: 'suppression_list', label: 'Blacklist', group: 'Blacklists', type: 'enum', operators: ENUM },
];
export const FIELD_BY_KEY = new Map(FIELD_DEFS.map((f) => [f.key, f]));

const ruleSchema = z
  .object({
    kind: z.literal('rule'),
    id: z.string().max(40),
    field: z.string().refine((k) => FIELD_BY_KEY.has(k), 'Champ inconnu'),
    operator: z.enum(Object.keys(OPERATORS) as [Operator, ...Operator[]]),
    value: z
      .union([
        z.number(),
        z.string().max(200),
        z.array(z.string().max(100)).max(200),
        z.tuple([z.number(), z.number()]),
        z.object({ type: z.string().regex(/^[a-z0-9_]+$/), days: z.number().int().min(1).max(3650) }),
        z.null(),
      ])
      .optional(),
  })
  .superRefine((r, ctx) => {
    const def = FIELD_BY_KEY.get(r.field);
    if (!def) return;
    if (!def.operators.includes(r.operator)) {
      ctx.addIssue({ code: 'custom', message: `Opérateur « ${OPERATORS[r.operator]} » non autorisé pour ${def.label}` });
      return;
    }
    const v = r.value;
    const bad = (m: string) => ctx.addIssue({ code: 'custom', message: `${def.label} : ${m}` });
    switch (r.operator) {
      case 'gt': case 'gte': case 'lt': case 'lte':
        if (typeof v !== 'number') bad('un nombre est attendu');
        break;
      case 'eq': case 'neq':
        if (typeof v !== 'number' && typeof v !== 'string') bad('une valeur est attendue');
        break;
      case 'between':
        if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'number') bad('deux bornes sont attendues');
        break;
      case 'in': case 'not_in':
        if (!Array.isArray(v) || v.length === 0 || typeof v[0] !== 'string') bad('choisissez au moins une valeur');
        break;
      case 'contains':
        if (typeof v !== 'string' || v.trim().length === 0) bad('un texte est attendu');
        break;
      case 'within_days': case 'not_within_days':
        if (!v || typeof v !== 'object' || Array.isArray(v)) bad('type de signal et nombre de jours attendus');
        break;
    }
  });

export type RuleNode = z.infer<typeof ruleSchema>;
export interface GroupNode {
  kind: 'group';
  id: string;
  op: 'and' | 'or';
  children: ConditionNode[];
}
export type ConditionNode = RuleNode | GroupNode;

const MAX_DEPTH = 4;
const MAX_RULES = 40;

export const conditionSchema: z.ZodType<ConditionNode> = z.lazy(() =>
  z.union([
    ruleSchema,
    z.object({ kind: z.literal('group'), id: z.string().max(40), op: z.enum(['and', 'or']), children: z.array(conditionSchema).max(MAX_RULES) }),
  ]),
) as z.ZodType<ConditionNode>;

/** Root condition: also enforces depth and rule count limits (DoS protection). */
export const rootConditionSchema = conditionSchema.superRefine((node, ctx) => {
  let rules = 0;
  const walk = (n: ConditionNode, depth: number): void => {
    if (depth > MAX_DEPTH) ctx.addIssue({ code: 'custom', message: `Profondeur maximale : ${MAX_DEPTH}` });
    if (n.kind === 'rule') rules += 1;
    else n.children.forEach((c) => walk(c, depth + 1));
  };
  walk(node, 1);
  if (rules > MAX_RULES) ctx.addIssue({ code: 'custom', message: `Maximum ${MAX_RULES} conditions` });
});

export const listDefinitionSchema = z.object({
  condition: rootConditionSchema,
  /** Exclude accounts in any active blacklist (default true — §2.5). */
  excludeSuppressed: z.boolean().default(true),
  /** Only accounts with a reachable decision maker (valid or risky email). */
  requireContact: z.boolean().default(false),
  sort: z.enum(['total', 'intent', 'fit', 'signal_at']).default('total'),
  limit: z.number().int().min(1).max(20_000).nullable().default(null),
});
export type ListDefinition = z.infer<typeof listDefinitionSchema>;

let idSeq = 0;
export const newId = (): string => `n${Date.now().toString(36)}${(idSeq++).toString(36)}`;
export const emptyGroup = (op: 'and' | 'or' = 'and'): GroupNode => ({ kind: 'group', id: newId(), op, children: [] });

/** Human-readable summary, e.g. « Température parmi Chaud ET Signal Nouveau titulaire < 60 j ». */
export function describeCondition(node: ConditionNode, labels: (field: string, value: string) => string = (_f, v) => v): string {
  if (node.kind === 'group') {
    const parts = node.children.map((c) => (c.kind === 'group' ? `(${describeCondition(c, labels)})` : describeCondition(c, labels)));
    return parts.join(node.op === 'and' ? ' ET ' : ' OU ') || 'toutes les officines';
  }
  const def = FIELD_BY_KEY.get(node.field);
  const name = def?.label ?? node.field;
  const v = node.value;
  switch (node.operator) {
    case 'is_true': return name;
    case 'is_false': return `pas ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
    case 'exists': return `${name} renseigné`;
    case 'not_exists': return `${name} non renseigné`;
    case 'within_days': return v && typeof v === 'object' && !Array.isArray(v) ? `${labels('signal', v.type)} depuis < ${v.days} j` : name;
    case 'not_within_days': return v && typeof v === 'object' && !Array.isArray(v) ? `aucun « ${labels('signal', v.type)} » depuis ${v.days} j` : name;
    case 'between': return Array.isArray(v) ? `${name} entre ${v[0]} et ${v[1]}` : name;
    case 'in': case 'not_in':
      return `${name} ${OPERATORS[node.operator]} ${Array.isArray(v) ? v.map((x) => labels(node.field, String(x))).join(', ') : ''}`;
    default: return `${name} ${OPERATORS[node.operator]} ${v ?? ''}`;
  }
}
