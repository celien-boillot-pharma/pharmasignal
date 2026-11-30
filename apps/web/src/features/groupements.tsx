import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  HeartPulse,
  Lock,
  Phone,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Select,
  Skeleton,
  useToast,
} from '@/components/ui';
import { useAuth } from '@/features/auth';
import { formatPhone } from '@/features/crosssell';
import { useDebounced } from '@/features/lists';
import { api } from '@/lib/api';
import { cn, fmtAgo, fmtDate, fmtEur } from '@/lib/utils';

/**
 * Santé des groupements (ADR 0016) — maintien des groupements partenaires. Read from Airtable (never written to).
 * Pipeline in three clicks: Contacté / Plan d’action / RAS.
 */

type Tier = 'action' | 'a_surveiller' | 'sain' | 'petit';
type FollowUp = 'contacte' | 'plan_action' | 'ras';
type Stage = 'none' | FollowUp;
type PharmacyState = 'active' | 'ralenti' | 'endormie' | 'jamais';
interface Contribution {
  family: 'dynamique' | 'activite' | 'contrat' | 'risque';
  key: string;
  label: string;
  points: number;
  why?: string;
}
interface Pharmacy {
  airtableId: string;
  name: string;
  city: string | null;
  contactName: string | null;
  phone: string | null;
  phoneSource?: 'finess';
  lastDonAt: string | null;
  value12m: number;
  state: PharmacyState;
  flagged: boolean;
}
interface Row {
  id: string;
  name: string;
  comment: string | null;
  score: number;
  tier: Tier;
  alerts: string[];
  action: string | null;
  potential: number | null;
  explanation: Contribution[];
  pharmacies: Pharmacy[];
  metrics: {
    pharmacies: number;
    sold: number;
    adherents: number | null;
    active90: number;
    dormant: number;
    neverDonated: number;
    newPharmacies90: number;
    value90: number;
    valuePrev90: number;
    value12m: number;
    dons90: number;
    networkTrend: number | null;
    top3Share: number | null;
    contract: {
      label: string | null;
      start: string | null;
      end: string | null;
      renewed: boolean | null;
      autoRenewal: boolean;
      rate: number | null;
    } | null;
    remise: number | null;
    contractDonations: number | null;
  };
  followUp: FollowUp | null;
  followUpNote: string | null;
  followUpAt: string | null;
  followUpByName: string | null;
}

