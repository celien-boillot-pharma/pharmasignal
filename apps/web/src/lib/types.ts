import type { Contribution, HardTriggerResult, PageKey, Role, ScoringConfig, Temperature } from '@pg/shared';

export type { Contribution, Role, ScoringConfig, Temperature };

export interface Me {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Pages this user sees (ADR 0019). */
  pages: PageKey[];
  roleLabel: string | null;
  csrfToken: string;
}

export interface Page<T> {
  total: number;
  page: number;
  pageSize: number;
  rows: T[];
}

export interface OrgRow {
  id: string;
  name: string;
  isDemo?: boolean;
  city: string | null;
  department: string | null;
  groupement: string | null;
  status: string;
  customerStatus: string;
  finessEt: string | null;
  fit: number | null;
  intent: number | null;
  total: number | null;
  temperature: Temperature | null;
  excluded: boolean | null;
  hardTriggerCount: number;
  topSignalKey: string | null;
  topSignalLabel: string | null;
  topSignalAt: string | null;
  suppressions: string[];
  titulaire: { name: string; emailStatus: string } | null;
  nearbyPartners: number | null;
  nearestPartnerKm: number | null;
}

export interface Contact {
  id: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
  rpps: string | null;
  email: string | null;
  emailStatus: 'valid' | 'risky' | 'invalid' | 'unknown';
  phone: string | null;
  linkedinUrl: string | null;
  isDecisionMaker: boolean;
  startedRoleAt: string | null;
  optOut: boolean;
}

export interface SignalRow {
  id: string;
  signalTypeKey?: string;
  typeKey?: string;
  label: string;
  occurredAt: string;
  detectedAt: string;
  source: string;
  confidence: number;
  reviewStatus: string;
  evidence: { url?: string; excerpt?: string; value?: string };
  organizationId?: string;
  organizationName?: string;
  city?: string | null;
  department?: string | null;
}

export interface SuppressionEntry {
  id: string;
  listKey: string;
  reason: string;
  source: string;
  addedAt: string;
  expiresAt: string | null;
  removedAt: string | null;
  removedReason?: string | null;
  active?: boolean;
  email?: string | null;
  organizationId?: string | null;
  organizationName?: string | null;
  city?: string | null;
}

export interface OrgDetail {
  organization: {
    id: string;
    name: string;
    legalName: string | null;
    isDemo?: boolean;
    finessEt: string | null;
    finessEj: string | null;
    siret: string | null;
    siren: string | null;
    nafCode: string | null;
    addressLine: string | null;
    postalCode: string | null;
    city: string | null;
    department: string | null;
    region: string | null;
    lat: number | null;
    lng: number | null;
    phone: string | null;
    groupement: string | null;
    status: string;
    customerStatus: string;
    fiscalYearEnd: string | null;
    lastRevenue: number | null;
    revenueYear: number | null;
    pharmacistCount: number | null;
    dataQualityScore: number | null;
    hubspotCompanyId: string | null;
  };
  nearbyPartners: {
    radiusKm: number;
    count: number | null;
    departmentCount: number | null;
    items: Array<{ id: string; name: string; city: string | null; km: number }>;
  };
  contacts: Contact[];
  score: {
    fit: number;
    intent: number;
    intentRaw: number;
    total: number;
    temperature: Temperature;
    excluded: boolean;
    hardTriggers: Array<Omit<HardTriggerResult, 'expiresAt'> & { expiresAt: string }>;
    explanation: Contribution[];
    configVersion: number;
    computedAt: string;
  } | null;
  signals: SignalRow[];
  suppressions: SuppressionEntry[];
  history: Array<{ day: string; fit: number; intent: number; total: number }>;
}

export interface Dashboard {
  temperatures: Partial<Record<Temperature, number>>;
  newSignals: { d1: number; d7: number };
  coverage: { orgs: number; withTitulaire: number; withValidEmail: number; withLinkedin: number };
  pendingPushes: number;
  matrix: { bins: Array<{ f: number; i: number; n: number }>; points: Array<{ id: string; fit: number; intent: number; temperature: Temperature; name: string }> };
  today: { hotToHandle: number; pendingPushes: number; identityPending: number; sequenceEnded: number; meetingsToday: number };
  hotList: Array<{ id: string; name: string; city: string | null; department: string | null; total: number; fit: number; intent: number; topSignalKey: string | null; topSignalLabel: string | null; topSignalAt: string | null; hardTrigger: boolean }>;
  feed: Array<{ id: string; typeKey: string; label: string; occurredAt: string; source: string; organizationId: string; organizationName: string; city: string | null }>;
  signalsByType: Array<{ typeKey: string; label: string; n: number }>;
  configVersion: number;
}

export interface SuppressionList {
  key: string;
  label: string;
  scope: string;
  defaultTtlDays: number | null;
  isPermanent: boolean;
  description: string;
  activeCount: number;
}

export interface Connector {
  key: string;
  label: string;
  enabled: boolean;
  mode: 'mock' | 'live';
  scheduleCron: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  quotaUsed: number;
  secret: { configured: boolean; last4?: string };
  lastRun: { status: string; finishedAt: string | null; readCount: number } | null;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  roleId: string | null;
  hiddenPages: string[];
  isActive: boolean;
  lastLoginAt: string | null;
  lockedUntil: string | null;
  createdAt: string;
}

export interface ImpactPreview {
  scored: number;
  changed: number;
  transitions: Record<string, number>;
  after: Record<Temperature, number>;
  samples: Array<{ id: string; name: string; from: Temperature; to: Temperature; totalFrom: number; totalTo: number }>;
}

/** Custom role (ADR 0019). */
export interface AppRole {
  id: string;
  label: string;
  description: string | null;
  level: Role;
  pages: string[];
  isSystem: boolean;
  userCount: number;
}
