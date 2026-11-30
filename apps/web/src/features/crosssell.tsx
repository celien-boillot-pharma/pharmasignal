import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Download, Lock, Mail, Phone, RefreshCw, Search, Sparkles } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { OrgLink } from '@/features/organizations';
import { useDebounced } from '@/features/lists';
import { api } from '@/lib/api';
import { cn, fmtAgo, fmtEur } from '@/lib/utils';

/**
 * Cross-sell « Exp-Easy » (ADR 0015) — mission Laurent. OUR CLIENTS ONLY, read from Airtable (never written to).
 * Score = douleur « périmés » + relation + bon moment − pénalités, every point explained.
 */

type Tier = 'prioritaire' | 'a_travailler' | 'plus_tard' | 'exclu';
type FollowUp = 'a_appeler' | 'appele' | 'rdv' | 'essai' | 'client' | 'pas_interesse';
interface Row {
  id: string;
  organizationId: string | null;
  name: string;
  city: string | null;
  department: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  score: number;
  tier: Tier;
  angle: string | null;
  explanation: Array<{ family: string; key: string; label: string; points: number }>;
  metrics: { statut: string | null; value12m: number; products12m: number; dons12m: number; lastDonAt: string | null };
  followUp: FollowUp | null;
  followUpNote: string | null;
  followUpAt: string | null;
  followUpByName: string | null;
}

const TIERS: Record<Tier, { label: string; tone: 'hot' | 'warm' | 'neutral' | 'danger' }> = {
  prioritaire: { label: 'Prioritaire', tone: 'hot' },
  a_travailler: { label: 'À travailler', tone: 'warm' },
  plus_tard: { label: 'Plus tard', tone: 'neutral' },
  exclu: { label: 'Exclu', tone: 'neutral' },
};
const FOLLOW_UPS: Array<[FollowUp, string]> = [
  ['a_appeler', 'À appeler'],
  ['appele', 'Appelé'],
  ['rdv', 'RDV pris'],
  ['essai', 'Essai en cours'],
  ['client', 'Client Exp-Easy'],
  ['pas_interesse', 'Pas intéressé'],
];
const FAMILY: Record<string, string> = { douleur: 'Douleur « périmés »', relation: 'Relation', moment: 'Bon moment', penalite: 'Pénalités' };

