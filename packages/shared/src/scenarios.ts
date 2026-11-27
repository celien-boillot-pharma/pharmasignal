import { z } from 'zod';
import { rootConditionSchema, type ConditionNode } from './dsl.js';

/**
 * Scenarios (ADR 0009): « Quand… et si… alors… » automations built by growth users in the UI.
 * condition (same DSL as lists) → list → [enrichment, phase 2] → personalization → push batch.
 * Modes (chosen per scenario):
 * - shadow    : records what it WOULD do; changes nothing.
 * - manual    : feeds the scenario's list; a human enriches and prepares the batch.
 * - semi_auto : also prepares a batch « à valider » (pending_review); a human approves it.
 * - auto      : also approves and pushes the batch itself, ONLY under a triple lock (ADR 0011): server variable
 *               AUTO_PUSH_ENABLED=true, global switch on (Administration), scenario set to Auto by an Admin.
 *               Rows that fail a check (validation error, missing enrichment) go to a batch « à valider » instead.
 */

export const SCENARIO_MODES = ['shadow', 'manual', 'semi_auto', 'auto'] as const;
export type ScenarioMode = (typeof SCENARIO_MODES)[number];
export const SCENARIO_MODE_LABELS: Record<ScenarioMode, string> = {
  shadow: 'Fantôme',
  manual: 'Manuel',
  semi_auto: 'Semi-auto',
  auto: 'Auto',
};
export const SCENARIO_MODE_HELP: Record<ScenarioMode, string> = {
  shadow: 'Montre ce que le scénario aurait fait, sans rien changer. Idéal pour régler les conditions.',
  manual: 'Remplit la liste du scénario ; vous enrichissez et préparez l’envoi vous-même.',
  semi_auto: 'Prépare aussi le lot d’envoi « à valider » : vous n’avez plus qu’à relire et valider.',
  auto: 'Envoie seul dans la campagne, sous triple verrou (serveur, interrupteur général, Admin). Ce qui ne passe pas les contrôles part en revue humaine.',
};
/** Max accounts per day for an « Auto » scenario (deliverability, blast radius). */
export const AUTO_DAILY_CAP_MAX = 50;

export const scenarioInputSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().max(500).default(''),
    condition: rootConditionSchema,
    mode: z.enum(SCENARIO_MODES).default('shadow'),
    lemlistCampaignId: z.string().max(100).nullable().default(null),
    /** Max new accounts handled per day (deliverability, budget). */
    dailyCap: z.number().int().min(1).max(200).default(20),
    /** An account handled by this scenario is not handled again before N days. */
    cooldownDays: z.number().int().min(1).max(365).default(90),
    enabled: z.boolean().default(false),
    /** Enrich each handled pharmacy with Claude (sourced facts + accroche), within the monthly budget. */
    enrich: z.boolean().default(false),
  })
  .refine((s) => !['semi_auto', 'auto'].includes(s.mode) || !!s.lemlistCampaignId, { message: 'Choisissez la campagne lemlist pour ce mode.', path: ['lemlistCampaignId'] })
  .refine((s) => s.mode !== 'auto' || s.dailyCap <= AUTO_DAILY_CAP_MAX, { message: `En mode Auto, ${AUTO_DAILY_CAP_MAX} officines par jour au maximum.`, path: ['dailyCap'] });
export type ScenarioInput = z.infer<typeof scenarioInputSchema>;

export type ScenarioEventAction = 'would_handle' | 'added' | 'batch_prepared' | 'skipped_cap' | 'auto_pushed' | 'sent_to_review';

let i = 0;
const id = (): string => `sc${i++}`;
const sig = (type: string, days: number): ConditionNode => ({ kind: 'rule', id: id(), field: 'signal', operator: 'within_days', value: { type, days } });
const num = (field: string, operator: 'gte', value: number): ConditionNode => ({ kind: 'rule', id: id(), field, operator, value });

export interface ScenarioTemplate {
  key: string;
  name: string;
  description: string;
  condition: ConditionNode;
}

/** Ready-to-use templates (editable). All start in « Fantôme ». */
export const SCENARIO_TEMPLATES: readonly ScenarioTemplate[] = [
  {
    key: 'new_owner_hot',
    name: 'Nouveau titulaire très chaud',
    description: 'Changement de titulaire (RPPS, BODACC ou LinkedIn) depuis moins de 30 jours, score global ≥ 70.',
    condition: { kind: 'group', id: id(), op: 'and', children: [{ kind: 'group', id: id(), op: 'or', children: [sig('ownership_change_rpps', 30), sig('ownership_change_bodacc', 30), sig('linkedin_new_owner', 30)] }, num('total', 'gte', 70)] },
  },
  {
    key: 'opening',
    name: 'Nouvelle officine',
    description: 'Ouverture ou création d’officine depuis moins de 60 jours.',
    condition: { kind: 'group', id: id(), op: 'and', children: [sig('pharmacy_opening', 60)] },
  },
  {
    key: 'fiscal_hot',
    name: 'Clôture d’exercice + intention forte',
    description: 'Dans la fenêtre J-90 → J-15 avant la clôture, avec un Intent ≥ 50.',
    condition: { kind: 'group', id: id(), op: 'and', children: [{ kind: 'rule', id: id(), field: 'fiscal_days', operator: 'between', value: [15, 90] }, num('intent', 'gte', 50)] },
  },
  {
    key: 'linkedin_engaged_hot',
    name: 'Engagé LinkedIn et chaud',
    description: 'Post pertinent ou engagement sur nos posts (14 j), score global ≥ 60.',
    condition: { kind: 'group', id: id(), op: 'and', children: [{ kind: 'group', id: id(), op: 'or', children: [sig('linkedin_relevant_post', 14), sig('linkedin_engagement', 14)] }, num('total', 'gte', 60)] },
  },
];
