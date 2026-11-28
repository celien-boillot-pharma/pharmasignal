import { z } from 'zod';

/** Window relative to the organization's fiscal year end (e.g. J-90 → J-15). */
export const fiscalWindowSchema = z.object({
  kind: z.literal('before_fiscal_year_end'),
  startDaysBefore: z.number().int().positive(),
  endDaysBefore: z.number().int().nonnegative(),
});

export const signalTypeConfigSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9_]+$/),
    label: z.string().min(1),
    category: z.enum(['intent', 'negative']),
    points: z.number(),
    /** null = no decay (full points for as long as the signal exists). */
    halfLifeDays: z.number().positive().nullable(),
    window: fiscalWindowSchema.nullable().default(null),
    /** Max number of occurrences counted for this type (most impactful first). */
    maxOccurrences: z.number().int().positive().nullable().default(null),
    /** Signals of the same family describe one real-world event: only the strongest counts. */
    family: z.string().nullable().default(null),
    /** Bucket used for category caps (e.g. web/email behaviour). */
    bucket: z.string().nullable().default(null),
    isHardTrigger: z.boolean().default(false),
    hardTriggerTtlDays: z.number().int().positive().nullable().default(null),
    enabled: z.boolean().default(true),
    description: z.string().default(''),
  })
  .refine((s) => !s.isHardTrigger || s.hardTriggerTtlDays !== null, {
    message: 'hardTriggerTtlDays is required when isHardTrigger is true',
  });

export const fitConfigSchema = z.object({
  revenue: z.object({
    above2M: z.number(),
    between1And2M: z.number(),
    below1M: z.number(),
    unknown: z.number(),
  }),
  pharmacists: z.object({ threeOrMore: z.number(), two: z.number(), one: z.number() }),
  partnerGroupement: z.number(),
  coveredDepartment: z.number(),
  validEmail: z.number(),
  linkedin: z.number(),
  directPhone: z.number(),
  dataQuality: z.object({ threshold: z.number().min(0).max(100), points: z.number() }),
  partnerGroupements: z.array(z.string()),
  coveredDepartments: z.array(z.string()),
  /** Bonus for Pharmagreen clients nearby (ADR 0012). Outside the normalization: it can only add a few points. */
  nearbyPartners: z
    .object({ radiusKm: z.number().min(1).max(200), one: z.number(), three: z.number() })
    .default({ radiusKm: 30, one: 4, three: 6 }),
});

export const temperatureConfigSchema = z.object({
  hotIntentMin: z.number(),
  hotFitMin: z.number(),
  warmIntentMin: z.number(),
  warmFitMin: z.number(),
});

export const scoringConfigSchema = z.object({
  version: z.number().int().positive(),
  signalTypes: z.array(signalTypeConfigSchema),
  fit: fitConfigSchema,
  bucketCaps: z.record(z.string(), z.number().positive()),
  temperature: temperatureConfigSchema,
  totalWeights: z.object({ fit: z.number().min(0), intent: z.number().min(0) }),
  /** A hard trigger only makes an account hot if Fit ≥ this value (0 = always). */
  hardTriggerMinFit: z.number().min(0).max(100),
  /** Contributions whose absolute value is below this are ignored (kept in explanation). */
  negligibleThreshold: z.number().min(0),
});

export type SignalTypeConfig = z.infer<typeof signalTypeConfigSchema>;
export type FitConfig = z.infer<typeof fitConfigSchema>;
export type TemperatureConfig = z.infer<typeof temperatureConfigSchema>;
export type ScoringConfig = z.infer<typeof scoringConfigSchema>;

export type EmailStatus = 'valid' | 'risky' | 'invalid' | 'unknown';

export interface OrganizationInput {
  id: string;
  status: 'active' | 'closed' | 'unknown';
  lastRevenue: number | null;
  pharmacistCount: number | null;
  groupement: string | null;
  department: string | null;
  /** MM-DD */
  fiscalYearEnd: string | null;
  /** 0..100 */
  dataQualityScore: number | null;
  /** Pharmagreen clients within fit.nearbyPartners.radiusKm (null = not computed / no coordinates). */
  nearbyPartners?: number | null;
  targetContact: {
    emailStatus: EmailStatus;
    hasLinkedin: boolean;
    hasDirectPhone: boolean;
  } | null;
}

export interface SignalInput {
  id: string;
  typeKey: string;
  occurredAt: Date;
  contactId?: string | null;
}

export type Temperature = 'hot' | 'warm' | 'cold';

export interface Contribution {
  axis: 'fit' | 'intent';
  key: string;
  label: string;
  /** Base points of the rule. */
  points: number;
  /** Effective contribution (after decay / window), rounded to 0.1. */
  value: number;
  counted: boolean;
  /** Why it is not (fully) counted. */
  reason?: 'family' | 'max_occurrences' | 'bucket_cap' | 'negligible' | 'outside_window' | 'future' | 'disabled';
  signalId?: string;
  ageDays?: number;
  halfLifeDays?: number | null;
  detail?: string;
}

export interface HardTriggerResult {
  typeKey: string;
  label: string;
  signalId: string;
  expiresAt: Date;
  /** False when Fit is below hardTriggerMinFit. */
  applied: boolean;
}

export interface ScoreResult {
  organizationId: string;
  excluded: boolean;
  excludedReason?: string;
  fit: number;
  intent: number;
  intentRaw: number;
  total: number;
  temperature: Temperature;
  hardTriggers: HardTriggerResult[];
  explanation: Contribution[];
  configVersion: number;
  computedAt: Date;
}
