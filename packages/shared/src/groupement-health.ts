/**
 * Groupement health (ADR 0016) — « maintien des groupements »: for each partner groupement read from Airtable (our
 * clients only), is the relationship healthy or does it need a commercial action? Pure and deterministic (`now`
 * injected); every point explained with the groupement's own figures. Score 0-100, baseline 50.
 */

export interface GroupementHealthMetrics {
  /** Our pharmacies linked to the groupement in Airtable (« Vendue » excluded). */
  pharmacies: number;
  sold: number; // linked pharmacies with statut « Vendue »
  adherents: number | null; // « Nbr de pharmacies adhérentes » (often empty)
  active90: number; // pharmacies with at least one donation in the last 90 days
  dormant: number; // pharmacies that donated before but not in the last 180 days
  neverDonated: number;
  newPharmacies90: number; // first donation within the last 90 days
  value90: number; // € HT donated over the last 90 days
  valuePrev90: number; // € HT, the 90 days before
  value12m: number;
  dons90: number;
  /** Network-wide trend over the same windows (value90 / valuePrev90 − 1), to compare like with like. */
  networkTrend: number | null;
  top3Share: number | null; // share of the 12-month value made by the 3 biggest donors
  negativeSatisfaction: number; // pharmacies whose latest satisfaction is negative
  invoicesOverdue: number; // pharmacies with an overdue invoice
  aContacter: number; // pharmacies flagged « Usage - Statut = A contacter » in Airtable
  contract: {
    label: string | null;
    start: string | null;
    end: string | null;
    renewed: boolean | null; // Airtable formula « Renouvelé » (Oui/Non)
    autoRenewal: boolean;
    rate: number | null; // RFA rate (%)
  } | null;
  remise: number | null; // 0-1
  contractDonations: number | null; // « Dons réalisés (période contractuelle 2026) »
}

export interface GroupementHealthContribution {
  family: 'dynamique' | 'activite' | 'contrat' | 'risque';
  key: string;
  label: string;
  points: number;
  why: string;
}

export type GroupementHealthTier = 'action' | 'a_surveiller' | 'sain' | 'petit';

export interface GroupementHealthResult {
  score: number;
  tier: GroupementHealthTier;
  /** Signals that force « Action commerciale » whatever the score. */
  alerts: string[];
  contributions: GroupementHealthContribution[];
  /** One-line suggested action. */
  action: string;
  /** Pharmacies of the groupement not yet with Pharmagreen (null when « adhérents » is unknown). */
  potential: number | null;
}

export const GROUPEMENT_TIER_LABELS: Record<GroupementHealthTier, string> = {
  action: 'Action commerciale',
  a_surveiller: 'À surveiller',
  sain: 'Sain',
  petit: 'Petit groupement',
};

export const GROUPEMENT_WHY: Record<string, string> = {
  trend:
    'La valeur donnée par les pharmacies du groupement, comparée au trimestre précédent ET au groupement médian (pour neutraliser la saisonnalité).',
  trend_slow:
    'Les dons augmentent, mais nettement moins vite que dans les autres groupements : à surveiller, sans urgence.',
  silent: 'Aucun don depuis 6 mois : le partenariat n’existe plus que sur le papier.',
  starting: 'Le groupement vient de démarrer : à accompagner pour ancrer l’habitude.',
  active:
    'Part des pharmacies du groupement qui ont donné dans les 90 derniers jours : c’est l’adhésion réelle au partenariat.',
  dormant:
    'Pharmacies qui donnaient et ont arrêté depuis plus de 6 mois : à relancer une par une (liste dans le détail).',
  recruiting: 'De nouvelles pharmacies du groupement commencent à donner : le partenariat se diffuse.',
  never: 'Pharmacies inscrites qui n’ont jamais donné : l’onboarding n’a pas abouti.',
  contract_end:
    'Le contrat RFA arrive à échéance sans renouvellement enregistré : c’est le moment de négocier, pas après.',
  contract_auto: 'Reconduction automatique : vérifier que le groupement est satisfait avant la date.',
  contract_expired: 'Contrat échu sans renouvellement enregistré : le partenariat n’est plus couvert.',
  contract_ok: 'Contrat en cours et renouvelé : base solide.',
  concentration: 'Quelques pharmacies font l’essentiel des dons : si l’une part, le partenariat s’effondre.',
  unhappy: 'Pharmacies du groupement mécontentes : risque de bouche-à-oreille négatif dans le groupement.',
  billing:
    'Factures en retard chez des pharmacies du groupement : à régler avant toute discussion commerciale.',
  flagged: 'Pharmacies marquées « A contacter » dans Airtable par l’équipe.',
};

