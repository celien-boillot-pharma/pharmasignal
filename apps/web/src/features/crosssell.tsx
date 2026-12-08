import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, Copy, Download, Lock, Mail, Phone, PhoneOff, RefreshCw, RotateCcw, Search, Send, Sparkles, ThumbsDown } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { HubspotSendDialog } from '@/features/hubspot-send';
import { OrgLink } from '@/features/organizations';
import { useDebounced } from '@/features/lists';
import { api } from '@/lib/api';
import { cn, fmtAgo, fmtDate, fmtEur } from '@/lib/utils';

/**
 * Cross-sell « Exp-Easy » (ADR 0015) — mission Laurent. OUR CLIENTS ONLY, read from Airtable (never written to).
 * Pipeline in three clicks: Répondu / Pas répondu / Pas intéressé — each click files the client in its tab.
 */

type Tier = 'prioritaire' | 'a_travailler' | 'plus_tard' | 'exclu';
type FollowUp = 'a_appeler' | 'appele' | 'repondu' | 'pas_repondu' | 'rdv' | 'essai' | 'client' | 'pas_interesse';
type Stage = 'none' | 'repondu' | 'pas_repondu' | 'pas_interesse' | 'client';
interface Contribution {
  family: 'douleur' | 'relation' | 'moment' | 'penalite';
  key: string;
  label: string;
  points: number;
  why?: string;
}
interface Row {
  id: string;
  organizationId: string | null;
  name: string;
  city: string | null;
  department: string | null;
  groupement: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  phoneSource: 'airtable' | 'finess' | null;
  score: number;
  tier: Tier;
  angle: string | null;
  explanation: Contribution[];
  metrics: {
    statut: string | null;
    value12m: number;
    products12m: number;
    dons12m: number;
    valuePrev12m: number;
    donsPrev12m: number;
    categories12m: number;
    lastDonAt: string | null;
    firstDonAt: string | null;
    fiscalYearEnd: string | null;
    pharmacists: number | null;
    revenue: number | null;
    vip: boolean;
  };
  followUp: FollowUp | null;
  followUpNote: string | null;
  followUpAt: string | null;
  followUpByName: string | null;
}

const TIERS: Record<Tier, { label: string; tone: 'hot' | 'warm' | 'neutral' }> = {
  prioritaire: { label: 'Prioritaire', tone: 'hot' },
  a_travailler: { label: 'À travailler', tone: 'warm' },
  plus_tard: { label: 'Plus tard', tone: 'neutral' },
  exclu: { label: 'Exclu', tone: 'neutral' },
};
const STAGES: Array<{ key: Stage; label: string; hint: string }> = [
  { key: 'none', label: 'À appeler', hint: 'Clients pas encore appelés, les meilleurs scores en premier' },
  { key: 'repondu', label: 'Répondu', hint: 'Ils ont décroché : à suivre' },
  { key: 'pas_repondu', label: 'Pas répondu', hint: 'À rappeler plus tard' },
  { key: 'pas_interesse', label: 'Pas intéressé', hint: 'Sortis de la liste' },
  { key: 'client', label: 'Client Exp-Easy', hint: 'Déjà équipés' },
];
const FAMILIES: Array<{ key: Contribution['family']; label: string; hint: string }> = [
  { key: 'douleur', label: 'Douleur « périmés »', hint: 'Combien de produits à date courte ils gèrent aujourd’hui, à la main' },
  { key: 'relation', label: 'Relation', hint: 'Est-ce qu’ils vont décrocher et nous écouter' },
  { key: 'moment', label: 'Bon moment', hint: 'Pourquoi maintenant' },
  { key: 'penalite', label: 'Points de vigilance', hint: 'Ce qui freine' },
];