const TIERS: Record<Tier, { label: string; tone: 'hot' | 'warm' | 'brand' | 'neutral'; color: string }> = {
  action: { label: 'Action commerciale', tone: 'hot', color: 'var(--hot)' },
  a_surveiller: { label: 'À surveiller', tone: 'warm', color: 'var(--warm)' },
  sain: { label: 'Sain', tone: 'brand', color: 'var(--brand)' },
  petit: { label: 'Petit groupement', tone: 'neutral', color: 'var(--muted)' },
};
const STAGES: Array<{ key: Stage; label: string; hint: string }> = [
  { key: 'none', label: 'À traiter', hint: 'Les groupements les plus fragiles et les plus gros en premier' },
  { key: 'contacte', label: 'Contacté', hint: 'La centrale a été contactée : en attente de retour' },
  {
    key: 'plan_action',
    label: 'Plan d’action',
    hint: 'Une action est en cours (relances, rendez-vous, renouvellement)',
  },
  { key: 'ras', label: 'RAS', hint: 'Vérifié, rien à faire pour l’instant' },
];
const FAMILIES: Array<{ key: Contribution['family']; label: string; hint: string }> = [
  { key: 'dynamique', label: 'Dynamique des dons', hint: 'Le trimestre comparé au précédent, et aux autres groupements' },
  { key: 'activite', label: 'Activité des pharmacies', hint: 'Combien donnent vraiment' },
  { key: 'contrat', label: 'Contrat RFA', hint: 'Échéance et renouvellement' },
  { key: 'risque', label: 'Risques', hint: 'Ce qui peut faire basculer le partenariat' },
];
const PHARMACY_STATES: Array<{
  key: PharmacyState;
  label: string;
  tone: 'hot' | 'warm' | 'brand' | 'neutral';
}> = [
  { key: 'endormie', label: 'Endormies (> 6 mois)', tone: 'hot' },
  { key: 'ralenti', label: 'Ralentissent (90-180 j)', tone: 'warm' },
  { key: 'jamais', label: 'Jamais donné', tone: 'neutral' },
  { key: 'active', label: 'Actives (< 90 j)', tone: 'brand' },
];
const pct = (x: number) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)} %`;

export function GroupementsPage() {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const [stage, setStage] = useState<Stage>('none');
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [tier, setTier] = useState<Tier | ''>('');
  const [sort, setSort] = useState<'priority' | 'value12m' | 'score' | 'name'>('priority');
  const [open, setOpen] = useState<string | null>(null);
  const params = { q: dq || undefined, tier: tier || undefined, followUp: stage, sort };
  const key = ['groupements', params];
  const query = useQuery({
    queryKey: key,
    queryFn: () =>
      api<{
        lastSyncAt: string | null;
        tiers: Partial<Record<Tier, number>>;
        pipeline: Partial<Record<Stage, number>>;
        rows: Row[];
      }>('/api/groupements', { query: params }),
    placeholderData: (prev) => prev,
  });
  const sync = useMutation({
    mutationFn: () =>
      api<{ groupements: number; action: number; aSurveiller: number; sain: number }>(
        '/api/groupements/sync',
        { method: 'POST' },
      ),
    onSuccess: (r) => {
      toast(
        `${r.groupements} groupements relus depuis Airtable (lecture seule) : ${r.action} à traiter, ${r.aSurveiller} à surveiller, ${r.sain} sains.`,
      );
      qc.invalidateQueries({ queryKey: ['groupements'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const move = useMutation({
    mutationFn: (v: { row: Row; to: FollowUp | null }) =>
      api(`/api/groupements/${v.row.id}`, { method: 'PATCH', body: { followUp: v.to } }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData(key);
      qc.setQueryData(key, (d: { rows: Row[] } | undefined) =>
        d ? { ...d, rows: d.rows.filter((r) => r.id !== v.row.id) } : d,
      );
      return { prev };
    },
    onSuccess: (_r, v) =>
      toast(
        v.to
          ? `${v.row.name} → « ${STAGES.find((s) => s.key === v.to)?.label} »`
          : `${v.row.name} remis dans « À traiter »`,
      ),
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast(e.message, 'error');
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['groupements'] }),
  });
  const saveNote = useMutation({
    mutationFn: (v: { row: Row; note: string | null }) =>
      api(`/api/groupements/${v.row.id}`, {
        method: 'PATCH',
        body: { followUp: v.row.followUp, note: v.note },
      }),
    onSuccess: () => {
      toast('Note enregistrée (dans l’outil uniquement).');
      qc.invalidateQueries({ queryKey: ['groupements'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });

  if (query.error) return <ErrorState error={query.error} />;
  const d = query.data;
  const exportUrl = `/api/groupements/export.csv?${new URLSearchParams(Object.entries({ q: dq, tier, followUp: stage, sort }).filter(([, v]) => v) as Array<[string, string]>).toString()}`;

  return (
    <>
      <PageHeader
        title="Santé des groupements"
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Quels groupements partenaires vont bien, lesquels demandent une action commerciale.</span>
            <span className="inline-flex items-center gap-1 text-[12px] text-muted">
              <Lock size={11} /> Airtable en lecture seule
              {d?.lastSyncAt ? ` · mis à jour ${fmtAgo(d.lastSyncAt)}` : ''}
            </span>
          </span>
        }
        actions={
          editor && (
            <div className="flex gap-2">
              <a
                href={exportUrl}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] hover:bg-panel-2"
              >
                <Download size={13} /> Export CSV
              </a>
              <Button variant="primary" disabled={sync.isPending} onClick={() => sync.mutate()}>
                <RefreshCw size={13} className={cn(sync.isPending && 'animate-spin')} />{' '}
                {sync.isPending ? 'Lecture d’Airtable…' : 'Mettre à jour depuis Airtable'}
              </Button>
            </div>
          )
        }
      />

      {/* Overview: one tile per health level, clickable as a filter. */}
      <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4">
        {(Object.keys(TIERS) as Tier[]).map((t) => (
          <button
            key={t}
            onClick={() => {
              setTier(tier === t ? '' : t);
              setOpen(null);
            }}
            aria-pressed={tier === t}
            className={cn(
              'rounded-lg border bg-panel p-3 text-left transition-colors hover:bg-panel-2',
              tier === t ? 'border-brand ring-1 ring-brand' : 'border-border',
            )}
          >
            <p className="text-[12px] text-muted">{TIERS[t].label}</p>
            <p className="tabular text-[22px] font-semibold" style={{ color: TIERS[t].color }}>
              {d?.tiers[t] ?? 0}
            </p>
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Suivi">
        {STAGES.map((s) => (
          <button
            key={s.key}
            role="tab"
            aria-selected={stage === s.key}
            title={s.hint}
            onClick={() => {
              setStage(s.key);
              setOpen(null);
            }}
            className={cn(
              'flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors',
              stage === s.key
                ? 'border-brand bg-brand text-white'
                : 'border-border bg-panel hover:bg-panel-2',
            )}
          >
            {s.label}
            <span
              className={cn(
                'tabular rounded-full px-1.5 text-[11px]',
                stage === s.key ? 'bg-white/20' : 'bg-panel-2 text-muted',
              )}
            >
              {d?.pipeline[s.key] ?? 0}
            </span>
          </button>
        ))}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative w-full sm:w-64">
            <Search size={13} className="absolute top-2.5 left-2.5 text-muted" />
            <Input
              className="w-full pl-8"
              placeholder="Nom du groupement…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Rechercher"
            />
          </div>
          <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Trier">
            <option value="priority">Priorité (fragiles et gros d’abord)</option>
            <option value="value12m">Dons sur 12 mois</option>
            <option value="score">Score le plus bas</option>
            <option value="name">Nom</option>
          </Select>
          <p className="ml-auto text-[12px] text-muted">
            {tier === 'petit'
              ? 'Moins de 3 pharmacies chez nous : tendances peu fiables.'
              : STAGES.find((s) => s.key === stage)?.hint}
          </p>
        </div>

        {query.isLoading ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-20" />
            ))}
          </div>
        ) : !d?.rows.length ? (
          <EmptyState
            title={d?.lastSyncAt ? 'Aucun groupement ici' : 'Pas encore de données'}
            icon={<HeartPulse size={20} />}
          >
            {d?.lastSyncAt
              ? 'Les groupements arrivent ici quand vous cliquez sur un des boutons de suivi.'
              : 'Cliquez sur « Mettre à jour depuis Airtable » : l’outil lit vos groupements, contrats et dons (lecture seule) et calcule leur santé.'}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {d.rows.map((r) => {
              const m = r.metrics;
              const trend = m.valuePrev90 > 0 ? m.value90 / m.valuePrev90 - 1 : null;
              return (
                <li key={r.id}>
                  <div className="flex flex-wrap items-start gap-3 p-3 md:flex-nowrap">
                    <div className="flex w-24 shrink-0 flex-col items-center gap-1">
                      <div
                        className="grid size-12 place-items-center rounded-full border-[3px] text-[17px] font-semibold tabular-nums"
                        style={{ borderColor: TIERS[r.tier].color, color: TIERS[r.tier].color }}
                        aria-label={`Santé ${r.score} sur 100`}
                      >
                        {r.score}
                      </div>
                      <Badge tone={TIERS[r.tier].tone}>{TIERS[r.tier].label}</Badge>
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{r.name}</p>
                      <p className="text-[12px] text-muted">
                        {m.pharmacies} pharmacie{m.pharmacies > 1 ? 's' : ''} chez nous
                        {m.adherents ? ` sur ${m.adherents} adhérents` : ''} · {m.active90} active
                        {m.active90 > 1 ? 's' : ''} sur 90 j · {fmtEur(m.value12m)} sur 12 mois
                        {trend !== null && (
                          <span className={cn('ml-1 font-medium', trend >= 0 ? 'text-brand' : 'text-danger')}>
                            ({pct(trend)} sur 90 j)
                          </span>
                        )}
                      </p>
                      {r.alerts.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {r.alerts.map((a) => (
                            <span
                              key={a}
                              className="inline-flex items-center gap-1 rounded bg-hot-soft px-1.5 py-0.5 text-[11px] font-medium text-danger"
                            >
                              <AlertTriangle size={11} /> {a}
                            </span>
                          ))}
                        </div>
                      )}
                      {r.action && <p className="mt-1 text-[13px] italic">→ {r.action}</p>}
                      <button
                        className="mt-1 inline-flex items-center gap-1 text-[12px] text-brand hover:underline"
                        onClick={() => setOpen(open === r.id ? null : r.id)}
                        aria-expanded={open === r.id}
                      >
                        {open === r.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Pourquoi{' '}
                        {r.score} ? · voir les pharmacies
                      </button>
                    </div>

                    <div className="w-full shrink-0 text-[12px] md:w-48">
                      {m.contract?.end ? (
                        <>
                          <p className="text-muted">
                            Contrat RFA{m.contract.rate !== null ? ` ${m.contract.rate} %` : ''}
                          </p>
                          <p className="font-medium">jusqu’au {fmtDate(m.contract.end)}</p>
                          <p className="text-muted">
                            {m.contract.renewed
                              ? 'Renouvelé'
                              : m.contract.autoRenewal
                                ? 'Reconduction auto.'
                                : 'Pas encore renouvelé'}
                          </p>
                        </>
                      ) : (
                        <p className="text-muted">Pas de contrat RFA enregistré</p>
                      )}
                      {r.potential !== null && r.potential > 0 && (
                        <p className="mt-1 text-muted">
                          Potentiel : <span className="font-medium text-text">{r.potential}</span> adhérents
                          pas encore chez nous
                        </p>
                      )}
                    </div>

                    <div className="flex w-full flex-wrap gap-1.5 md:w-auto md:flex-col">
                      {stage === 'none' ? (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={!editor || move.isPending}
                            onClick={() => move.mutate({ row: r, to: 'contacte' })}
                          >
                            <PhoneCall size={13} /> Contacté
                          </Button>
                          <Button
                            size="sm"
                            disabled={!editor || move.isPending}
                            onClick={() => move.mutate({ row: r, to: 'plan_action' })}
                          >
                            <ClipboardList size={13} /> Plan d’action
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!editor || move.isPending}
                            onClick={() => move.mutate({ row: r, to: 'ras' })}
                          >
                            <CheckCheck size={13} /> RAS
                          </Button>
                        </>
                      ) : (
                        <>
                          {stage === 'contacte' && (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={!editor || move.isPending}
                              onClick={() => move.mutate({ row: r, to: 'plan_action' })}
                            >
                              <ClipboardList size={13} /> Plan d’action
                            </Button>
                          )}
                          {stage === 'plan_action' && (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={!editor || move.isPending}
                              onClick={() => move.mutate({ row: r, to: 'ras' })}
                            >
                              <CheckCheck size={13} /> Réglé (RAS)
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!editor || move.isPending}
                            onClick={() => move.mutate({ row: r, to: null })}
                          >
                            <RotateCcw size={13} /> À traiter
                          </Button>
                          {r.followUpAt && (
                            <p className="text-[11px] text-muted">
                              {r.followUpByName ?? '—'} · {fmtAgo(r.followUpAt)}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  {open === r.id && (
                    <Detail
                      row={r}
                      editor={editor}
                      onSaveNote={(note) => saveNote.mutate({ row: r, note })}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <p className="mt-2 text-[11px] text-muted">
        Le suivi et les notes restent dans cet outil : rien n’est écrit dans Airtable. La tendance d’un
        groupement est comparée à celle de tout le réseau, pour ne pas confondre une baisse saisonnière avec
        un décrochage.
      </p>
    </>
  );
}

function Detail({
  row,
  editor,
  onSaveNote,
}: {
  row: Row;
  editor: boolean;
  onSaveNote: (note: string | null) => void;
}) {
  const m = row.metrics;
  const [note, setNote] = useState(row.followUpNote ?? '');
  const [state, setState] = useState<PharmacyState>(
    row.pharmacies.some((p) => p.state === 'endormie') ? 'endormie' : 'ralenti',
  );
  const shown = row.pharmacies.filter((p) => p.state === state);
  return (
    <div className="space-y-4 border-t border-border bg-panel-2/40 px-3 py-4 md:pl-[120px]">
      <div>
        <p className="mb-2 text-[13px] font-semibold">Comment on arrive à {row.score} / 100</p>
        <p className="mb-3 text-[11px] text-muted">
          Chaque groupement part de 50. Les signaux ajoutent ou retirent des points. Sain à partir de 60, à
          surveiller entre 40 et 59, action en dessous de 40 ou dès qu’une alerte est levée.
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          {FAMILIES.map((f) => {
            const items = row.explanation.filter((c) => c.family === f.key);
            if (!items.length) return null;
            const sub = items.reduce((s, c) => s + c.points, 0);
            return (
              <section key={f.key}>
                <p className="flex items-baseline justify-between gap-2 text-[12px] font-semibold">
                  <span>{f.label}</span>
                  <span className={cn('tabular', sub >= 0 ? 'text-brand' : 'text-danger')}>
                    {sub > 0 ? '+' : ''}
                    {sub}
                  </span>
                </p>
                <p className="mb-1.5 text-[11px] text-muted">{f.hint}</p>
                <ul className="space-y-2">
                  {items.map((c) => (
                    <li key={c.key} className="flex gap-2 text-[12px]">
                      <span
                        className={cn(
                          'tabular mt-0.5 h-fit w-9 shrink-0 rounded px-1 text-center text-[11px] font-semibold',
                          c.points > 0 ? 'bg-brand-soft text-brand' : 'bg-hot-soft text-danger',
                        )}
                      >
                        {c.points > 0 ? '+' : ''}
                        {c.points}
                      </span>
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
      </div>

      <div>
        <p className="mb-2 text-[13px] font-semibold">Les chiffres du groupement</p>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px] sm:grid-cols-4">
          <Fact label="Dons 90 derniers jours">
            {fmtEur(m.value90)} · {m.dons90} don{m.dons90 > 1 ? 's' : ''}
          </Fact>
          <Fact label="Les 90 jours d’avant">{fmtEur(m.valuePrev90)}</Fact>
          <Fact label="Groupement médian (90 j)">{m.networkTrend !== null ? pct(m.networkTrend) : '—'}</Fact>
          <Fact label="Dons sur 12 mois">{fmtEur(m.value12m)}</Fact>
          <Fact label="Pharmacies chez nous">
            {m.pharmacies}
            {m.sold ? ` (+ ${m.sold} vendue${m.sold > 1 ? 's' : ''})` : ''}
          </Fact>
          <Fact label="Adhérents du groupement">{m.adherents ?? 'Non renseigné'}</Fact>
          <Fact label="Nouvelles sur 90 j">{m.newPharmacies90}</Fact>
          <Fact label="Part des 3 plus gros">
            {m.top3Share !== null ? `${Math.round(m.top3Share * 100)} %` : '—'}
          </Fact>
          <Fact label="Contrat">{m.contract?.label ?? '—'}</Fact>
          <Fact label="Dons période contractuelle 2026">
            {m.contractDonations !== null ? fmtEur(m.contractDonations) : '—'}
          </Fact>
          <Fact label="Remise">{m.remise !== null ? `${Math.round(m.remise * 100)} %` : '—'}</Fact>
          {row.comment && <Fact label="Commentaire Airtable">{row.comment}</Fact>}
        </dl>
      </div>

      <div>
        <p className="mb-2 text-[13px] font-semibold">Les pharmacies du groupement</p>
        <div className="mb-2 flex flex-wrap gap-1.5">
          {PHARMACY_STATES.map((s) => {
            const n = row.pharmacies.filter((p) => p.state === s.key).length;
            return (
              <button
                key={s.key}
                onClick={() => setState(s.key)}
                aria-pressed={state === s.key}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-[12px]',
                  state === s.key
                    ? 'border-brand bg-brand-soft text-brand'
                    : 'border-border bg-panel hover:bg-panel-2',
                )}
              >
                {s.label} <span className="tabular text-muted">{n}</span>
              </button>
            );
          })}
        </div>
        {shown.length === 0 ? (
          <p className="text-[12px] text-muted">Aucune pharmacie dans cette catégorie.</p>
        ) : (
          <ul className="max-h-80 divide-y divide-border overflow-auto rounded-md border border-border bg-panel">
            {shown.map((p) => (
              <li
                key={p.airtableId}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[12px]"
              >
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{p.name}</span>
                  {p.flagged && (
                    <Badge tone="warm" className="ml-1.5">
                      A contacter
                    </Badge>
                  )}
                  <span className="block text-muted">
                    {[p.contactName, p.city].filter(Boolean).join(' · ') || '—'}
                  </span>
                </span>
                <span className="w-32 text-muted">
                  {p.lastDonAt ? `Dernier don ${fmtDate(p.lastDonAt)}` : 'Aucun don'}
                </span>
                <span className="tabular w-20 text-right">{fmtEur(p.value12m)}</span>
                {p.phone ? (
                  <a
                    href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}
                    className="inline-flex items-center gap-1 rounded bg-brand-soft px-2 py-1 font-semibold text-brand tabular-nums hover:brightness-95"
                    aria-label={`Appeler ${p.name}`}
                  >
                    <Phone size={12} /> {formatPhone(p.phone)}
                    {p.phoneSource === 'finess' && <span className="font-normal text-muted" title="Numéro de l’officine (FINESS)">· officine</span>}
                  </a>
                ) : (
                  <span className="text-muted">Pas de numéro</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <p className="mb-1 text-[13px] font-semibold">Note de suivi</p>
        <textarea
          className="h-20 w-full rounded-md border border-border bg-panel p-2 text-[13px] focus:border-brand focus:outline-none"
          value={note}
          disabled={!editor}
          onChange={(e) => setNote(e.target.value)}
          aria-label={`Note pour ${row.name}`}
          placeholder="Interlocuteur à la centrale, ce qui a été décidé, prochaine étape…"
        />
        <div className="mt-1 flex justify-end">
          <Button
            size="sm"
            disabled={!editor || note === (row.followUpNote ?? '')}
            onClick={() => onSaveNote(note.trim() || null)}
          >
            Enregistrer la note
          </Button>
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
