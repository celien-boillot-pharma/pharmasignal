/**
 * Demo seed — 100 % FICTITIOUS data (names, FINESS, emails on the reserved `.test` TLD).
 * Never run against production. Idempotent: wipes demo tables first (refuses if NODE_ENV=production).
 */
import { hash } from '@node-rs/argon2';
import { sql } from 'drizzle-orm';
import {
  CONNECTOR_CATALOG,
  DEFAULT_SCORING_CONFIG,
  PLAYBOOKS,
  computeScore,
  type OrganizationInput,
  type ScoringConfig,
  type SignalInput,
} from '@pg/shared';
import {
  auditLog,
  connectors,
  contacts,
  createDb,
  identityMatches,
  lists,
  refreshList,
  suppressionRules,
  organizations,
  scoreHistory,
  scores,
  scoringConfigs,
  sessions,
  signals,
  suppressionEntries,
  suppressionLists,
  users,
} from '../src/index.js';

if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production database.');

// Deterministic PRNG (mulberry32) so the demo is reproducible.
let state = 20261125;
const rand = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
const int = (min: number, max: number): number => min + Math.floor(rand() * (max - min + 1));
const chance = (p: number): boolean => rand() < p;

const CITIES = [
  ['Lyon', '69', '69001', 45.764, 4.8357, 'Auvergne-Rhône-Alpes'],
  ['Villeurbanne', '69', '69100', 45.7719, 4.8902, 'Auvergne-Rhône-Alpes'],
  ['Bourg-en-Bresse', '01', '01000', 46.2052, 5.2255, 'Auvergne-Rhône-Alpes'],
  ['Grenoble', '38', '38000', 45.1885, 5.7245, 'Auvergne-Rhône-Alpes'],
  ['Bordeaux', '33', '33000', 44.8378, -0.5792, 'Nouvelle-Aquitaine'],
  ['Mérignac', '33', '33700', 44.8386, -0.6436, 'Nouvelle-Aquitaine'],
  ['Marseille', '13', '13001', 43.2965, 5.3698, "Provence-Alpes-Côte d'Azur"],
  ['Aix-en-Provence', '13', '13100', 43.5297, 5.4474, "Provence-Alpes-Côte d'Azur"],
  ['Nice', '06', '06000', 43.7102, 7.262, "Provence-Alpes-Côte d'Azur"],
  ['Lille', '59', '59000', 50.6292, 3.0573, 'Hauts-de-France'],
  ['Roubaix', '59', '59100', 50.6942, 3.1746, 'Hauts-de-France'],
  ['Amiens', '80', '80000', 49.894, 2.2958, 'Hauts-de-France'],
  ['Paris', '75', '75011', 48.8566, 2.3522, 'Île-de-France'],
  ['Boulogne-Billancourt', '92', '92100', 48.8397, 2.2399, 'Île-de-France'],
  ['Versailles', '78', '78000', 48.8049, 2.1204, 'Île-de-France'],
  ['Nantes', '44', '44000', 47.2184, -1.5536, 'Pays de la Loire'],
  ['Angers', '49', '49000', 47.4784, -0.5632, 'Pays de la Loire'],
  ['Rennes', '35', '35000', 48.1173, -1.6778, 'Bretagne'],
  ['Brest', '29', '29200', 48.3904, -4.4861, 'Bretagne'],
  ['Toulouse', '31', '31000', 43.6047, 1.4442, 'Occitanie'],
  ['Montpellier', '34', '34000', 43.6108, 3.8767, 'Occitanie'],
  ['Strasbourg', '67', '67000', 48.5734, 7.7521, 'Grand Est'],
  ['Reims', '51', '51100', 49.2583, 4.0317, 'Grand Est'],
  ['Dijon', '21', '21000', 47.322, 5.0415, 'Bourgogne-Franche-Comté'],
  ['Tours', '37', '37000', 47.3941, 0.6848, 'Centre-Val de Loire'],
  ['Rouen', '76', '76000', 49.4432, 1.0999, 'Normandie'],
  ['Caen', '14', '14000', 49.1829, -0.3707, 'Normandie'],
  ['Clermont-Ferrand', '63', '63000', 45.7772, 3.087, 'Auvergne-Rhône-Alpes'],
] as const;

