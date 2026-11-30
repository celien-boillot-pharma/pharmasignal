/**
 * Cross-sell scoring « Exp-Easy » (ADR 0015) — CLIENTS ONLY (Airtable « pharmacies partenaires et donatrices »).
 * Exp-Easy (exp-easy.fr, 289 € HT/an): app for tracking near-expiry products in the pharmacy; its dashboard suggests
 * promotions, returns and donations. Question answered: which existing Pharmagreen client is the most likely to buy it?
 * Pure and deterministic (`now` injected), every point explained. Three families + penalties; 0-100.
 */

export interface CrossSellMetrics {
  statut: string | null; // « Donatrice » | « Partenaire »
  vip: boolean;
  revenue: number | null; // last known revenue (€)
  pharmacists: number | null; // titulaires + adjoints (RPPS)
  fiscalYearEnd: string | null; // MM-DD
  firstDonAt: string | null;
  lastDonAt: string | null;
  dons12m: number;
  products12m: number;
  value12m: number; // € HT donated over the last 12 months
  donsPrev12m: number;
  valuePrev12m: number; // € HT, 12 months before
  preClosingShare: number | null; // share of the 12-month value donated within 60 days before the fiscal closing
  categories12m: number;
  visits: number;
  lastVisitAt: string | null;
  calls: number;
  antiGaspi: boolean;
  ecoLever: boolean;
  virtualPrinter: boolean;
  satisfaction: 'positive' | 'negative' | null;
  invoicesOverdue: number; // sent, unpaid and past due
  maxReminders: number;
  newOwnerAt: string | null; // latest ownership-change signal of the matched pharmacy (BODACC / RPPS / registry)
  followUp: 'client' | 'pas_interesse' | null; // set by the team in the tool (never written to Airtable)
}

export interface CrossSellContribution {
  family: 'douleur' | 'relation' | 'moment' | 'penalite';
  key: string;
  /** What we observed, with the client's own figures. */
  label: string;
  points: number;
  /** Why it matters for selling Exp-Easy (one sentence, for the person who calls). */
  why: string;
}

/** Why each signal matters for Exp-Easy — shown next to the points. */
export const CROSSSELL_WHY: Record<string, string> = {
  volume: 'Plus une pharmacie donne de produits, plus elle a de périmés à repérer chaque mois : c’est exactement ce qu’Exp-Easy accélère (scan en rayon, 10 s par produit).',
  ratio: 'Des dons élevés par rapport au CA signalent des pertes importantes : anticiper les dates courtes (promo, retour labo) fait économiser bien plus que les 289 €/an.',
  rush: 'Tous les dons arrivent juste avant la clôture : l’équipe fait son inventaire des périmés en urgence. Exp-Easy annonce 1 semaine au lieu d’1 mois.',
  growth: 'Le volume donné augmente : le problème des périmés grossit, le bon moment pour outiller l’équipe.',
  categories: 'Beaucoup de catégories différentes = beaucoup de références à suivre : un cahier papier devient ingérable, l’application trie par date et par zone.',
  active: 'Client actif récemment : il nous connaît, il répond, l’appel est naturel.',
  seniority: 'Client fidèle depuis plusieurs mois : la confiance est installée pour proposer un nouvel outil.',
  vip: 'Client marqué VIP : relation privilégiée, à traiter en priorité.',
  contact: 'Échange récent avec l’équipe (visite ou appels) : le contact est chaud.',
  antigaspi: 'Sensible à l’anti-gaspi : Exp-Easy met en avant les promotions anti-gaspillage et le don.',
  satisfaction: 'Satisfait de Pharmagreen : plus enclin à essayer une autre solution du groupe.',
  new_owner: 'Un repreneur remet à plat ses process : c’est le meilleur moment pour installer un nouvel outil.',
  team: 'Plus il y a de pharmaciens, plus le cahier des périmés coûte d’heures et de coordination ; l’application est multi-utilisateurs.',
  size: 'Grosse officine : beaucoup de stock, donc beaucoup de produits à date courte.',
  closing: 'Clôture d’exercice proche : moment où l’on fait le point sur les périmés (et sur les dons).',
  digital: 'Déjà équipée d’outils numériques Pharmagreen : prise en main facile.',
  reactivation: 'Partenaire qui ne donne plus : Exp-Easy l’aiderait à repérer les produits à temps… et relancerait les dons.',
  unhappy: 'Mécontent de Pharmagreen : mauvais moment pour proposer autre chose.',
  billing: 'Factures en retard ou relancées : régler d’abord la relation commerciale.',
  churn: 'Aucun don depuis plus d’un an : la relation est à relancer avant de vendre.',
};