export function CrossSellPage() {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const [stage, setStage] = useState<Stage>('none');
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [tier, setTier] = useState<Tier | ''>('');
  const [open, setOpen] = useState<string | null>(null);
  const [limit, setLimit] = useState(100);
  // « Envoyer vers HubSpot » (ADR 0020): rows ticked on this page, 200 at most per send.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const params = { q: dq || undefined, tier: tier || undefined, followUp: stage, limit };
  const key = ['crosssell', params];
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<{ lastSyncAt: string | null; tiers: Partial<Record<Tier, number>>; pipeline: Partial<Record<Stage, number>>; hasMore: boolean; rows: Row[] }>('/api/crosssell', { query: params }),
    placeholderData: (prev) => prev,
  });
  const sync = useMutation({
    mutationFn: () => api<{ clients: number; prioritaires: number }>('/api/crosssell/sync', { method: 'POST' }),
    onSuccess: (r) => {
      toast(`${r.clients} clients relus depuis Airtable (lecture seule) : ${r.prioritaires} prioritaires.`);
      qc.invalidateQueries({ queryKey: ['crosssell'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const move = useMutation({
    mutationFn: (v: { row: Row; to: FollowUp | null }) => api(`/api/crosssell/${v.row.id}`, { method: 'PATCH', body: { followUp: v.to } }),
    // The row leaves the current tab right away; counts and lists refresh afterwards.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData(key);
      qc.setQueryData(key, (d: { rows: Row[] } | undefined) => (d ? { ...d, rows: d.rows.filter((r) => r.id !== v.row.id) } : d));
      return { prev };
    },
    onSuccess: (_r, v) => toast(v.to ? `${v.row.name} → « ${STAGES.find((s) => s.key === v.to)?.label ?? v.to} »` : `${v.row.name} remis dans « À appeler »`),
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast(e.message, 'error');
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['crosssell'] }),
  });
  const saveNote = useMutation({
    mutationFn: (v: { row: Row; note: string | null }) => api(`/api/crosssell/${v.row.id}`, { method: 'PATCH', body: { followUp: v.row.followUp, note: v.note } }),
    onSuccess: () => {
      toast('Note enregistrée (dans l’outil uniquement).');
      qc.invalidateQueries({ queryKey: ['crosssell'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });

  if (query.error) return <ErrorState error={query.error} />;
  const d = query.data;
  const exportUrl = `/api/crosssell/export.csv?${new URLSearchParams(Object.entries({ q: dq, tier, followUp: stage }).filter(([, v]) => v) as Array<[string, string]>).toString()}`;

  return (
    <>
      <PageHeader
        title="Cross-sell Exp-Easy"
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Quels clients appeler en premier pour Exp-Easy (gestion des périmés, 289 € HT/an).</span>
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

      {/* Pipeline: one tab per stage, with its count. */}
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Pipeline">
        {STAGES.map((s) => (
          <button
            key={s.key}
            role="tab"
            aria-selected={stage === s.key}
            title={s.hint}
            onClick={() => { setStage(s.key); setOpen(null); setLimit(100); setSelected(new Set()); }}
            className={cn('flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors', stage === s.key ? 'border-brand bg-brand text-white' : 'border-border bg-panel hover:bg-panel-2')}
          >
            {s.label}
            <span className={cn('tabular rounded-full px-1.5 text-[11px]', stage === s.key ? 'bg-white/20' : 'bg-panel-2 text-muted')}>{d?.pipeline[s.key] ?? 0}</span>
          </button>
        ))}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative w-full sm:w-64">
            <Search size={13} className="absolute top-2.5 left-2.5 text-muted" />
            <Input className="w-full pl-8" placeholder="Pharmacie, ville, contact…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Rechercher" />
          </div>
          <Select value={tier} onChange={(e) => setTier(e.target.value as Tier | '')} aria-label="Priorité">
            <option value="">Toutes priorités</option>
            <option value="prioritaire">Prioritaires ({d?.tiers.prioritaire ?? 0})</option>
            <option value="a_travailler">À travailler ({d?.tiers.a_travailler ?? 0})</option>
            <option value="plus_tard">Plus tard ({d?.tiers.plus_tard ?? 0})</option>
          </Select>
          <p className="ml-auto text-[12px] text-muted">{STAGES.find((s) => s.key === stage)?.hint}</p>
        </div>
        {editor && !!d?.rows.length && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-panel-2/60 px-3 py-2 text-[13px]">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={d.rows.every((r) => selected.has(r.id))}
                ref={(el) => { if (el) el.indeterminate = selected.size > 0 && !d.rows.every((r) => selected.has(r.id)); }}
                onChange={(e) => setSelected(e.target.checked ? new Set(d.rows.slice(0, 200).map((r) => r.id)) : new Set())}
                aria-label="Tout sélectionner"
              />
              {selected.size ? `${selected.size} sélectionné${selected.size > 1 ? 's' : ''}` : `Tout sélectionner (${Math.min(d.rows.length, 200)})`}
            </label>
            {selected.size > 0 && <button className="text-[12px] text-muted hover:underline" onClick={() => setSelected(new Set())}>Vider</button>}
            <Button size="sm" variant="primary" className="ml-auto" disabled={selected.size === 0 || selected.size > 200} onClick={() => setSending(true)}>
              <Send size={13} /> Envoyer vers HubSpot{selected.size ? ` (${selected.size})` : ''}
            </Button>
            {selected.size > 200 && <span className="text-[12px] text-danger">200 maximum par envoi</span>}
          </div>
        )}

        {query.isLoading ? (
          <div className="space-y-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>
        ) : !d?.rows.length ? (
          <EmptyState title={d?.lastSyncAt ? 'Personne ici pour l’instant' : 'Pas encore de données'} icon={<Sparkles size={20} />}>
            {d?.lastSyncAt ? 'Les clients arrivent ici quand vous cliquez sur un des boutons du pipeline.' : 'Cliquez sur « Mettre à jour depuis Airtable » : l’outil lit vos clients (lecture seule) et calcule leur score.'}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {d.rows.map((r) => (
              <li key={r.id} className={cn(r.tier === 'exclu' && 'opacity-70')}>
                <div className="flex flex-wrap items-start gap-3 p-3 md:flex-nowrap">
                  {editor && <input type="checkbox" className="mt-3" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Sélectionner ${r.name}`} />}
                  <ScoreBadge score={r.score} tier={r.tier} />

                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{r.organizationId ? <OrgLink id={r.organizationId} name={r.name} /> : r.name}</p>
                    <p className="text-[12px] text-muted">{[r.contactName, r.city, r.groupement].filter(Boolean).join(' · ') || '—'}</p>
                    {r.angle && <p className="mt-1 text-[13px] italic">« {r.angle} »</p>}
                    <button className="mt-1 inline-flex items-center gap-1 text-[12px] text-brand hover:underline" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                      {open === r.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Pourquoi {r.score} points ?
                    </button>
                  </div>

                  <PhoneBlock row={r} />

                  <div className="flex w-full flex-wrap gap-1.5 md:w-auto md:flex-col">
                    {stage === 'none' ? (
                      <>
                        <Button size="sm" variant="primary" disabled={!editor || move.isPending} onClick={() => move.mutate({ row: r, to: 'repondu' })}><Check size={13} /> Répondu</Button>
                        <Button size="sm" disabled={!editor || move.isPending} onClick={() => move.mutate({ row: r, to: 'pas_repondu' })}><PhoneOff size={13} /> Pas rép.</Button>
                        <Button size="sm" variant="ghost" disabled={!editor || move.isPending} onClick={() => move.mutate({ row: r, to: 'pas_interesse' })}><ThumbsDown size={13} /> Pas intéressé</Button>
                      </>
                    ) : (
                      <>
                        {stage === 'pas_repondu' && <Button size="sm" variant="primary" disabled={!editor || move.isPending} onClick={() => move.mutate({ row: r, to: 'repondu' })}><Check size={13} /> Répondu</Button>}
                        {stage === 'repondu' && <Button size="sm" variant="primary" disabled={!editor || move.isPending} onClick={() => move.mutate({ row: r, to: 'client' })}><Check size={13} /> Client Exp-Easy</Button>}
                        <Button size="sm" variant="ghost" disabled={!editor || move.isPending} onClick={() => move.mutate({ row: r, to: null })}><RotateCcw size={13} /> À appeler</Button>
                        {r.followUpAt && <p className="text-[11px] text-muted">{r.followUpByName ?? '—'} · {fmtAgo(r.followUpAt)}</p>}
                      </>
                    )}
                  </div>
                </div>
                {open === r.id && <Detail row={r} editor={editor} onSaveNote={(note) => saveNote.mutate({ row: r, note })} />}
              </li>
            ))}
          </ul>
        )}
        {d?.hasMore && (
          <div className="border-t border-border p-3 text-center">
            <Button size="sm" disabled={query.isFetching} onClick={() => setLimit((l) => l + 100)}>{query.isFetching ? 'Chargement…' : 'Afficher 100 clients de plus'}</Button>
          </div>
        )}
      </Card>
      {editor && <HubspotSendDialog ids={[...selected]} open={sending} onClose={() => setSending(false)} onDone={() => setSelected(new Set())} />}
      <p className="mt-2 text-[11px] text-muted">Le pipeline et les notes restent dans cet outil : rien n’est écrit dans Airtable. « Envoyer vers HubSpot » ajoute seulement des tâches ou des notes dans HubSpot. « Pas intéressé » et « Client Exp-Easy » sortent le client des priorités ; son score reste visible.</p>
    </>
  );
}

function ScoreBadge({ score, tier }: { score: number; tier: Tier }) {
  const color = tier === 'prioritaire' ? 'var(--hot)' : tier === 'a_travailler' ? 'var(--warm)' : 'var(--muted)';
  return (
    <div className="flex w-20 shrink-0 flex-col items-center gap-1">
      <div className="grid size-12 place-items-center rounded-full border-[3px] text-[17px] font-semibold tabular-nums" style={{ borderColor: color, color }} aria-label={`Score ${score} sur 100`}>{score}</div>
      <Badge tone={TIERS[tier].tone}>{TIERS[tier].label}</Badge>
    </div>
  );
}

/** « 0233371918 » → « 02 33 37 19 18 »; « +33233371918 » → « +33 2 33 37 19 18 ». Anything else unchanged. */
export const formatPhone = (p: string): string => {
  const d = p.replace(/[^\d+]/g, '');
  if (/^0\d{9}$/.test(d)) return d.replace(/(\d{2})(?=\d)/g, '$1 ').trim();
  if (/^\+33\d{9}$/.test(d)) return `+33 ${d.slice(3, 4)} ${d.slice(4).replace(/(\d{2})(?=\d)/g, '$1 ')}`.trim();
  return p;
};

function PhoneBlock({ row }: { row: Row }) {
  const toast = useToast();
  return (
    <div className="w-full shrink-0 md:w-52">
      {row.phone ? (
        <>
          <div className="flex items-center gap-1">
            <a href={`tel:${row.phone.replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1.5 rounded-md bg-brand-soft px-2.5 py-1.5 text-[15px] font-semibold text-brand tabular-nums hover:brightness-95" aria-label={`Appeler ${row.name} au ${row.phone}`}>
              <Phone size={14} /> {formatPhone(row.phone)}
            </a>
            <button className="grid size-7 place-items-center rounded text-muted hover:bg-panel-2 hover:text-text" aria-label="Copier le numéro" onClick={() => void navigator.clipboard?.writeText(row.phone ?? '').then(() => toast('Numéro copié.'))}>
              <Copy size={13} />
            </button>
          </div>
          <p className="mt-0.5 text-[11px] text-muted">{row.phoneSource === 'finess' ? 'Numéro de l’officine (FINESS)' : 'Numéro du client (Airtable)'}</p>
        </>
      ) : (
        <p className="text-[12px] text-muted">Pas de numéro connu</p>
      )}
      {row.email && <a href={`mailto:${row.email}`} className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-[12px] text-muted hover:text-brand"><Mail size={11} /> {row.email}</a>}
    </div>
  );
}

function Detail({ row, editor, onSaveNote }: { row: Row; editor: boolean; onSaveNote: (note: string | null) => void }) {
  const m = row.metrics;
  const [note, setNote] = useState(row.followUpNote ?? '');
  const positive = row.explanation.filter((c) => c.points > 0).reduce((s, c) => s + c.points, 0);
  return (
    <div className="space-y-4 border-t border-border bg-panel-2/40 px-3 py-4 md:pl-[104px]">
      {/* How the score is built: one bar per family, then each point with its reason. */}
      <div>
        <p className="mb-2 text-[13px] font-semibold">Comment on arrive à {row.score} points</p>
        <div className="mb-3 flex h-2.5 w-full overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
          {FAMILIES.filter((f) => f.key !== 'penalite').map((f) => {
            const sub = row.explanation.filter((c) => c.family === f.key && c.points > 0).reduce((s, c) => s + c.points, 0);
            return sub > 0 ? <div key={f.key} style={{ width: `${Math.min(100, sub)}%` }} className={f.key === 'douleur' ? 'bg-hot' : f.key === 'relation' ? 'bg-brand' : 'bg-warm'} /> : null;
          })}
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {FAMILIES.map((f) => {
            const items = row.explanation.filter((c) => c.family === f.key);
            if (!items.length) return null;
            const sub = items.reduce((s, c) => s + c.points, 0);
            return (
              <section key={f.key}>
                <p className="flex items-baseline justify-between gap-2 text-[12px] font-semibold">
                  <span>{f.label}</span>
                  <span className={cn('tabular', sub >= 0 ? 'text-brand' : 'text-danger')}>{sub > 0 ? '+' : ''}{sub}</span>
                </p>
                <p className="mb-1.5 text-[11px] text-muted">{f.hint}</p>
                <ul className="space-y-2">
                  {items.map((c) => (
                    <li key={c.key} className="flex gap-2 text-[12px]">
                      <span className={cn('tabular mt-0.5 h-fit w-9 shrink-0 rounded px-1 text-center text-[11px] font-semibold', c.points > 0 ? 'bg-brand-soft text-brand' : 'bg-hot-soft text-danger')}>{c.points > 0 ? '+' : ''}{c.points}</span>
                      <span>
                        <span className="font-medium">{c.label}</span>
                        {c.why && <span className="block text-muted">{c.why}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
        <p className="mt-3 text-[11px] text-muted">
          Total : {positive} points gagnés{positive !== row.score ? `, ${row.score - positive} de vigilance` : ''}, ramené entre 0 et 100. Prioritaire à partir de 55, à travailler à partir de 30.
        </p>
      </div>

      {/* The client's own figures, to have them in mind during the call. */}
      <div>
        <p className="mb-2 text-[13px] font-semibold">Les chiffres du client</p>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px] sm:grid-cols-4">
          <Fact label="Dons sur 12 mois">{m.dons12m} don{m.dons12m > 1 ? 's' : ''} · {fmtEur(m.value12m)}</Fact>
          <Fact label="Produits donnés (12 mois)">{m.products12m}</Fact>
          <Fact label="L’année d’avant">{m.donsPrev12m} don{m.donsPrev12m > 1 ? 's' : ''} · {fmtEur(m.valuePrev12m)}</Fact>
          <Fact label="Catégories différentes">{m.categories12m}</Fact>
          <Fact label="Dernier don">{m.lastDonAt ? fmtDate(m.lastDonAt) : '—'}</Fact>
          <Fact label="Client depuis">{m.firstDonAt ? fmtDate(m.firstDonAt) : '—'}</Fact>
          <Fact label="Clôture d’exercice">{m.fiscalYearEnd ? m.fiscalYearEnd.split('-').reverse().join('/') : '—'}</Fact>
          <Fact label="Pharmaciens (RPPS)">{m.pharmacists ?? '—'}</Fact>
          <Fact label="CA connu">{m.revenue ? fmtEur(m.revenue) : '—'}</Fact>
          <Fact label="Statut Airtable">{[m.statut, m.vip ? 'VIP' : null].filter(Boolean).join(' · ') || '—'}</Fact>
        </dl>
      </div>

      <div>
        <p className="mb-1 text-[13px] font-semibold">Note d’appel</p>
        <textarea
          className="h-20 w-full rounded-md border border-border bg-panel p-2 text-[13px] focus:border-brand focus:outline-none"
          value={note}
          disabled={!editor}
          onChange={(e) => setNote(e.target.value)}
          aria-label={`Note pour ${row.name}`}
          placeholder="Ce qui a été dit, prochaine étape…"
        />
        <div className="mt-1 flex justify-end">
          <Button size="sm" disabled={!editor || note === (row.followUpNote ?? '')} onClick={() => onSaveNote(note.trim() || null)}>Enregistrer la note</Button>
        </div>
      </div>
    </div>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className="text-[11px] text-muted">{label}</dt>
    <dd className="tabular">{children}</dd>
  </div>
);
