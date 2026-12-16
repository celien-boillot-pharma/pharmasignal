/**
 * Deterministic personalization (templates). The LLM layer (phase 7, Sonnet) will plug in behind the same
 * interface; until then every variable is built only from verifiable facts (signal evidence) — never invented.
 */

export interface PersonalizationInput {
  contact: { firstName: string | null; lastName: string | null; email: string | null; emailStatus: string; phone: string | null; linkedinUrl: string | null };
  organization: {
    name: string;
    city: string | null;
    department: string | null;
    groupement: string | null;
    fiscalYearEnd: string | null;
    /** Pharmagreen clients nearby (ADR 0012). Never their names: only counts, the nearest city and its distance. */
    nearbyPartnersCount?: number | null;
    nearestPartnerCity?: string | null;
    nearestPartnerKm?: number | null;
    departmentPartnersCount?: number | null;
  };
  score: { total: number; temperature: string };
  topSignal: { key: string; label: string; occurredAt: string | Date | null; excerpt: string | null } | null;
}

export type LemlistVariables = Record<
  | 'firstName' | 'lastName' | 'companyName' | 'email' | 'phone' | 'linkedinUrl' | 'city' | 'department' | 'groupement'
  | 'signalPrincipal' | 'signalDate' | 'signalEvidence' | 'icebreaker' | 'accroche' | 'score' | 'temperature'
  | 'partenairesProches' | 'villePartenaireProche' | 'distancePartenaire' | 'partenairesDepartement' | 'phraseReseau',
  string
>;

const fmtDate = (d: string | Date | null): string =>
  d ? new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' }).format(new Date(d)) : '';

const ICEBREAKERS: Record<string, (i: PersonalizationInput) => string> = {
  ownership_change_bodacc: (i) => `Félicitations pour la reprise de ${i.organization.name}.`,
  ownership_change_rpps: (i) => `Félicitations pour votre installation à la tête de ${i.organization.name}.`,
  linkedin_new_owner: () => `J’ai vu passer votre prise de poste de pharmacien titulaire, félicitations.`,
  pharmacy_opening: (i) => `Bienvenue à ${i.organization.name}${i.organization.city ? ` à ${i.organization.city}` : ''} !`,
  pharmacy_transfer: (i) => `J’ai vu que ${i.organization.name} avait changé d’adresse récemment.`,
  nearby_pharmacy_closed: (i) => `Avec la fermeture d’une officine voisine${i.organization.city ? ` à ${i.organization.city}` : ''}, votre activité évolue sans doute en ce moment.`,
  company_change: (i) => `J’ai vu que ${i.organization.name} avait fait évoluer sa structure récemment.`,
  // senior_manager: never mentioned in a message (personal), only used to time the approach.
  fiscal_year_end_window: (i) => `Votre exercice se clôture bientôt${i.organization.fiscalYearEnd ? ` (le ${i.organization.fiscalYearEnd.split('-').reverse().join('/')})` : ''}.`,
  linkedin_relevant_post: () => `Votre récent post sur LinkedIn m’a interpellé.`,
  linkedin_engagement: () => `Merci pour votre réaction à notre publication sur LinkedIn.`,
  utm_groupement_click: (i) => (i.organization.groupement ? `En tant qu’adhérent ${i.organization.groupement}, vous avez accès à notre programme.` : `Votre groupement est partenaire de Pharmagreen.`),
  job_offer: () => `J’ai vu que vous recrutiez en ce moment.`,
  nearby_partner_added: (i) =>
    i.organization.nearestPartnerCity ? `Une pharmacie de ${i.organization.nearestPartnerCity} vient de rejoindre Pharmagreen, tout près de chez vous.` : `Une pharmacie toute proche de chez vous vient de rejoindre Pharmagreen.`,
};

/**
 * Ready-to-use sentence about the local network, for lemlist templates ({{phraseReseau}}). Empty when there is
 * nothing true to say. Counts and cities only: a client's name is never disclosed.
 */
export function networkSentence(o: PersonalizationInput['organization']): string {
  const n = o.nearbyPartnersCount ?? 0;
  const km = o.nearestPartnerKm !== null && o.nearestPartnerKm !== undefined ? Math.max(1, Math.round(o.nearestPartnerKm)) : null;
  if (n === 1) return `Une pharmacie${o.nearestPartnerCity ? ` à ${o.nearestPartnerCity}` : ''}${km ? `, à ${km} km de chez vous,` : ' près de chez vous'} travaille déjà avec Pharmagreen.`;
  if (n > 1) return `${n} pharmacies autour de chez vous travaillent déjà avec Pharmagreen${o.nearestPartnerCity ? `, dont une à ${o.nearestPartnerCity}` : ''}.`;
  const d = o.departmentPartnersCount ?? 0;
  if (d > 1 && o.department) return `${d} pharmacies de votre département travaillent déjà avec Pharmagreen.`;
  return '';
}