export interface CrossSellResult {
  score: number;
  tier: 'prioritaire' | 'a_travailler' | 'plus_tard' | 'exclu';
  excluded: boolean;
  excludedReason: string | null;
  contributions: CrossSellContribution[];
  /** One-line, human pitch angle for the call. */
  angle: string;
}

export const CROSSSELL_TIER_LABELS: Record<CrossSellResult['tier'], string> = {
  prioritaire: 'Prioritaire',
  a_travailler: 'À travailler',
  plus_tard: 'Plus tard',
  exclu: 'Exclu',
};

const DAY = 86_400_000;
const daysSince = (iso: string | null, now: Date) => (iso ? Math.floor((now.getTime() - Date.parse(iso)) / DAY) : null);
const eur = (n: number) => `${Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, ' ')} €`;

/** Days from `now` to the next MM-DD fiscal closing (0-365). */
export function daysToClosing(mmdd: string | null, now: Date): number | null {
  if (!mmdd || !/^\d{2}-\d{2}$/.test(mmdd)) return null;
  const [m, d] = mmdd.split('-').map(Number) as [number, number];
  let next = Date.UTC(now.getUTCFullYear(), m - 1, d);
  if (next < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) next = Date.UTC(now.getUTCFullYear() + 1, m - 1, d);
  return Math.round((next - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) / DAY);
}