const NAME_PARTS = ['du Centre', 'de la Gare', 'des Tilleuls', 'du Marché', 'des Halles', 'Saint-Jean', 'de l’Église',
  'du Parc', 'des Lilas', 'de la Mairie', 'du Port', 'des Arcades', 'du Soleil', 'de la Place', 'des Remparts',
  'du Lac', 'des Écoles', 'Pasteur', 'Victor Hugo', 'de la République', 'des Acacias', 'du Rond-Point', 'Saint-Michel',
  'des Vignes', 'du Moulin', 'de la Fontaine', 'Nouvelle', 'Centrale', 'des Platanes', 'du Pont'];
const PREFIX = ['Pharmacie', 'Pharmacie', 'Pharmacie', 'Grande Pharmacie', 'Pharmacie Principale'];
const FIRST = ['Camille', 'Julien', 'Claire', 'Thomas', 'Sophie', 'Nicolas', 'Émilie', 'Antoine', 'Laura', 'Mathieu',
  'Pauline', 'Hugo', 'Céline', 'Romain', 'Marie', 'Alexandre', 'Anaïs', 'Benoît', 'Lucie', 'Vincent'];
const LAST = ['Martin', 'Bernard', 'Dubois', 'Thomas', 'Robert', 'Richard', 'Petit', 'Durand', 'Leroy', 'Moreau',
  'Simon', 'Laurent', 'Lefebvre', 'Michel', 'Garcia', 'David', 'Bertrand', 'Roux', 'Vincent', 'Fournier'];
const FAKE_GROUPEMENTS = ['Groupement Alpha', 'Groupement Bêta', 'Réseau Gamma', 'Union Delta', 'Coop Epsilon'];
const FISCAL_ENDS = ['12-31', '12-31', '12-31', '09-30', '06-30', '03-31', '01-31', '02-28', '10-31'];

const SIGNAL_WEIGHTS: Array<[string, number, number]> = [
  // [typeKey, probability per org, max age in days]
  ['email_open', 0.35, 30],
  ['email_click', 0.15, 30],
  ['key_page_visit', 0.08, 20],
  ['deep_session', 0.06, 20],
  ['simulator_started', 0.04, 30],
  ['simulator_completed', 0.025, 25],
  ['contact_form', 0.01, 20],
  ['positive_reply', 0.015, 15],
  ['ownership_change_bodacc', 0.03, 120],
  ['ownership_change_rpps', 0.025, 120],
  ['linkedin_new_owner', 0.02, 120],
  ['pharmacy_opening', 0.015, 150],
  ['pharmacy_transfer', 0.015, 150],
  ['linkedin_relevant_post', 0.05, 60],
  ['linkedin_engagement', 0.06, 40],
  ['linkedin_profile_visit', 0.05, 30],
  ['utm_groupement_click', 0.03, 30],
  ['job_offer', 0.08, 60],
  ['not_interested', 0.05, 300],
  ['contact_fatigue', 0.08, 30],
  ['email_bounce', 0.02, 200],
  ['receivership', 0.006, 300],
];