const ACCROCHES: Record<string, string> = {
  ownership_change: 'Une reprise est souvent le bon moment pour faire le point sur les stocks hérités. Pharmagreen vous aide à valoriser les produits invendables en dons à des associations, avec l’avantage fiscal du mécénat.',
  opening: 'Mettre en place dès l’ouverture une filière simple pour les invendus évite de les voir s’accumuler. Pharmagreen organise le don à des associations, avec l’avantage fiscal du mécénat.',
  nearby_partner_added: 'Les pharmacies de votre secteur valorisent déjà leurs invendus en dons à des associations avec Pharmagreen, avec l’avantage fiscal du mécénat et sans charge logistique.',
  fiscal_year_end_window: 'Un don réalisé avant la clôture compte sur l’exercice en cours. Pharmagreen s’occupe de toute la logistique pour transformer vos invendus en dons à des associations.',
  default: 'Pharmagreen aide les pharmacies à transformer les produits qu’elles ne peuvent plus vendre en dons à des associations, avec l’avantage fiscal du mécénat et sans charge logistique.',
};

const FAMILY: Record<string, string> = {
  ownership_change_bodacc: 'ownership_change',
  ownership_change_rpps: 'ownership_change',
  linkedin_new_owner: 'ownership_change',
  pharmacy_opening: 'opening',
};

export function buildVariables(i: PersonalizationInput): LemlistVariables {
  const key = i.topSignal?.key ?? '';
  const ice = ICEBREAKERS[key]?.(i) ?? `Je me permets de vous contacter au sujet de ${i.organization.name}.`;
  const accroche = ACCROCHES[FAMILY[key] ?? key] ?? ACCROCHES.default ?? '';
  // The fiscal window is a computed signal: its evidence is the known closing date.
  const fiscal = i.organization.fiscalYearEnd?.split('-').reverse().join('/');
  const evidence = i.topSignal?.excerpt ?? (key === 'fiscal_year_end_window' && fiscal ? `Clôture d’exercice le ${fiscal}` : '');
  return {
    firstName: i.contact.firstName ?? '',
    lastName: i.contact.lastName ?? '',
    companyName: i.organization.name,
    email: i.contact.email ?? '',
    phone: i.contact.phone ?? '',
    linkedinUrl: i.contact.linkedinUrl ?? '',
    city: i.organization.city ?? '',
    department: i.organization.department ?? '',
    groupement: i.organization.groupement ?? '',
    signalPrincipal: i.topSignal?.label ?? '',
    signalDate: fmtDate(i.topSignal?.occurredAt ?? null),
    signalEvidence: evidence,
    icebreaker: ice,
    accroche,
    score: String(i.score.total),
    temperature: i.score.temperature,
    partenairesProches: i.organization.nearbyPartnersCount ? String(i.organization.nearbyPartnersCount) : '0',
    villePartenaireProche: i.organization.nearbyPartnersCount ? (i.organization.nearestPartnerCity ?? '') : '',
    distancePartenaire: i.organization.nearbyPartnersCount && i.organization.nearestPartnerKm != null ? String(Math.max(1, Math.round(i.organization.nearestPartnerKm))) : '',
    partenairesDepartement: String(i.organization.departmentPartnersCount ?? 0),
    phraseReseau: networkSentence(i.organization),
  };
}

export const FORBIDDEN_WORDS = ['gratuit', 'garanti', '100 %', 'urgent', 'dernière chance', 'remboursé'];
export const REQUIRED_VARIABLES = ['firstName', 'companyName', 'email', 'icebreaker', 'accroche'] as const;

export interface ValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

/** Automatic checks before human review (§9.2): non-empty, length, placeholders, forbidden words, invented numbers. */
export function validateVariables(v: Partial<LemlistVariables>, evidence = '', emailStatus = 'valid'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const k of REQUIRED_VARIABLES) if (!v[k]?.trim()) issues.push({ field: k, message: 'Variable vide', severity: 'error' });
  if (emailStatus === 'risky') issues.push({ field: 'email', message: 'Email risqué', severity: 'warning' });
  if (emailStatus === 'unknown') issues.push({ field: 'email', message: 'Email non vérifié (domaine joignable)', severity: 'warning' });
  if (emailStatus === 'invalid') issues.push({ field: 'email', message: 'Email invalide', severity: 'error' });
  for (const k of ['icebreaker', 'accroche'] as const) {
    const t = v[k] ?? '';
    if (/\{\{|\}\}|\[[A-Z_]+\]|lorem/i.test(t)) issues.push({ field: k, message: 'Placeholder non remplacé', severity: 'error' });
    const max = k === 'icebreaker' ? 180 : 450;
    if (t.length > max) issues.push({ field: k, message: `Trop long (${t.length}/${max})`, severity: 'warning' });
    const lower = t.toLowerCase();
    for (const w of FORBIDDEN_WORDS) if (lower.includes(w)) issues.push({ field: k, message: `Mot interdit : « ${w} »`, severity: 'error' });
    // Anti-hallucination: any number in the text must appear in the evidence or in the known variables.
    const known = `${evidence} ${v.companyName ?? ''} ${v.signalDate ?? ''} ${v.city ?? ''} ${v.phraseReseau ?? ''} ${v.partenairesProches ?? ''} ${v.distancePartenaire ?? ''} ${v.partenairesDepartement ?? ''}`;
    for (const n of t.match(/\d[\d\s.,]*\d|\d/g) ?? []) {
      if (!known.includes(n.trim())) issues.push({ field: k, message: `Chiffre non vérifiable : « ${n.trim()} »`, severity: 'warning' });
    }
  }
  return issues;
}