export function computeCrossSell(m: CrossSellMetrics, now: Date): CrossSellResult {
  const c: CrossSellContribution[] = [];
  const add = (family: CrossSellContribution['family'], key: string, label: string, points: number) => {
    if (points !== 0) c.push({ family, key, label, points, why: CROSSSELL_WHY[key] ?? '' });
  };

  // A. Douleur « périmés » (up to ~45): how much expiring stock they handle today, by hand.
  // Thresholds calibrated on the real clients (2026-12-01, donors over 12 months): median 180 products,
  // top 25 % ≥ 386, top 10 % ≥ 763.
  const vol = `${m.products12m} produits donnés sur 12 mois`;
  if (m.products12m >= 750) add('douleur', 'volume', `${vol} (top 10 % des clients)`, 15);
  else if (m.products12m >= 380) add('douleur', 'volume', `${vol} (top 25 %)`, 10);
  else if (m.products12m >= 180) add('douleur', 'volume', vol, 6);
  else if (m.products12m > 0) add('douleur', 'volume', vol, 3);

  if (m.revenue && m.revenue > 0 && m.value12m > 0) {
    const ratio = m.value12m / m.revenue;
    if (ratio >= 0.01) add('douleur', 'ratio', `Dons = ${(ratio * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % du CA (pertes élevées)`, 10);
    else if (ratio >= 0.005) add('douleur', 'ratio', `Dons = ${(ratio * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % du CA`, 6);
  } else if (m.value12m >= 5000) add('douleur', 'ratio', `${eur(m.value12m)} de produits donnés sur 12 mois`, 8);
  else if (m.value12m >= 2000) add('douleur', 'ratio', `${eur(m.value12m)} de produits donnés sur 12 mois`, 5);

  if (m.preClosingShare !== null && m.preClosingShare >= 0.6 && m.dons12m >= 1 && m.dons12m <= 2)
    add('douleur', 'rush', 'Dons concentrés juste avant la clôture : inventaire des périmés « en rush »', 8);
  if (m.valuePrev12m > 0 && m.value12m > m.valuePrev12m * 1.25)
    add('douleur', 'growth', `Valeur donnée en hausse de ${Math.round((m.value12m / m.valuePrev12m - 1) * 100)} % sur un an`, 6);
  // Median 21 categories over 12 months, top 10 % ≥ 51.
  if (m.categories12m >= 50) add('douleur', 'categories', `${m.categories12m} catégories de produits différentes (top 10 %)`, 4);
  else if (m.categories12m >= 35) add('douleur', 'categories', `${m.categories12m} catégories de produits différentes`, 2);

  // B. Relation (up to ~30): receptive, active, healthy relationship.
  const lastDon = daysSince(m.lastDonAt, now);
  if (lastDon !== null && lastDon <= 90) add('relation', 'active', `Dernier don il y a ${lastDon} j`, 8);
  else if (lastDon !== null && lastDon <= 180) add('relation', 'active', `Dernier don il y a ${lastDon} j`, 4);
  const seniority = daysSince(m.firstDonAt, now);
  if (seniority !== null && seniority >= 180) add('relation', 'seniority', `Client depuis ${Math.floor(seniority / 30)} mois`, 4);
  if (m.vip) add('relation', 'vip', 'Client VIP', 6);
  const lastVisit = daysSince(m.lastVisitAt, now);
  if ((lastVisit !== null && lastVisit <= 365) || m.calls >= 2) add('relation', 'contact', lastVisit !== null && lastVisit <= 365 ? 'Visité dans les 12 derniers mois' : `${m.calls} appels avec l’équipe`, 5);
  if (m.antiGaspi || m.ecoLever) add('relation', 'antigaspi', 'Sensible à l’anti-gaspi / à l’écologie', 4);
  if (m.satisfaction === 'positive') add('relation', 'satisfaction', 'Satisfaction positive', 5);

  // C. Moment & profil (up to ~30).
  const newOwner = daysSince(m.newOwnerAt, now);
  if (newOwner !== null && newOwner <= 180) add('moment', 'new_owner', `Nouveau titulaire / dirigeant (il y a ${newOwner} j)`, 10);
  if (m.pharmacists !== null && m.pharmacists >= 4) add('moment', 'team', `${m.pharmacists} pharmaciens : grosse équipe à coordonner`, 8);
  else if (m.pharmacists !== null && m.pharmacists >= 2) add('moment', 'team', `${m.pharmacists} pharmaciens`, 4);
  if (m.revenue !== null && m.revenue >= 2_000_000) add('moment', 'size', `CA ${eur(m.revenue)}`, 5);
  const toClosing = daysToClosing(m.fiscalYearEnd, now);
  if (toClosing !== null && toClosing >= 30 && toClosing <= 100) add('moment', 'closing', `Clôture d’exercice dans ${toClosing} j`, 6);
  if (m.virtualPrinter) add('moment', 'digital', 'Imprimante virtuelle installée (à l’aise avec les outils)', 3);
  if (m.statut === 'Partenaire' && m.dons12m === 0) add('moment', 'reactivation', 'Partenaire sans don sur 12 mois : Exp-Easy relancerait les dons', 8);

  // D. Penalties.
  if (m.satisfaction === 'negative') add('penalite', 'unhappy', 'Satisfaction négative', -20);
  if (m.invoicesOverdue > 0 || m.maxReminders >= 2)
    add('penalite', 'billing', m.invoicesOverdue > 0 ? `${m.invoicesOverdue} facture(s) en retard` : `${m.maxReminders} relances de facture`, -15);
  if (m.statut === 'Donatrice' && (lastDon === null || lastDon > 365)) add('penalite', 'churn', 'Aucun don depuis plus d’un an', -10);

  const score = Math.max(0, Math.min(100, Math.round(c.reduce((s, x) => s + x.points, 0))));
  const excludedReason =
    m.statut === 'Vendue' ? 'Pharmacie vendue : plus cliente' : m.followUp === 'client' ? 'Déjà client Exp-Easy' : m.followUp === 'pas_interesse' ? 'Pas intéressé par Exp-Easy' : null;
  const tier: CrossSellResult['tier'] = excludedReason ? 'exclu' : score >= 55 ? 'prioritaire' : score >= 30 ? 'a_travailler' : 'plus_tard';
  return { score, tier, excluded: !!excludedReason, excludedReason, contributions: c.sort((a, b) => b.points - a.points), angle: pitchAngle(c) };
}

/** The strongest reason, turned into a call opener. */
function pitchAngle(c: CrossSellContribution[]): string {
  const has = (k: string) => c.some((x) => x.key === k && x.points > 0);
  if (has('new_owner')) return 'Repreneur : partir sur un suivi des périmés moderne dès le départ.';
  if (has('rush')) return 'Votre inventaire des périmés se fait en rush avant la clôture : une semaine au lieu d’un mois.';
  if (has('reactivation')) return 'Repérer les produits à date courte chaque mois… et les donner à temps.';
  if (has('volume') || has('ratio')) return 'Vous donnez beaucoup : anticiper les dates réduit les pertes (≈ 2 600 €/an en moyenne).';
  if (has('team')) return 'Toute l’équipe sur la même liste de périmés, sur smartphone ou douchette.';
  return 'Remplacer le cahier des périmés par une application simple (10 jours d’essai).';
}