const DAY = 86_400_000;
const pct = (x: number) => `${Math.round(x * 100)} %`;
const signedPct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)} %`;
const eur = (n: number) =>
  `${Math.round(n)
    .toLocaleString('fr-FR')
    .replace(/\u202f/g, ' ')} €`;
const daysUntil = (iso: string | null, now: Date) =>
  iso
    ? Math.round(
        (Date.parse(iso) - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) / DAY,
      )
    : null;

/** Below this number of our pharmacies, ratios are noise: the groupement goes to « Petit groupement ». */
export const GROUPEMENT_MIN_PHARMACIES = 3;

export function computeGroupementHealth(m: GroupementHealthMetrics, now: Date): GroupementHealthResult {
  const c: GroupementHealthContribution[] = [];
  const alerts: string[] = [];
  const add = (
    family: GroupementHealthContribution['family'],
    key: string,
    label: string,
    points: number,
  ) => {
    if (points !== 0) c.push({ family, key, label, points, why: GROUPEMENT_WHY[key] ?? '' });
  };

  // A. Dynamique des dons (−25 … +15), relative to the whole network.
  if (m.value90 === 0 && m.valuePrev90 === 0) {
    add('dynamique', 'silent', 'Aucun don depuis 6 mois', -25);
    if (m.pharmacies >= GROUPEMENT_MIN_PHARMACIES) alerts.push('Aucun don depuis 6 mois');
  } else if (m.valuePrev90 === 0)
    add('dynamique', 'starting', `Démarrage : ${eur(m.value90)} donnés ce trimestre`, 5);
  else {
    const trend = m.value90 / m.valuePrev90 - 1;
    // Compared to the MEDIAN groupement (seasonality), never punished as a « fall » when the groupement grows.
    const rel = trend - (m.networkTrend ?? 0);
    const base = `Dons ${signedPct(trend)} sur 90 j (${eur(m.value90)} vs ${eur(m.valuePrev90)})`;
    const vs = m.networkTrend !== null ? `, groupement médian ${signedPct(m.networkTrend)}` : '';
    if (rel >= 0.2) add('dynamique', 'trend', `${base}${vs}`, 15);
    else if (rel >= -0.1) add('dynamique', 'trend', `${base}${vs}`, 5);
    else if (trend >= 0) add('dynamique', 'trend_slow', `${base} : progresse moins vite que les autres${vs}`, -5);
    else if (trend > -0.15) add('dynamique', 'trend', `${base} : stagne alors que les autres progressent${vs}`, -10);
    else {
      add('dynamique', 'trend', `${base}${vs}`, -20);
      if (m.pharmacies >= GROUPEMENT_MIN_PHARMACIES) alerts.push(`Dons en chute (${signedPct(trend)} sur 90 j)`);
    }
  }

  // B. Activité des pharmacies (−30 … +25).
  if (m.pharmacies > 0) {
    const share = m.active90 / m.pharmacies;
    const label = `${m.active90} / ${m.pharmacies} pharmacies actives sur 90 j (${pct(share)})`;
    if (share >= 0.6) add('activite', 'active', label, 15);
    else if (share >= 0.4) add('activite', 'active', label, 5);
    else if (share >= 0.2) add('activite', 'active', label, -10);
    else add('activite', 'active', label, -20);
    const dormantShare = m.dormant / m.pharmacies;
    if (m.dormant >= 2 && dormantShare >= 0.25)
      add('activite', 'dormant', `${m.dormant} pharmacies ont arrêté de donner (> 6 mois)`, -10);
    else if (m.dormant >= 2 && dormantShare >= 0.1)
      add('activite', 'dormant', `${m.dormant} pharmacies ont arrêté de donner (> 6 mois)`, -5);
    if (m.neverDonated >= 2 && m.neverDonated / m.pharmacies >= 0.2)
      add('activite', 'never', `${m.neverDonated} pharmacies inscrites n’ont jamais donné`, -5);
    if (m.newPharmacies90 >= 3 || (m.newPharmacies90 >= 1 && m.newPharmacies90 / m.pharmacies >= 0.1))
      add(
        'activite',
        'recruiting',
        `${m.newPharmacies90} nouvelle(s) pharmacie(s) donatrice(s) sur 90 j`,
        10,
      );
    else if (m.newPharmacies90 >= 1)
      add('activite', 'recruiting', `${m.newPharmacies90} nouvelle pharmacie donatrice sur 90 j`, 5);
  }

  // C. Contrat RFA.
  const k = m.contract;
  if (k?.end) {
    const left = daysUntil(k.end, now)!;
    const end = k.end.split('-').reverse().join('/');
    if (left < 0 && k.renewed !== true) {
      add(
        'contrat',
        'contract_expired',
        `Contrat échu le ${end} (il y a ${-left} j), pas de renouvellement enregistré`,
        -15,
      );
      alerts.push('Contrat échu non renouvelé');
    } else if (left >= 0 && left <= 90 && k.renewed !== true) {
      if (k.autoRenewal)
        add(
          'contrat',
          'contract_auto',
          `Fin de contrat le ${end} (dans ${left} j), reconduction automatique`,
          -5,
        );
      else {
        add(
          'contrat',
          'contract_end',
          `Fin de contrat le ${end} (dans ${left} j), pas encore renouvelé`,
          -20,
        );
        alerts.push(`Contrat à renouveler (dans ${left} j)`);
      }
    } else if (left >= 0 && k.renewed === true)
      add('contrat', 'contract_ok', `Contrat renouvelé (fin le ${end})`, 5);
  }

  // D. Risques.
  if (m.top3Share !== null && m.pharmacies >= 5 && m.top3Share >= 0.7)
    add('risque', 'concentration', `3 pharmacies font ${pct(m.top3Share)} des dons sur 12 mois`, -10);
  if (m.negativeSatisfaction > 0)
    add(
      'risque',
      'unhappy',
      `${m.negativeSatisfaction} pharmacie(s) mécontente(s)`,
      m.negativeSatisfaction >= 3 ? -10 : -5,
    );
  if (m.invoicesOverdue > 0)
    add('risque', 'billing', `${m.invoicesOverdue} pharmacie(s) avec facture en retard`, -5);
  if (m.aContacter > 0)
    add('risque', 'flagged', `${m.aContacter} pharmacie(s) marquée(s) « A contacter »`, -3);

  const score = Math.max(0, Math.min(100, Math.round(50 + c.reduce((s, x) => s + x.points, 0))));
  const tier: GroupementHealthTier =
    m.pharmacies < GROUPEMENT_MIN_PHARMACIES
      ? 'petit'
      : alerts.length || score < 40
        ? 'action'
        : score < 60
          ? 'a_surveiller'
          : 'sain';
  const potential = m.adherents && m.adherents > 0 ? Math.max(0, m.adherents - m.pharmacies) : null;
  return {
    score,
    tier,
    alerts,
    contributions: c.sort((a, b) => a.points - b.points),
    action: suggestAction(c, m, potential),
    potential,
  };
}

function suggestAction(
  c: GroupementHealthContribution[],
  m: GroupementHealthMetrics,
  potential: number | null,
): string {
  const has = (k: string) => c.some((x) => x.key === k && x.points < 0);
  if (has('contract_expired') || has('contract_end'))
    return 'Appeler la centrale pour renouveler le contrat RFA, bilan des dons en main.';
  if (has('silent'))
    return 'Rendez-vous avec la centrale : le partenariat est à l’arrêt, comprendre pourquoi.';
  if (has('trend'))
    return 'Faire un point avec la centrale sur la baisse des dons et relancer les pharmacies endormies.';
  if (has('dormant') || has('never'))
    return 'Relancer une à une les pharmacies endormies (liste dans le détail).';
  if (has('unhappy') || has('billing'))
    return 'Régler d’abord les irritants (satisfaction, factures) avant toute action commerciale.';
  if (has('concentration')) return 'Diversifier : faire donner d’autres pharmacies du groupement.';
  if (potential !== null && potential >= 20)
    return `Partenariat sain : ${potential} adhérents pas encore chez Pharmagreen, proposer une action de recrutement.`;
  if (m.contract === null) return 'Pas de contrat RFA enregistré : vérifier le cadre du partenariat.';
  return 'Partenariat sain : entretenir (bilan trimestriel à la centrale).';
}