export function CrossSellPage() {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [tier, setTier] = useState<Tier | ''>('');
  const [follow, setFollow] = useState<string>('');
  const [open, setOpen] = useState<string | null>(null);
  const params = { q: dq || undefined, tier: tier || undefined, followUp: follow || undefined };
  const query = useQuery({
    queryKey: ['crosssell', params],
    queryFn: () => api<{ lastSyncAt: string | null; tiers: Partial<Record<Tier, number>>; rows: Row[] }>('/api/crosssell', { query: params }),
  });
  const sync = useMutation({
    mutationFn: () => api<{ clients: number; matched: number; prioritaires: number }>('/api/crosssell/sync', { method: 'POST' }),
    onSuccess: (r) => {
      toast(`${r.clients} clients relus depuis Airtable (lecture seule) : ${r.prioritaires} prioritaires.`);
      qc.invalidateQueries({ queryKey: ['crosssell'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const setFollowUp = useMutation({
    mutationFn: (v: { id: string; followUp: FollowUp | null; note?: string | null }) => api(`/api/crosssell/${v.id}`, { method: 'PATCH', body: { followUp: v.followUp, ...(v.note !== undefined ? { note: v.note } : {}) } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['crosssell'] }),
    onError: (e) => toast(e.message, 'error'),
  });

  if (query.error) return <ErrorState error={query.error} />;
  const d = query.data;
  const exportUrl = `/api/crosssell/export.csv?${new URLSearchParams(Object.entries(params).filter(([, v]) => v) as Array<[string, string]>).toString()}`;

  return (
    <>
      <PageHeader
        title="Cross-sell Exp-Easy"
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Quels clients Pharmagreen proposer en premier pour Exp-Easy (gestion des périmés, 289 € HT/an).</span>
            <span className="inline-flex items-center gap-1 text-[12px] text-muted"><Lock size={11} /> Nos clients uniquement · Airtable en lecture seule{d?.lastSyncAt ? ` · mis à jour ${fmtAgo(d.lastSyncAt)}` : ''}</span>
          </span>
        }
        actions={
          editor && (
            <div className="flex gap-2">
              <a href={exportUrl} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] hover:bg-panel-2"><Download size={13} /> Export CSV</a>
              <Button variant="primary" disabled={sync.isPending} onClick={() => sync.mutate()}>
                <RefreshCw size={13} className={cn(sync.isPending && 'animate-spin')} /> {sync.isPending ? 'Lecture d’Airtable…' : 'Mettre à jour depuis Airtable'}
              </Button>
            </div>
          )
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {(Object.keys(TIERS) as Tier[]).map((t) => (
          <button key={t} onClick={() => setTier(tier === t ? '' : t)} className={cn('rounded-lg border p-3 text-left transition-colors', tier === t ? 'border-brand bg-brand-soft/40' : 'border-border bg-panel hover:bg-panel-2')} aria-pressed={tier === t}>
            <p className="text-[12px] text-muted">{TIERS[t].label}</p>
            <p className="tabular text-xl font-semibold">{d?.tiers[t] ?? 0}</p>
          </button>
        ))}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative w-full sm:w-64">
            <Search size={13} className="absolute top-2.5 left-2.5 text-muted" />
            <Input className="w-full pl-8" placeholder="Pharmacie, ville, contact…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
          </div>
          <Select value={follow} onChange={(e) => setFollow(e.target.value)} aria-label="Suivi">
            <option value="">Tous les suivis</option>
            <option value="none">Pas encore traité</option>
            {FOLLOW_UPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
          {(q || tier || follow) && <Button size="sm" variant="ghost" onClick={() => { setQ(''); setTier(''); setFollow(''); }}>Réinitialiser</Button>}
        </div>

        {query.isLoading ? (
          <div className="space-y-2 p-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : !d?.rows.length ? (
          <EmptyState title={d?.lastSyncAt ? 'Aucun client pour ces filtres' : 'Pas encore de données'} icon={<Sparkles size={20} />}>
            {d?.lastSyncAt ? 'Changez les filtres.' : 'Cliquez sur « Mettre à jour depuis Airtable » : l’outil lit vos clients (lecture seule) et calcule leur score.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-[13px]">
              <thead className="bg-panel-2 text-left text-[12px] text-muted">
                <tr>
                  <th className="w-8 px-2 py-2" aria-label="Détail" />
                  <th className="px-3 py-2">Score</th>
                  <th className="px-3 py-2">Client</th>
                  <th className="px-3 py-2">Contact</th>
                  <th className="px-3 py-2">Dons 12 mois</th>
                  <th className="px-3 py-2">Angle d’appel</th>
                  <th className="px-3 py-2">Suivi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {d.rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr className={cn('align-top', r.tier === 'exclu' && 'opacity-60')}>
                      <td className="px-2 py-2.5">
                        <button className="grid size-6 place-items-center rounded hover:bg-panel-2" onClick={() => setOpen(open === r.id ? null : r.id)} aria-label={open === r.id ? 'Masquer le détail du score' : 'Voir le détail du score'} aria-expanded={open === r.id}>
                          {open === r.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </button>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="tabular w-7 text-right font-semibold">{r.score}</span>
                          <Badge tone={TIERS[r.tier].tone}>{TIERS[r.tier].label}</Badge>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <p className="font-medium">{r.organizationId ? <OrgLink id={r.organizationId} name={r.name} /> : r.name}</p>
                        <p className="text-[12px] text-muted">{[r.city, r.department && `(${r.department})`, r.metrics.statut].filter(Boolean).join(' · ')}</p>
                      </td>
                      <td className="px-3 py-2.5 text-[12px]">
                        <p>{r.contactName ?? '—'}</p>
                        <div className="flex flex-wrap gap-2 text-muted">
                          {r.phone && <a href={`tel:${r.phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1 hover:text-brand"><Phone size={11} /> {r.phone}</a>}
                          {r.email && <a href={`mailto:${r.email}`} className="inline-flex items-center gap-1 hover:text-brand"><Mail size={11} /> {r.email}</a>}
                        </div>
                      </td>
                      <td className="tabular px-3 py-2.5 text-[12px]">
                        <p>{fmtEur(r.metrics.value12m)}</p>
                        <p className="text-muted">{r.metrics.products12m} produits · {r.metrics.dons12m} don{r.metrics.dons12m > 1 ? 's' : ''}</p>
                      </td>
                      <td className="max-w-[280px] px-3 py-2.5 text-[12px]">{r.angle}</td>
                      <td className="px-3 py-2.5">
                        <Select
                          value={r.followUp ?? ''}
                          disabled={!editor || setFollowUp.isPending}
                          onChange={(e) => setFollowUp.mutate({ id: r.id, followUp: (e.target.value || null) as FollowUp | null })}
                          aria-label={`Suivi de ${r.name}`}
                        >
                          <option value="">— Non traité —</option>
                          {FOLLOW_UPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </Select>
                        {r.followUpAt && <p className="mt-1 text-[11px] text-muted">{r.followUpByName ?? '—'} · {fmtAgo(r.followUpAt)}</p>}
                      </td>
                    </tr>
                    {open === r.id && (
                      <tr className="bg-panel-2/50">
                        <td />
                        <td colSpan={6} className="px-3 py-3">
                          <div className="grid gap-3 md:grid-cols-2">
                            <div>
                              <p className="mb-1 text-[12px] font-semibold">Pourquoi ce score</p>
                              {r.explanation.length === 0 ? (
                                <p className="text-[12px] text-muted">Aucun signal pour l’instant.</p>
                              ) : (
                                <ul className="space-y-1 text-[12px]">
                                  {r.explanation.map((c) => (
                                    <li key={c.key} className="flex gap-2">
                                      <span className={cn('tabular w-8 shrink-0 text-right font-semibold', c.points > 0 ? 'text-brand' : 'text-danger')}>{c.points > 0 ? '+' : ''}{c.points}</span>
                                      <span>{c.label} <span className="text-muted">· {FAMILY[c.family] ?? c.family}</span></span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            <NoteEditor row={r} disabled={!editor} onSave={(note) => setFollowUp.mutate({ id: r.id, followUp: r.followUp, note })} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="mt-2 text-[11px] text-muted">
        Le suivi et les notes restent dans cet outil : rien n’est écrit dans Airtable. « Client Exp-Easy » et « Pas intéressé » sortent le client des priorités (son score reste visible).
      </p>
    </>
  );
}

function NoteEditor({ row, disabled, onSave }: { row: Row; disabled: boolean; onSave: (note: string | null) => void }) {
  const [note, setNote] = useState(row.followUpNote ?? '');
  return (
    <div>
      <p className="mb-1 text-[12px] font-semibold">Note d’appel</p>
      <textarea
        className="h-20 w-full rounded-md border border-border bg-panel p-2 text-[13px] focus:border-brand focus:outline-none"
        value={note}
        disabled={disabled}
        onChange={(e) => setNote(e.target.value)}
        aria-label={`Note pour ${row.name}`}
        placeholder="Ce qui a été dit, prochaine étape…"
      />
      <div className="mt-1 flex justify-end">
        <Tooltip content="Enregistrée dans l’outil uniquement">
          <Button size="sm" disabled={disabled || note === (row.followUpNote ?? '')} onClick={() => onSave(note.trim() || null)}>Enregistrer la note</Button>
        </Tooltip>
      </div>
    </div>
  );
}