const SIGNAL_SOURCES: Record<string, { source: string; excerpt: string }> = {
  email_open: { source: 'lemlist', excerpt: 'Ouverture de l’email « Vos invendus ont de la valeur »' },
  email_click: { source: 'brevo', excerpt: 'Clic sur le lien du simulateur (séquence de relance)' },
  key_page_visit: { source: 'hubspot', excerpt: 'Visite de /comment-ca-marche' },
  deep_session: { source: 'hubspot', excerpt: '4 pages vues dans la session' },
  simulator_started: { source: 'hubspot', excerpt: 'Simulateur commencé (étape 2/4)' },
  simulator_completed: { source: 'hubspot', excerpt: 'Simulateur terminé : montant simulé 4 200 €' },
  contact_form: { source: 'hubspot', excerpt: 'Formulaire « Être rappelé »' },
  positive_reply: { source: 'lemlist', excerpt: 'Réponse : « Pouvez-vous m’en dire plus ? »' },
  ownership_change_bodacc: { source: 'bodacc', excerpt: 'Annonce BODACC A — vente de fonds de commerce de pharmacie' },
  ownership_change_rpps: { source: 'rpps', excerpt: 'Nouveau titulaire rattaché au FINESS de l’officine' },
  linkedin_new_owner: { source: 'lemlist_watchlist', excerpt: 'Nouveau poste : Pharmacien titulaire' },
  pharmacy_opening: { source: 'finess', excerpt: 'Nouvel établissement catégorie 620 dans l’extraction FINESS' },
  pharmacy_transfer: { source: 'finess', excerpt: 'Adresse modifiée entre deux extractions FINESS' },
  linkedin_relevant_post: { source: 'lemlist_watchlist', excerpt: 'Post sur le gaspillage des produits invendus' },
  linkedin_engagement: { source: 'lemlist_watchlist', excerpt: 'A commenté un post Pharmagreen' },
  linkedin_profile_visit: { source: 'lemlist_watchlist', excerpt: 'A visité le profil d’un growth Pharmagreen' },
  utm_groupement_click: { source: 'hubspot', excerpt: 'Clic utm_campaign=groupement-alpha' },
  job_offer: { source: 'france_travail', excerpt: 'Offre : préparateur en pharmacie (CDI)' },
  not_interested: { source: 'lemlist', excerpt: 'Réponse : « Pas intéressé pour le moment »' },
  contact_fatigue: { source: 'internal', excerpt: 'Séquence terminée sans réponse il y a peu' },
  email_bounce: { source: 'lemlist', excerpt: 'Hard bounce' },
  receivership: { source: 'bodacc', excerpt: 'Jugement d’ouverture d’une procédure de redressement judiciaire' },
};

