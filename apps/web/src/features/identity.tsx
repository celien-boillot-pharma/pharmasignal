import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, GitMerge, Plus, UserCheck, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Tabs } from '@/components/primitives';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Skeleton, Tooltip, useToast } from '@/components/ui';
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
  email: 'Email inconnu',
};

const SIGNAL_LABEL: Record<string, string> = { simulator_completed: 'Simulateur terminé', contact_form: 'Demande de contact', ownership_change_rpps: 'Nouveau titulaire' };

type OrgHit = { id: string; name: string; city: string | null; finessEt: string | null };

/** Search an organization to attach an unmatched record to (email not yet known in the base). */
function OrgPicker({ value, onPick }: { value: OrgHit | null; onPick: (o: OrgHit | null) => void }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const r = useQuery({
    queryKey: ['org-picker', debounced],
    enabled: debounced.length >= 2,
    queryFn: () => api<{ rows: OrgHit[] }>('/api/organizations', { query: { q: debounced, pageSize: '10', sort: 'name', order: 'asc' } }),
  });
  if (value) {
    return (
      <div className="mt-1 flex items-center justify-between gap-2">
        <span><OrgLink id={value.id} name={value.name} /> <span className="text-muted">· {value.city}</span></span>
        <Button size="sm" variant="ghost" onClick={() => onPick(null)}>Changer</Button>
      </div>
    );
  }
  return (
    <div className="mt-1">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher : nom, ville, FINESS, SIRET…" />
      {debounced.length >= 2 && (
        <ul className="mt-1 max-h-48 divide-y divide-border overflow-auto rounded-md border border-border">
          {(r.data?.rows ?? []).map((o) => (
            <li key={o.id}>
              <button type="button" className="w-full px-2.5 py-1.5 text-left hover:bg-panel-2" onClick={() => onPick(o)}>
                {o.name} <span className="text-muted">· {o.city} · {o.finessEt}</span>
              </button>
            </li>
          ))}
          {r.data && r.data.rows.length === 0 && <li className="px-2.5 py-1.5 text-muted">Aucune officine</li>}
        </ul>
      )}
    </div>
  );
}

export function IdentityReviewPage() {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<Match['status']>('pending');
  const [picked, setPicked] = useState<Record<string, OrgHit | null>>({});
  const q = useQuery({ queryKey: ['identity', status], queryFn: () => api<{ counts: { pending: number; decided: number }; rows: Match[] }>('/api/identity/matches', { query: { status } }) });
  const decide = useMutation({
    mutationFn: ({ id, decision, organizationId }: { id: string; decision: 'accepted' | 'rejected' | 'new_org'; organizationId?: string }) =>
      api<{ signalCreated?: boolean }>(`/api/identity/matches/${id}/decide`, { method: 'POST', body: { decision, organizationId } }),
    onSuccess: (r, v) => {
      toast(v.decision === 'accepted' && r.signalCreated ? 'Rattaché : le signal compte maintenant dans le score.' : { accepted: 'Rapprochement accepté.', rejected: 'Rapprochement rejeté.', new_org: 'Marqué comme nouvelle officine.' }[v.decision]);
      qc.invalidateQueries({ queryKey: ['identity'] });
      qc.invalidateQueries({ queryKey: ['nav-counts'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });

  // Keyboard triage (Linear-like): J/K or ↓/↑ to move, A accept, R reject, N « another pharmacy ».
  const [focus, setFocus] = useState(0);
  const rows = useMemo(() => q.data?.rows ?? [], [q.data]);
  useEffect(() => setFocus((f) => Math.min(f, Math.max(0, rows.length - 1))), [rows.length]);
  useEffect(() => {
    if (status !== 'pending' || !editor) return;
    let lastG = 0;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || t.closest('input, textarea, select, [contenteditable], [role=dialog]')) return;
      const m = rows[focus];
      const k = e.key.toLowerCase();
      // « g » starts a navigation shortcut (g a = Administration…): the next key is not a triage action.
      if (k === 'g') {
        lastG = Date.now();
        return;
      }
      if (Date.now() - lastG < 1200) return;
      if (k === 'j' || k === 'arrowdown') setFocus((f) => Math.min(f + 1, rows.length - 1));
      else if (k === 'k' || k === 'arrowup') setFocus((f) => Math.max(f - 1, 0));
      else if (m && k === 'a' && m.candidate) decide.mutate({ id: m.id, decision: 'accepted' });
      else if (m && k === 'r') decide.mutate({ id: m.id, decision: 'rejected' });
      else if (m && k === 'n' && m.candidate) decide.mutate({ id: m.id, decision: 'new_org' });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [status, editor, rows, focus, decide]);
  useEffect(() => {
    document.getElementById(`match-${rows[focus]?.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focus, rows]);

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
          {status === 'pending' && editor && (
            <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
              Clavier : <kbd className="rounded border border-border px-1">J</kbd>/<kbd className="rounded border border-border px-1">K</kbd> naviguer ·
              <kbd className="rounded border border-border px-1">A</kbd> accepter · <kbd className="rounded border border-border px-1">R</kbd> rejeter ·
              <kbd className="rounded border border-border px-1">N</kbd> autre officine
            </p>
          )}
          {q.data.rows.map((m, idx) => (
            <Card key={m.id} className={cn(status === 'pending' && editor && idx === focus && 'ring-2 ring-brand/50')}>
              <span id={`match-${m.id}`} className="block scroll-mt-20" />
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
                  {m.externalData.signal && (() => {
                    const sig = JSON.parse(m.externalData.signal) as { typeKey: string; occurredAt: string };
                    return <p className="text-muted">Signal en attente : <strong>{SIGNAL_LABEL[sig.typeKey] ?? sig.typeKey}</strong> · {fmtDateTime(sig.occurredAt)}</p>;
                  })()}
                  {(m.externalData.address || m.externalData.city) && <p className="text-muted">{m.externalData.address}, {m.externalData.postalCode} {m.externalData.city}</p>}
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
                  ) : editor && m.status === 'pending' ? (
                    <OrgPicker value={picked[m.id] ?? null} onPick={(o) => setPicked({ ...picked, [m.id]: o })} />
                  ) : (
                    <p className="mt-1 text-muted">Aucune candidate</p>
                  )}
                </div>
              </div>
              {editor && m.status === 'pending' && (
                <div className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-2.5">
                  {m.candidate && <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: m.id, decision: 'new_org' })}><Plus size={13} /> C’est une autre officine</Button>}
                  <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: m.id, decision: 'rejected' })}><X size={13} /> Rejeter</Button>
                  {m.candidate ? (
                    <Button size="sm" variant="primary" onClick={() => decide.mutate({ id: m.id, decision: 'accepted' })}><Check size={13} /> Accepter le rapprochement</Button>
                  ) : (
                    <Button size="sm" variant="primary" disabled={!picked[m.id]} onClick={() => decide.mutate({ id: m.id, decision: 'accepted', organizationId: picked[m.id]!.id })}><Check size={13} /> Rattacher à cette officine</Button>
                  )}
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
