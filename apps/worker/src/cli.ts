/**
 * Admin CLI — `pnpm cli <command>`.
 * The pg-boss scheduler (4 h cycle, connectors) arrives in phase 2; these commands are what its jobs will call.
 */
import { sql } from 'drizzle-orm';
import { autoResolvePendingMatches, checkContactEmails, createDb, pendingMatchCount, recomputeScores, refreshPartnerProximity, scores, syncCrossSell, syncGroupements } from '@pg/db';

const COMMANDS: Record<string, string> = {
  'score:recompute': 'Recalcule le score de toutes les officines avec la configuration active.',
  'score:snapshot': 'Écrit l’instantané quotidien des scores dans score_history.',
  'emails:check': 'Vérifie gratuitement les emails des contacts (syntaxe, domaine capable de recevoir du courrier, bounces).',
  'identity:auto': 'Rattache automatiquement la revue d’identité (emails connus, domaines propres à une officine), puis recalcule les scores.',
  'network:refresh': 'Recalcule les partenaires à proximité (et leurs signaux), puis les scores. Tourne aussi à chaque cycle de synchro.',
  'clients:sync': 'Relit Airtable (lecture seule) : cross-sell Exp-Easy puis santé des groupements (≈ 2 min).',
  help: 'Affiche cette aide.',
};

const [command = 'help'] = process.argv.slice(2);
const { db, pool } = createDb();
try {
  switch (command) {
    case 'score:recompute': {
      const t0 = Date.now();
      const n = await recomputeScores(db);
      console.log(`${n} officines recalculées en ${Date.now() - t0} ms.`);
      break;
    }
    case 'score:snapshot': {
      const res = await db.execute(sql`
        insert into score_history (organization_id, day, fit, intent, total, temperature, config_version)
        select organization_id, current_date, fit, intent, total, temperature, config_version from ${scores}
        on conflict (organization_id, day) do update set fit = excluded.fit, intent = excluded.intent,
          total = excluded.total, temperature = excluded.temperature, config_version = excluded.config_version`);
      console.log(`Instantané écrit (${res.rowCount ?? 0} lignes).`);
      break;
    }
    case 'emails:check': {
      const r = await checkContactEmails(db);
      console.log(`${r.domainsChecked} domaine(s) vérifié(s), ${r.deadDomains} sans messagerie, ${r.invalid} email(s) marqué(s) invalide(s).`);
      break;
    }
    case 'identity:auto': {
      const r = await autoResolvePendingMatches(db);
      if (r.orgIds.length) await recomputeScores(db);
      console.log(`${r.checked} en attente examinés : ${r.byEmail} rattachés par email connu, ${r.byDomain} par domaine. Restent ${await pendingMatchCount(db)} à revoir.`);
      break;
    }
    case 'network:refresh': {
      const t0 = Date.now();
      const r = await refreshPartnerProximity(db);
      const n = await recomputeScores(db);
      console.log(`${r.partners} partenaires · ${r.pharmaciesWithPartners} officines avec au moins un partenaire à moins de ${r.radiusKm} km · ${r.newPartners} nouveau(x) partenaire(s)${r.bulkImport ? ' (import massif : photo sans signal)' : ''} · ${r.signalsCreated} signal(aux) créé(s) · ${n} scores recalculés en ${Date.now() - t0} ms.`);
      break;
    }
    case 'clients:sync': {
      const key = process.env.MASTER_KEY;
      if (!key) throw new Error('MASTER_KEY manquant.');
      const x = await syncCrossSell(db, key);
      console.log(`Cross-sell : ${x.clients} clients, ${x.prioritaires} prioritaires.`);
      const g = await syncGroupements(db, key);
      console.log(`Groupements : ${g.groupements} lus · ${g.action} action commerciale · ${g.aSurveiller} à surveiller · ${g.sain} sains.`);
      break;
    }
    default:
      console.log('Commandes disponibles :');
      for (const [k, v] of Object.entries(COMMANDS)) console.log(`  pnpm cli ${k.padEnd(16)} ${v}`);
  }
} finally {
  await pool.end();
}