const SUPPRESSION_LISTS = [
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

const AIRTABLE_DEFAULT_CONFIG = {
  // « PROSPECTION – Blacklist officines » (read-only). IDs are not secrets; the token is entered in the UI.
  baseId: 'app5fH0NwiVEaRran',
  tableId: 'tbl7DvsOR9NmRh5Nb',
  finessField: 'FINESS géographique',
  siretField: 'SIREN',
  statusField: 'Statut',
  activeStatuses: ['Exclue', 'À vérifier'],
  motifField: 'Motif principal',
  motifs: [],
  defaultListKey: 'manuel',
};

async function main(): Promise<void> {
  const { db, pool } = createDb();
  const now = new Date();
  const dayMs = 86_400_000;

  await db.execute(sql`truncate table score_history, scores, signals, suppression_entries, suppression_rules,
    suppression_lists, contacts, field_provenance, list_memberships, identity_matches, push_items, push_batches, lists, organizations,
    scoring_configs, sessions, audit_log, connectors, credentials, system_state, sync_runs, users restart identity cascade`);

  // Admin user — random password printed once.
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@pharmagreen.local';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  if (!adminPassword || adminPassword.length < 12) throw new Error('SEED_ADMIN_PASSWORD missing or too short in .env (run `pnpm setup`).');
  const [admin] = await db
    .insert(users)
    .values({ email: adminEmail, name: 'Admin', role: 'admin', passwordHash: await hash(adminPassword, { algorithm: 2 }) })
    .returning();

  const config: ScoringConfig = {
    ...DEFAULT_SCORING_CONFIG,
    fit: {
      ...DEFAULT_SCORING_CONFIG.fit,
      partnerGroupements: FAKE_GROUPEMENTS.slice(0, 3),
      coveredDepartments: ['69', '01', '38', '33', '75', '92', '78', '44', '35', '31', '13'],
    },
  };
  await db.insert(scoringConfigs).values({ version: 1, config, active: true, note: 'Configuration initiale (CLAUDE.md §7)', createdBy: admin?.id, activatedAt: now });

  await db.insert(suppressionLists).values(SUPPRESSION_LISTS.map((l) => ({ ...l })));
  await db.insert(connectors).values(
    CONNECTOR_CATALOG.map((c) => ({
      key: c.key,
      label: c.label,
      kind: 'builtin' as const,
      scheduleCron: c.defaultCron,
      mode: c.availability === 'available' ? ('live' as const) : ('mock' as const),
      enabled: false,
      config: c.key === 'airtable' ? AIRTABLE_DEFAULT_CONFIG : {},
    })),
  );

  // Organizations
  const N = 600;
  const orgRows = Array.from({ length: N }, (_, i) => {
    const [city, dept, cp, lat, lng, region] = pick(CITIES);
    const name = `${pick(PREFIX)} ${pick(NAME_PARTS)}`;
    const closed = chance(0.015);
    const revenueKnown = chance(0.55);
    return {
      name,
      legalName: `SELARL ${name.toUpperCase()}`,
      normalizedName: name.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/pharmacie|grande|principale/g, '').trim(),
      finessEt: `${dept.padStart(2, '0')}9${String(100000 + i).slice(-6)}`,
      siret: `9${String(10000000 + i * 37).padStart(8, '0')}00017`,
      siren: `9${String(10000000 + i * 37).padStart(8, '0')}`,
      nafCode: '47.73Z',
      nafVersion: 'NAF2008',
      addressLine: `${int(1, 120)} rue ${pick(NAME_PARTS).replace(/^(du|de la|des|de l’) /, '')}`,
      postalCode: cp,
      city,
      department: dept,
      region,
      lat: lat + (rand() - 0.5) * 0.08,
      lng: lng + (rand() - 0.5) * 0.08,
      phone: `+33${int(1, 5)}${String(int(10000000, 99999999))}`,
      groupement: chance(0.35) ? pick(FAKE_GROUPEMENTS) : null,
      status: closed ? ('closed' as const) : ('active' as const),
      fiscalYearEnd: chance(0.7) ? pick(FISCAL_ENDS) : null,
      lastRevenue: revenueKnown ? int(4, 60) * 100_000 : null,
      revenueYear: revenueKnown ? 2025 : null,
      pharmacistCount: chance(0.85) ? pick([1, 1, 2, 2, 2, 3, 4]) : null,
      customerStatus: chance(0.12) ? ('client' as const) : chance(0.04) ? ('ex_client' as const) : ('prospect' as const),
      dataQualityScore: int(35, 100),
      isDemo: true,
    };
  });
  const orgs = await db.insert(organizations).values(orgRows).returning();

  // Contacts (titulaire + sometimes an adjoint)
  const contactRows = orgs.flatMap((o) => {
    const mk = (role: 'titulaire' | 'adjoint') => {
      const first = pick(FIRST);
      const last = pick(LAST);
      const slug = `${first}.${last}`.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
      const emailStatus = pick(['valid', 'valid', 'valid', 'risky', 'unknown', 'invalid'] as const);
      return {
        organizationId: o.id,
        firstName: first,
        lastName: last,
        role,
        rpps: `1${String(int(1000000000, 9999999999))}`,
        email: chance(0.85) ? `${slug}@pharmacie-${o.id.slice(0, 6)}.test` : null,
        emailStatus,
        phone: chance(0.4) ? `+336${String(int(10000000, 99999999))}` : null,
        linkedinUrl: chance(0.45) ? `https://www.linkedin.com/in/exemple-${slug}-${o.id.slice(0, 4)}` : null,
        isDecisionMaker: role === 'titulaire',
        startedRoleAt: new Date(now.getTime() - int(30, 6000) * dayMs).toISOString().slice(0, 10),
      };
    };
    return chance(0.3) ? [mk('titulaire'), mk('adjoint')] : [mk('titulaire')];
  });
  const insertedContacts = await db.insert(contacts).values(contactRows).returning();

  // Signals
  const signalRows: Array<typeof signals.$inferInsert> = [];
  let k = 0;
  for (const o of orgs) {
    for (const [typeKey, p, maxAge] of SIGNAL_WEIGHTS) {
      const n = chance(p) ? (typeKey === 'email_open' ? int(1, 4) : 1) : 0;
      for (let j = 0; j < n; j++) {
        const src = SIGNAL_SOURCES[typeKey] ?? { source: 'internal', excerpt: '' };
        const ageDays = rand() * maxAge;
        signalRows.push({
          organizationId: o.id,
          signalTypeKey: typeKey,
          occurredAt: new Date(now.getTime() - ageDays * dayMs),
          detectedAt: new Date(now.getTime() - Math.max(0, ageDays - rand() * 2) * dayMs),
          source: src.source,
          evidence: { excerpt: src.excerpt, ...(src.source === 'bodacc' ? { url: 'https://www.bodacc.fr/' } : {}) },
          confidence: src.source === 'lemlist_watchlist' ? 0.85 : 1,
          dedupKey: `seed:${typeKey}:${o.id}:${k++}`,
        });
      }
    }
  }
  for (let i = 0; i < signalRows.length; i += 1000) await db.insert(signals).values(signalRows.slice(i, i + 1000));

  // Suppression entries consistent with customer status and negative signals
  const supp: Array<typeof suppressionEntries.$inferInsert> = [];
  for (const o of orgs) {
    if (o.customerStatus === 'client') supp.push({ listKey: 'clients_actifs', organizationId: o.id, reason: 'Client actif (HubSpot lifecycle = customer)', source: 'hubspot' });
    if (o.customerStatus === 'ex_client') supp.push({ listKey: 'ex_clients', organizationId: o.id, reason: 'Transaction « Client perdu »', source: 'hubspot', expiresAt: new Date(now.getTime() + 200 * dayMs) });
    if (chance(0.05)) supp.push({ listKey: 'en_cours_commercial', organizationId: o.id, reason: 'Transaction au stade « RDV réalisé »', source: 'hubspot' });
    if (chance(0.04)) supp.push({ listKey: 'pharmacall', organizationId: o.id, reason: 'Portefeuille Pharmacall', source: 'airtable' });
  }
  for (const s of signalRows) {
    if (s.signalTypeKey === 'not_interested') {
      supp.push({ listKey: 'pas_interesse', organizationId: s.organizationId, reason: 'Réponse « pas intéressé »', source: 'lemlist', addedAt: s.occurredAt, expiresAt: new Date((s.occurredAt as Date).getTime() + 180 * dayMs) });
    }
    if (s.signalTypeKey === 'receivership') {
      supp.push({ listKey: 'procedure_collective', organizationId: s.organizationId, reason: 'Redressement judiciaire (BODACC)', source: 'bodacc', addedAt: s.occurredAt });
    }
    if (s.signalTypeKey === 'simulator_completed' || s.signalTypeKey === 'contact_form') {
      supp.push({ listKey: 'inbound_actif', organizationId: s.organizationId, reason: 'Lead inbound (simulateur / formulaire)', source: 'hubspot', addedAt: s.occurredAt, expiresAt: new Date((s.occurredAt as Date).getTime() + 30 * dayMs) });
    }
  }
  if (supp.length) await db.insert(suppressionEntries).values(supp);

  // Scores via the pure engine
  const contactsByOrg = Map.groupBy(insertedContacts, (c) => c.organizationId);
  const signalsByOrg = Map.groupBy(signalRows, (s) => s.organizationId);
  const scoreRows = orgs.map((o) => {
    const target = (contactsByOrg.get(o.id) ?? []).find((c) => c.isDecisionMaker) ?? null;
    const input: OrganizationInput = {
      id: o.id,
      status: o.status,
      lastRevenue: o.lastRevenue,
      pharmacistCount: o.pharmacistCount,
      groupement: o.groupement,
      department: o.department,
      fiscalYearEnd: o.fiscalYearEnd,
      dataQualityScore: o.dataQualityScore,
      targetContact: target
        ? { emailStatus: target.emailStatus, hasLinkedin: !!target.linkedinUrl, hasDirectPhone: !!target.phone }
        : null,
    };
    const sigs: SignalInput[] = (signalsByOrg.get(o.id) ?? []).map((s, i) => ({
      id: `${o.id}:${i}`,
      typeKey: s.signalTypeKey,
      occurredAt: s.occurredAt as Date,
    }));
    const r = computeScore(input, sigs, config, now);
    const top = r.explanation.filter((c) => c.axis === 'intent' && c.counted && c.value > 0).sort((a, b) => b.value - a.value)[0];
    const topSig = top ? (signalsByOrg.get(o.id) ?? []).filter((s) => s.signalTypeKey === top.key).sort((a, b) => (b.occurredAt as Date).getTime() - (a.occurredAt as Date).getTime())[0] : undefined;
    return {
      organizationId: o.id,
      fit: r.fit,
      intent: r.intent,
      intentRaw: r.intentRaw,
      total: r.total,
      temperature: r.temperature,
      excluded: r.excluded,
      hardTriggers: r.hardTriggers,
      explanation: r.explanation,
      topSignalKey: top?.key ?? null,
      topSignalAt: (topSig?.occurredAt as Date | undefined) ?? (top ? now : null),
      configVersion: config.version,
      computedAt: now,
    };
  });
  await db.insert(scores).values(scoreRows);

  // 30 days of fake history for curves
  const hist: Array<typeof scoreHistory.$inferInsert> = [];
  for (const s of scoreRows) {
    for (let d = 30; d >= 1; d -= 1) {
      const drift = Math.round((rand() - 0.6) * 4 * (d / 10));
      const intent = Math.max(0, Math.min(100, s.intent - drift));
      hist.push({ organizationId: s.organizationId, day: new Date(now.getTime() - d * dayMs).toISOString().slice(0, 10), fit: s.fit, intent, total: Math.round(0.4 * s.fit + 0.6 * intent), temperature: s.temperature, configVersion: 1 });
    }
  }
  for (let i = 0; i < hist.length; i += 2000) await db.insert(scoreHistory).values(hist.slice(i, i + 2000));

  // Identity review queue: fictitious external records with low-confidence candidates.
  const sources = ['hubspot', 'airtable', 'lemlist', 'bodacc', 'presse'] as const;
  const methods = [['fuzzy', 0.62], ['fuzzy', 0.71], ['phone', 0.78], ['domain', 0.74], ['siren_cp', 0.79], ['fuzzy', 0.55]] as const;
  const matchRows = Array.from({ length: 28 }, () => {
    const o = pick(orgs);
    const [method, base] = pick(methods);
    const typo = o.name.replace('Pharmacie', pick(['Pharm.', 'PHARMACIE', 'Pharmacie', 'Ph.'])).replace('de la', pick(['de la', 'dela', 'de']));
    return {
      source: pick(sources),
      externalId: `ext_${Math.floor(rand() * 1e8)}`,
      externalLabel: typo,
      externalData: { address: `${int(1, 120)} ${pick(['rue', 'av.', 'bd'])} ${pick(NAME_PARTS)}`, postalCode: o.postalCode, city: o.city, phone: chance(0.5) ? o.phone : null, email: chance(0.4) ? `contact@pharmacie-${o.id.slice(0, 6)}.test` : null },
      candidateOrgId: o.id,
      method,
      confidence: Math.round((base + (rand() - 0.5) * 0.08) * 100) / 100,
    };
  });
  await db.insert(identityMatches).values(matchRows);

  // Example lists from playbooks + one (disabled) suppression rule.
  for (const key of ['new_owners', 'fiscal_year_end', 'openings', 'site_visitors']) {
    const p = PLAYBOOKS.find((x) => x.key === key)!;
    const [list] = await db.insert(lists).values({ name: p.name, description: p.description, definition: p.definition, refresh: 'every_run', ownerId: admin?.id }).returning();
    await refreshList(db, list!.id);
  }
  await db.insert(suppressionRules).values({
    name: 'Procédure collective → exclusion',
    source: 'internal',
    condition: { kind: 'group', id: 'r0', op: 'and', children: [{ kind: 'rule', id: 'r1', field: 'signal', operator: 'within_days', value: { type: 'receivership', days: 365 } }] },
    action: 'add',
    targetListKey: 'procedure_collective',
    enabled: false,
    createdBy: admin?.id,
  });

  await db.insert(auditLog).values({ actorId: admin?.id, action: 'seed', entity: 'database', after: { organizations: N } });
  const counts = scoreRows.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.temperature]: (acc[s.temperature] ?? 0) + 1 }), {});
  console.log(`Seed OK: ${orgs.length} officines, ${insertedContacts.length} contacts, ${signalRows.length} signaux, ${supp.length} entrées de blacklist.`);
  console.log('Températures :', counts);
  console.log(`Compte admin : ${adminEmail} (mot de passe : variable SEED_ADMIN_PASSWORD de votre fichier .env).`);
  void sessions;
  await pool.end();
}

await main();
