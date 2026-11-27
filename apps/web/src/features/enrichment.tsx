import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, Loader2, RefreshCw, Sparkles, Wand2 } from 'lucide-react';
import type { EnrichmentFact, EnrichmentHook } from '@pg/shared';
import { Switch } from '@/components/primitives';
import { Badge, Button, Card, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { api } from '@/lib/api';
import { fmtAgo } from '@/lib/utils';

export interface EnrichmentRow {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'skipped_budget';
  trigger: 'manual' | 'scenario';
  facts: EnrichmentFact[];
  hook: EnrichmentHook | null;
  website: string | null;
  droppedUnsourced: number;
  costUsd: number;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface EnrichmentUsage {
  configured: boolean;
  researchModel: string;
  writingModel: string;
  budgetEur: number;
  spentEur: number;
  doneThisMonth: number;
  avgEur: number | null;
}

const KIND_LABEL: Record<EnrichmentFact['kind'], string> = {
  presse: 'Presse',
  site: 'Site',
  groupement: 'Groupement',
  reprise: 'Reprise',
  travaux: 'Travaux',
  recrutement: 'Recrutement',
  avis: 'Avis',
  engagement: 'Engagement',
  autre: 'Autre',
};
const pending = (s?: EnrichmentRow['status']) => s === 'queued' || s === 'running';

export function useEnrichOrg() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (v: { orgId: string; force?: boolean }) => api<{ id: string; reused: boolean }>(`/api/organizations/${v.orgId}/enrich`, { method: 'POST', body: { force: !!v.force } }),
    onSuccess: (r, v) => {
      toast(r.reused ? 'Résultat récent réutilisé (cache), ou enrichissement déjà en cours.' : 'Enrichissement lancé : résultat dans quelques secondes.');
      qc.invalidateQueries({ queryKey: ['enrichment', v.orgId] });
      qc.invalidateQueries({ queryKey: ['batch'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
}

/** Fiche officine: sourced facts + accroche, with keep/discard per fact. */
export function EnrichmentCard({ orgId }: { orgId: string }) {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['enrichment', orgId],
    queryFn: () => api<{ enrichment: EnrichmentRow | null; usage: EnrichmentUsage }>(`/api/organizations/${orgId}/enrichment`),
    refetchInterval: (query) => (pending(query.state.data?.enrichment?.status) ? 3000 : false),
  });
  const enrich = useEnrichOrg();
  const e = q.data?.enrichment ?? null;
  const usage = q.data?.usage;
  const toggle = useMutation({
    mutationFn: (v: { factId: string; kept: boolean }) => api(`/api/enrichments/${e!.id}/facts/${v.factId}`, { method: 'PATCH', body: { kept: v.kept } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['enrichment', orgId] }),
  });
  const regen = useMutation({
    mutationFn: () => api<{ applied: number }>(`/api/enrichments/${e!.id}/hook`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(`Accroche réécrite${r.applied ? ` et appliquée à ${r.applied} envoi(s) à valider` : ''}.`);
      qc.invalidateQueries({ queryKey: ['enrichment', orgId] });
    },
    onError: (err) => toast(err.message, 'error'),
  });

  return (
    <Card
      title={<span className="flex items-center gap-2"><Sparkles size={14} className="text-brand" /> Enrichissement Claude</span>}
      action={
        editor && usage?.configured ? (
          <Button size="sm" variant={e ? 'ghost' : 'primary'} disabled={enrich.isPending || pending(e?.status)} onClick={() => enrich.mutate({ orgId, force: !!e })}>
            {pending(e?.status) ? <Loader2 size={13} className="animate-spin" /> : e ? <RefreshCw size={13} /> : <Wand2 size={13} />}
            {pending(e?.status) ? 'En cours…' : e ? 'Relancer' : 'Enrichir'}
          </Button>
        ) : null
      }
    >
      <div className="space-y-3 p-4 text-[13px]">
        {!usage ? null : !e && !usage.configured ? (
          <p className="text-muted">
            Pour chercher des faits publics sourcés et rédiger l’accroche, ajoutez la clé API Anthropic dans{' '}
            <Link to="/connecteurs" className="text-brand hover:underline">Connecteurs → Claude</Link>.
          </p>
        ) : !e ? (
          <p className="text-muted">Pas encore enrichie. Claude cherche des faits publics récents (presse, site, groupement…), chacun avec sa source, puis rédige l’accroche. Coût moyen : quelques centimes.</p>
        ) : pending(e.status) ? (
          <p className="flex items-center gap-2 text-muted"><Loader2 size={14} className="animate-spin" /> Recherche en cours…</p>
        ) : (
          <>
            {e.error && <p className={e.status === 'done' ? 'text-muted' : 'text-danger'}>{e.error}</p>}
            {e.facts.length > 0 && (
              <ul className="space-y-2">
                {e.facts.map((f) => (
                  <li key={f.id} className={`flex items-start gap-3 rounded-md border border-border p-2 ${f.kept ? '' : 'opacity-60'}`}>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="brand">{KIND_LABEL[f.kind]}</Badge>
                        <Tooltip content="Certitude que le fait concerne bien cette officine">
                          <span><Badge tone={f.confidence >= 0.8 ? 'brand' : 'warm'}>{Math.round(f.confidence * 100)} %</Badge></span>
                        </Tooltip>
                      </div>
                      <p className="mt-1">{f.text}</p>
                      <a href={f.url} target="_blank" rel="noreferrer noopener" className="inline-flex max-w-full items-center gap-1 truncate text-[11px] text-brand hover:underline">
                        {f.sourceTitle ?? f.url} <ExternalLink size={10} />
                      </a>
                    </div>
                    {editor && <Switch checked={f.kept} onChange={(v) => toggle.mutate({ factId: f.id, kept: v })} label={f.kept ? 'Écarter ce fait' : 'Garder ce fait'} />}
                  </li>
                ))}
              </ul>
            )}
            {e.hook && (
              <div className="space-y-1 rounded-md bg-panel-2 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">Accroche proposée</p>
                <p className="font-medium">{e.hook.icebreaker}</p>
                <p>{e.hook.accroche}</p>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
              <span>
                {e.finishedAt ? `${fmtAgo(e.finishedAt)} · ` : ''}
                {(e.costUsd * 0.92).toFixed(3)} €{e.droppedUnsourced ? ` · ${e.droppedUnsourced} fait(s) sans source écarté(s)` : ''}
                {e.trigger === 'scenario' ? ' · lancé par un scénario' : ''}
              </span>
              {editor && e.status === 'done' && e.facts.some((f) => f.kept) && (
                <Button size="sm" variant="ghost" disabled={regen.isPending} onClick={() => regen.mutate()}>
                  <Wand2 size={13} /> {regen.isPending ? 'Rédaction…' : 'Réécrire l’accroche'}
                </Button>
              )}
            </div>
          </>
        )}
        {usage?.configured && (
          <p className="border-t border-border pt-2 text-[11px] text-muted">
            Budget du mois : {usage.spentEur.toFixed(2)} € / {usage.budgetEur} €{usage.avgEur !== null ? ` · ${usage.avgEur.toFixed(3)} € par officine en moyenne` : ''}
          </p>
        )}
      </div>
    </Card>
  );
}
