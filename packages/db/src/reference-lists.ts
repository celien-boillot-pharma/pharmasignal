/** Default blacklists (CLAUDE.md §8.1). Shared by the demo seed and the production bootstrap. */
export const SUPPRESSION_LISTS = [
  { key: 'clients_actifs', label: 'Clients actifs', scope: 'org', defaultTtlDays: null, isPermanent: false, description: 'HubSpot (lifecycle = customer) + Airtable clients. Re-synchronisé à chaque cycle.' },
  { key: 'ex_clients', label: 'Anciens clients', scope: 'org', defaultTtlDays: 365, isPermanent: false, description: '12 mois puis revue.' },
  { key: 'optout', label: 'Désinscrits', scope: 'email', defaultTtlDays: null, isPermanent: true, description: 'Permanent, propagé partout.' },
  { key: 'pas_interesse', label: 'Pas intéressé', scope: 'org', defaultTtlDays: 180, isPermanent: false, description: 'Réponse négative, tag, statut HubSpot.' },
  { key: 'en_sequence', label: 'En séquence lemlist', scope: 'contact', defaultTtlDays: null, isPermanent: false, description: 'Gel tant que la séquence tourne.' },
  { key: 'rdv_planifie', label: 'RDV planifié', scope: 'org', defaultTtlDays: 30, isPermanent: false, description: 'Gel jusqu’à RDV + 30 j.' },
  { key: 'en_cours_commercial', label: 'En cours commercial', scope: 'org', defaultTtlDays: null, isPermanent: false, description: 'Transaction HubSpot ouverte (RDV, MEP, module installé).' },
  { key: 'inbound_actif', label: 'Lead inbound actif', scope: 'org', defaultTtlDays: 30, isPermanent: false, description: 'Simulateur / formulaire récent : traité par les commerciaux, jamais poussé dans lemlist.' },
  { key: 'bounce', label: 'Email invalide', scope: 'email', defaultTtlDays: null, isPermanent: false, description: 'Jusqu’à changement d’email.' },
  { key: 'procedure_collective', label: 'Procédure collective', scope: 'org', defaultTtlDays: null, isPermanent: false, description: 'Liquidation / redressement.' },
  { key: 'pharmacall', label: 'Portefeuille Pharmacall', scope: 'org', defaultTtlDays: null, isPermanent: false, description: 'Officines suivies par Pharmacall.' },
  { key: 'manuel', label: 'Ajout manuel', scope: 'org', defaultTtlDays: null, isPermanent: false, description: 'Raison obligatoire.' },
] as const;
