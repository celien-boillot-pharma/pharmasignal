import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, GitMerge, Plus, UserCheck, X } from 'lucide-react';
import { useState } from 'react';
import { Tabs } from '@/components/primitives';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import { cn, fmtDateTime } from '@/lib/utils';

interface Match {
  id: string;
  source: string;
  externalLabel: string;
  externalData: Record<string, string | null>;
  method: string;
  confidence: number;
  status: 'pending' | 'accepted' | 'rejected' | 'new_org';
  decidedAt: string | null;
  candidate: { id: string; name: string; addressLine: string | null; postalCode: string | null; city: string | null; finessEt: string | null; siret: string | null; phone: string | null } | null;
}

const METHOD: Record<string, string> = {
  finess: 'FINESS exact',
  siret: 'SIRET exact',
  siren_cp: 'SIREN + code postal',
  phone: 'Téléphone',
  domain: 'Domaine email / site',
  fuzzy: 'Nom + adresse (flou)',
};

export function IdentityReviewPage() {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<Match['status']>('pending');
  const q = useQuery({ queryKey: ['identity', status], queryFn: () => api<{ counts: { pending: number; decided: number }; rows: Match[] }>('/api/identity/matches', { query: { status } }) });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'accepted' | 'rejected' | 'new_org' }) => api(`/api/identity/matches/${id}/decide`, { method: 'POST', body: { decision } }),
    onSuccess: (_r, v) => {
      toast({ accepted: 'Rapprochement accepté.', rejected: 'Rapprochement rejeté.', new_org: 'Marqué comme nouvelle officine.' }[v.decision]);
      qc.invalidateQueries({ queryKey: ['identity'] });
      qc.invalidateQueries({ queryKey: ['nav-counts'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });

  return (
    <>
      <PageHeader
        title="Revue d’identité"
        subtitle="Rapprochements à faible confiance entre une donnée externe et une officine du référentiel. Tant qu’ils ne sont pas validés, les signaux associés ne comptent pas dans le score."
      />
      <Tabs
        className="mb-4"
        value={status}
        onChange={setStatus}
        tabs={[
          { value: 'pending', label: 'À revoir', count: q.data?.counts.pending },
          { value: 'accepted', label: 'Acceptés' },
          { value: 'rejected', label: 'Rejetés' },
          { value: 'new_org', label: 'Nouvelles officines' },
        ]}
      />
      {q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data ? (
        <Skeleton className="h-80" />
      ) : q.data.rows.length === 0 ? (
        <Card><EmptyState title={status === 'pending' ? 'File de revue vide' : 'Rien ici'} icon={<UserCheck size={20} />}>{status === 'pending' && 'Tous les rapprochements ont été traités.'}</EmptyState></Card>
      ) : (
        <div className="space-y-3">
          {q.data.rows.map((m) => (
            <Card key={m.id}>
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
                <Badge>{m.source}</Badge>
                <span className="text-muted">Méthode : {METHOD[m.method] ?? m.method}</span>
                <Tooltip content="En dessous de 80 %, un humain doit valider (ADR 0002).">
                  <Badge tone={m.confidence >= 0.75 ? 'warm' : 'hot'}>confiance {Math.round(m.confidence * 100)} %</Badge>
                </Tooltip>
                {m.decidedAt && <span className="ml-auto text-muted">Traité {fmtDateTime(m.decidedAt)}</span>}
              </div>
              <div className="grid items-stretch gap-3 p-4 md:grid-cols-[1fr_auto_1fr]">
                <div className="rounded-md border border-border bg-panel-2 p-3 text-[13px]">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Donnée externe</p>
                  <p className="mt-1 font-semibold">{m.externalLabel}</p>
                  <p className="text-muted">{m.externalData.address}, {m.externalData.postalCode} {m.externalData.city}</p>
                  {m.externalData.phone && <p className="text-muted">{m.externalData.phone}</p>}
                  {m.externalData.email && <p className="text-muted">{m.externalData.email}</p>}
                </div>
                <div className="hidden items-center text-muted md:flex"><ArrowRight size={18} /></div>
                <div className="rounded-md border border-border p-3 text-[13px]">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-muted">Officine candidate</p>
                  {m.candidate ? (
                    <>
                      <p className="mt-1"><OrgLink id={m.candidate.id} name={m.candidate.name} /></p>
                      <p className={cn('text-muted', m.candidate.postalCode === m.externalData.postalCode && 'text-brand')}>{m.candidate.addressLine}, {m.candidate.postalCode} {m.candidate.city}</p>
                      <p className={cn('text-muted', m.candidate.phone && m.candidate.phone === m.externalData.phone && 'text-brand')}>{m.candidate.phone}</p>
                      <p className="text-[11px] text-muted">FINESS {m.candidate.finessEt} · SIRET {m.candidate.siret}</p>
                    </>
                  ) : (
                    <p className="mt-1 text-muted">Aucune candidate</p>
                  )}
                </div>
              </div>
              {editor && m.status === 'pending' && (
                <div className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-2.5">
                  <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: m.id, decision: 'new_org' })}><Plus size={13} /> C’est une autre officine</Button>
                  <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: m.id, decision: 'rejected' })}><X size={13} /> Rejeter</Button>
                  <Button size="sm" variant="primary" onClick={() => decide.mutate({ id: m.id, decision: 'accepted' })}><Check size={13} /> Accepter le rapprochement</Button>
                </div>
              )}
            </Card>
          ))}
          <p className="flex items-center gap-1.5 text-xs text-muted"><GitMerge size={13} /> La fusion de doublons d’officines (avec historique) arrive avec le branchement du référentiel FINESS.</p>
        </div>
      )}
    </>
  );
}
