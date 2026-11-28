import type { ConditionNode, ListDefinition } from './dsl.js';

export interface Playbook {
  key: string;
  name: string;
  description: string;
  angle: string;
  /** Lemlist is not the right channel (e.g. inbound leads handled by sales). */
  channelWarning?: string;
  definition: ListDefinition;
}

let i = 0;
const id = (): string => `pb${i++}`;
const sig = (type: string, days: number): ConditionNode => ({ kind: 'rule', id: id(), field: 'signal', operator: 'within_days', value: { type, days } });
const any = (...children: ConditionNode[]): ConditionNode => ({ kind: 'group', id: id(), op: 'or', children });
const all = (...children: ConditionNode[]): ConditionNode => ({ kind: 'group', id: id(), op: 'and', children });
const def = (condition: ConditionNode, extra: Partial<ListDefinition> = {}): ListDefinition => ({
  condition: condition.kind === 'group' ? condition : all(condition),
  excludeSuppressed: true,
  requireContact: true,
  sort: 'total',
  limit: null,
  ...extra,
});

/** Ready-to-use list templates (CLAUDE.md §9.1). */
export const PLAYBOOKS: readonly Playbook[] = [
  {
    key: 'new_owners',
    name: 'Nouveaux titulaires (< 60 j)',
    description: 'Cession de fonds, nouveau titulaire au RPPS ou prise de poste sur LinkedIn.',
    angle: 'Nouvelle équipe, nouvelle organisation du stock : partir sur de bonnes bases.',
    definition: def(any(sig('ownership_change_bodacc', 60), sig('ownership_change_rpps', 60), sig('linkedin_new_owner', 60))),
  },
  {
    key: 'fiscal_year_end',
    name: 'Clôture d’exercice dans 30 à 90 j',
    description: 'Le don doit être fait avant la clôture pour compter sur l’exercice.',
    angle: 'Valoriser les invendus avant la clôture, avec l’avantage fiscal du mécénat.',
    definition: def(all({ kind: 'rule', id: id(), field: 'fiscal_days', operator: 'between', value: [30, 90] })),
  },
  {
    key: 'simulator_no_meeting',
    name: 'Simulateur terminé sans RDV',
    description: 'Leads inbound chauds : à rappeler par un commercial.',
    angle: 'Reprendre le montant simulé et proposer un échange court.',
    channelWarning: 'Leads inbound : à traiter par appel, jamais via une campagne lemlist (règle CRM).',
    definition: def(all(sig('simulator_completed', 30)), { excludeSuppressed: false }),
  },
  {
    key: 'simulator_sequence_ended',
    name: 'Fin de relance simulateur → à rappeler',
    description: 'Les 3 emails Brevo sont partis, pas de RDV : c’est le moment d’appeler (14 derniers jours).',
    angle: 'Reprendre le montant simulé, proposer un créneau de 30 minutes.',
    channelWarning: 'Leads inbound : à traiter par appel, jamais via une campagne lemlist (règle CRM).',
    definition: def(
      all(sig('simulator_sequence_ended', 14), { kind: 'rule', id: id(), field: 'suppression_list', operator: 'not_in', value: ['clients_actifs', 'rdv_planifie', 'en_cours_commercial', 'pas_interesse', 'optout'] }),
      { excludeSuppressed: false, requireContact: false },
    ),
  },
  {
    key: 'openings',
    name: 'Ouvertures et créations d’officines (< 90 j)',
    description: 'Nouvelles officines détectées dans le FINESS ou le BODACC.',
    angle: 'Mettre en place dès l’ouverture une filière pour les invendus.',
    definition: def(all(sig('pharmacy_opening', 90))),
  },
  {
    key: 'linkedin_engaged',
    name: 'Engagés LinkedIn (30 j)',
    description: 'Posts pertinents, engagement sur nos posts, visites de profil.',
    angle: 'Rebondir sur le sujet du post ou de l’interaction.',
    definition: def(any(sig('linkedin_relevant_post', 30), sig('linkedin_engagement', 30), sig('linkedin_profile_visit', 30))),
  },
  {
    key: 'site_visitors',
    name: 'Visiteurs identifiés du site (7 j)',
    description: 'Pages clés, sessions profondes, sessions répétées.',
    angle: 'Répondre aux questions qu’ils se posent sur le site.',
    definition: def(any(sig('key_page_visit', 7), sig('deep_session', 7), sig('repeat_session', 7))),
  },
  {
    key: 'hot_no_contact',
    name: 'Chauds sans contact depuis 30 j',
    description: 'Officines chaudes qui n’ont reçu aucune sollicitation récente.',
    angle: 'Accroche sur le signal principal.',
    definition: def(all({ kind: 'rule', id: id(), field: 'temperature', operator: 'in', value: ['hot'] }, { kind: 'rule', id: id(), field: 'signal', operator: 'not_within_days', value: { type: 'contact_fatigue', days: 30 } })),
  },
  {
    key: 'groupement_utm',
    name: 'Groupement (clic UTM, 30 j)',
    description: 'Officines venues par une campagne d’un groupement partenaire.',
    angle: 'Mentionner le partenariat avec leur groupement.',
    definition: def(all(sig('utm_groupement_click', 30))),
  },
  {
    key: 'regulation_1611',
    name: 'Angle réglementation du 16/11',
    description: 'Officines chaudes ou tièdes joignables, pour l’angle « nouvelles catégories invendables ».',
    angle: 'Confiseries, chewing-gums, alimentation animale : que faire des stocks ?',
    definition: def(all({ kind: 'rule', id: id(), field: 'temperature', operator: 'in', value: ['hot', 'warm'] }, { kind: 'rule', id: id(), field: 'has_valid_email', operator: 'is_true' })),
  },
  {
    key: 'local_network',
    name: 'Entourées de partenaires',
    description: 'Au moins 2 clients Pharmagreen à proximité, ou un nouveau partenaire apparu dans le rayon depuis 60 j.',
    angle: 'Preuve sociale locale : « des pharmacies de votre secteur le font déjà » (variable {{phraseReseau}}).',
    definition: def(any({ kind: 'rule', id: id(), field: 'nearby_partners', operator: 'gte', value: 2 }, sig('nearby_partner_added', 60))),
  },
];
