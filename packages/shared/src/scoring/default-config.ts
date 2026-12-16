import { scoringConfigSchema, type ScoringConfig } from './types.js';

/** Key of the virtual signal computed from `fiscalYearEnd` (not stored in DB). */
export const FISCAL_WINDOW_SIGNAL = 'fiscal_year_end_window';

/**
 * Initial configuration (CLAUDE.md §7.2-§7.4). Every value is editable in the UI;
 * this object is only the seed of `scoring_configs` version 1.
 */
export const DEFAULT_SCORING_CONFIG: ScoringConfig = scoringConfigSchema.parse({
  version: 1,
  fit: {
    revenue: { above2M: 25, between1And2M: 15, below1M: 6, unknown: 10 },
    pharmacists: { threeOrMore: 10, two: 6, one: 3 },
    partnerGroupement: 15,
    coveredDepartment: 15,
    validEmail: 15,
    linkedin: 5,
    directPhone: 5,
    dataQuality: { threshold: 80, points: 10 },
    partnerGroupements: [],
    coveredDepartments: [],
    nearbyPartners: { radiusKm: 5, one: 4, three: 6 },
  },
  bucketCaps: { web_email: 40 },
  temperature: { hotIntentMin: 50, hotFitMin: 40, warmIntentMin: 20, warmFitMin: 30 },
  totalWeights: { fit: 0.4, intent: 0.6 },
  hardTriggerMinFit: 0,
  negligibleThreshold: 0.5,
  signalTypes: [
    { key: 'simulator_completed', label: 'Simulateur terminé sans RDV', category: 'intent', points: 60, halfLifeDays: 10, isHardTrigger: true, hardTriggerTtlDays: 14 },
    { key: 'contact_form', label: 'Formulaire de contact / demande sur le site', category: 'intent', points: 70, halfLifeDays: 10, isHardTrigger: true, hardTriggerTtlDays: 14 },
    { key: 'positive_reply', label: 'Réponse positive ou question non traitée', category: 'intent', points: 50, halfLifeDays: 7, isHardTrigger: true, hardTriggerTtlDays: 7 },
    { key: 'ownership_change_bodacc', label: 'Cession de fonds (BODACC)', category: 'intent', points: 45, halfLifeDays: 60, family: 'ownership_change', isHardTrigger: true, hardTriggerTtlDays: 45 },
    { key: 'ownership_change_rpps', label: 'Nouveau titulaire (RPPS)', category: 'intent', points: 45, halfLifeDays: 60, family: 'ownership_change', isHardTrigger: true, hardTriggerTtlDays: 45 },
    { key: 'pharmacy_opening', label: 'Ouverture / création d’officine', category: 'intent', points: 40, halfLifeDays: 90, family: 'opening', isHardTrigger: true, hardTriggerTtlDays: 60 },
    { key: FISCAL_WINDOW_SIGNAL, label: 'Clôture d’exercice dans 15 à 90 jours', category: 'intent', points: 30, halfLifeDays: null, window: { kind: 'before_fiscal_year_end', startDaysBefore: 90, endDaysBefore: 15 } },
    { key: 'new_manager_registry', label: 'Nouveau dirigeant (registre des entreprises)', category: 'intent', points: 35, halfLifeDays: 60, family: 'ownership_change', maxOccurrences: 1, description: 'Changement de dirigeant au registre (API Recherche d’entreprises). Même famille que les cessions : jamais compté deux fois.' },
    { key: 'linkedin_new_owner', label: 'Prise de poste de titulaire (LinkedIn)', category: 'intent', points: 35, halfLifeDays: 60, family: 'ownership_change' },
    { key: 'pharmacy_transfer', label: 'Transfert ou regroupement d’officine', category: 'intent', points: 25, halfLifeDays: 90 },
    { key: 'simulator_started', label: 'Simulateur commencé, non terminé', category: 'intent', points: 30, halfLifeDays: 14 },
    { key: 'key_page_visit', label: 'Visite d’une page clé', category: 'intent', points: 20, halfLifeDays: 7, bucket: 'web_email', maxOccurrences: 1 },
    { key: 'deep_session', label: '≥ 3 pages vues dans une session', category: 'intent', points: 10, halfLifeDays: 7, bucket: 'web_email', maxOccurrences: 1 },
    { key: 'repeat_session', label: '2e session en 7 jours', category: 'intent', points: 10, halfLifeDays: 7, bucket: 'web_email', maxOccurrences: 1 },
    { key: 'email_click', label: 'Clic dans un email', category: 'intent', points: 12, halfLifeDays: 10, bucket: 'web_email', maxOccurrences: 2 },
    { key: 'email_open', label: 'Ouverture d’email', category: 'intent', points: 3, halfLifeDays: 7, bucket: 'web_email', maxOccurrences: 3, description: 'Peu fiable (Apple Mail Privacy Protection).' },
    { key: 'linkedin_relevant_post', label: 'Post LinkedIn pertinent', category: 'intent', points: 20, halfLifeDays: 21, maxOccurrences: 2 },
    { key: 'linkedin_engagement', label: 'Engagement sur un post Pharmagreen ou concurrent', category: 'intent', points: 15, halfLifeDays: 14, maxOccurrences: 2 },
    { key: 'linkedin_profile_visit', label: 'Visite du profil LinkedIn d’un growth ou commercial', category: 'intent', points: 8, halfLifeDays: 10, maxOccurrences: 2 },
    { key: 'utm_groupement_click', label: 'Clic UTM d’une campagne groupement', category: 'intent', points: 20, halfLifeDays: 14, maxOccurrences: 1 },
    { key: 'job_offer', label: 'Offre d’emploi publiée', category: 'intent', points: 8, halfLifeDays: 30, maxOccurrences: 1 },
    { key: 'revenue_growth', label: 'Hausse du CA > 10 %', category: 'intent', points: 8, halfLifeDays: 365, maxOccurrences: 1 },
    { key: 'works_extension', label: 'Travaux / agrandissement', category: 'intent', points: 10, halfLifeDays: 60, maxOccurrences: 1 },
    { key: 'peer_recommendation', label: 'Recommandé par un confrère client', category: 'intent', points: 50, halfLifeDays: 30, isHardTrigger: true, hardTriggerTtlDays: 21 },
    // Local network (ADR 0012): light on purpose — a good talking point more than a buying signal.
    { key: 'nearby_pharmacy_closed', label: 'Fermeture d’une officine voisine', category: 'intent', points: 10, halfLifeDays: 60, maxOccurrences: 2, description: 'Une officine à moins de 1,5 km (même commune) a fermé dans FINESS : ses patients se reportent sur les voisines (ADR 0024).' },
    { key: 'company_change', label: 'Changement de structure (BODACC)', category: 'intent', points: 15, halfLifeDays: 60, family: 'ownership_change', maxOccurrences: 1, description: 'Modification publiée au BODACC : forme juridique, capital (entrée d’un associé) ou gérance. Même famille que les cessions : jamais compté deux fois (ADR 0024).' },
    { key: 'senior_manager', label: 'Titulaire de 60 ans ou plus', category: 'intent', points: 12, halfLifeDays: 365, maxOccurrences: 1, description: 'Un gérant inscrit au registre a 60 ans ou plus : une cession se prépare souvent dans les années qui viennent. Seule la tranche d’âge est retenue (ADR 0024).' },
    { key: 'nearby_partner_added', label: 'Nouveau partenaire Pharmagreen à proximité', category: 'intent', points: 10, halfLifeDays: 30, maxOccurrences: 2, description: 'Une pharmacie cliente est apparue dans le rayon des partenaires proches (5 km par défaut).' },
    // Inbound follow-up & meetings (ADR 0008). Points are proposals, editable in Scoring.
    { key: 'simulator_sequence_ended', label: 'Relance simulateur terminée sans RDV', category: 'intent', points: 0, halfLifeDays: 30, maxOccurrences: 1, description: 'Fin des 3 emails Brevo : le lead peut être rappelé. Informatif (le simulateur compte déjà).' },
    { key: 'meeting_booked', label: 'RDV pris (Calendly)', category: 'intent', points: 0, halfLifeDays: 30, maxOccurrences: 1, description: 'Informatif : l’officine est gelée par la blacklist « RDV planifié ».' },
    { key: 'meeting_canceled', label: 'RDV annulé', category: 'intent', points: 20, halfLifeDays: 14, maxOccurrences: 1, description: 'Intérêt réel mais RDV annulé : à relancer.' },
    { key: 'meeting_no_show', label: 'Absent au RDV (no-show)', category: 'intent', points: 15, halfLifeDays: 14, maxOccurrences: 1 },
    { key: 'not_interested', label: '« Pas intéressé »', category: 'negative', points: -40, halfLifeDays: 180, maxOccurrences: 1 },
    { key: 'contact_fatigue', label: 'Contacté < 30 j sans réponse', category: 'negative', points: -10, halfLifeDays: 30, maxOccurrences: 1 },
    { key: 'sequences_no_open', label: '2 séquences complètes sans ouverture', category: 'negative', points: -15, halfLifeDays: 120, maxOccurrences: 1 },
    { key: 'email_bounce', label: 'Bounce email', category: 'negative', points: -20, halfLifeDays: null, maxOccurrences: 1 },
    { key: 'receivership', label: 'Redressement judiciaire', category: 'negative', points: -50, halfLifeDays: 365, maxOccurrences: 1 },
  ],
});
