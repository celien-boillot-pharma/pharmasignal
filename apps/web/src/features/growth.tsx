import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, Bookmark, Check, ChevronDown, Filter, Pencil, Phone, Plus, RotateCcw, Save, Settings2, Share2, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from 'recharts';
import {
  aggregateGrowth,
  DEFAULT_GROWTH_RULES,
  GROWTH_FAMILIES,
  GROWTH_FAMILY_LABEL,
  GROWTH_STATUS_LABEL,
  growthFiltersSchema,
  type GrowthAggregate,
  type GrowthFamily,
  type GrowthFilters,
  type GrowthRow,
  type GrowthRule,
  type GrowthStatus,
} from '@pg/shared';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, MultiSelect, Popover, PopoverContent, PopoverTrigger, Switch, useConfirm } from '@/components/primitives';
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import { cn, fmtAgo, fmtDate } from '@/lib/utils';

/**
 * Résultats growth (ADR 0018) — where the growth meetings come from. HubSpot (« Apporteur RDV ») gives the meetings
 * and their channel, the two Calendly accounts their real status, lemlist the campaign volumes.
 * The page loads the period once; every filter is applied here, with the same pure functions as the server.
 */

type Row = GrowthRow & {
  bookedAt: string;
  meetingAt: string | null;
  calendlyAccount: string | null;
  utm: { source: string | null; medium: string | null; campaign: string | null; content: string | null; term: string | null };
  canal: string | null;
  plannedBy: string | null;
  name: string;
  company: string | null;
  email: string | null;
  organizationId: string | null;
};
type Prev = Pick<GrowthRow, 'id' | 'family' | 'segment' | 'status' | 'campaign' | 'call' | 'detail'>;
interface Results {
  range: { from: string; to: string; prevFrom: string; prevTo: string };
  rows: Row[];
  previous: Prev[];
  sources: Record<string, { enabled: boolean; lastSuccessAt: string | null } | undefined>;
}
interface View { id: string; name: string; ownerId: string; shared: boolean; isDefault: boolean; filters: GrowthFilters }

const DEFAULT_FILTERS: GrowthFilters = growthFiltersSchema.parse({});
const LS_KEY = 'pg-growth-filters';
const PERIODS: Array<{ value: GrowthFilters['period']; label: string }> = [
  { value: 'month', label: 'Ce mois-ci' },
  { value: 'last_month', label: 'Mois dernier' },
  { value: '30d', label: '30 derniers jours' },
  { value: '90d', label: '90 derniers jours' },
  { value: 'quarter', label: 'Ce trimestre' },
  { value: 'year', label: 'Cette année' },
  { value: 'custom', label: 'Dates précises…' },
];
const SEGMENTS: Array<{ value: GrowthFilters['segment']; label: string }> = [
  { value: 'pharmacie', label: 'Pharmacies' },
  { value: 'association', label: 'Associations' },
  { value: 'all', label: 'Tout' },
];
const FAMILY_COLOR = Object.fromEntries(GROWTH_FAMILIES.map((f) => [f.key, f.color])) as Record<GrowthFamily, string>;
const STATUS_TONE: Record<GrowthStatus, 'brand' | 'warm' | 'danger' | 'neutral' | 'cold'> = { honore: 'brand', a_venir: 'cold', absent: 'danger', annule: 'warm', inconnu: 'neutral' };

const loadFilters = (): GrowthFilters => {
  try {
    const parsed = growthFiltersSchema.safeParse(JSON.parse(localStorage.getItem(LS_KEY) ?? 'null'));
    return parsed.success ? parsed.data : DEFAULT_FILTERS;
  } catch {
    return DEFAULT_FILTERS;
  }
};

const monthLabel = (iso: string) => new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
function periodLabel(f: GrowthFilters, range: Results['range'] | undefined): string {
  if (!range) return '';
  if (f.period === 'month' || f.period === 'last_month') return `en ${monthLabel(range.from).replace(/ \d{4}$/, '')}`;
  const to = new Date(Date.parse(range.to) - 86_400_000).toISOString();
  return `du ${fmtDate(range.from)} au ${fmtDate(to)}`;
}

export function GrowthPage() {
  const { me, can } = useAuth();
  const editor = can('admin', 'growth');
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [filters, setFilters] = useState<GrowthFilters>(loadFilters);
  const [viewId, setViewId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const set = (patch: Partial<GrowthFilters>) => setFilters((f) => ({ ...f, ...patch }));

  useEffect(() => {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(filters));
    } catch {
      /* private mode: filters simply aren't remembered */
    }
  }, [filters]);

  const views = useQuery({ queryKey: ['growth-views'], queryFn: () => api<View[]>('/api/growth/views') });
  // First visit: the default view (own first), if any.
  useEffect(() => {
    if (!views.data || viewId || localStorage.getItem(LS_KEY)) return;
    const def = views.data.find((v) => v.isDefault && v.ownerId === me.id) ?? views.data.find((v) => v.isDefault);
    if (def) {
      setViewId(def.id);
      setFilters(growthFiltersSchema.parse(def.filters));
    }
  }, [views.data, viewId, me.id]);

  const q = { period: filters.period, from: filters.from, to: filters.to, dateMode: filters.dateMode };
  const results = useQuery({
    queryKey: ['growth', q],
    queryFn: () => api<Results>('/api/growth/results', { query: q }),
    placeholderData: (p) => p,
    enabled: filters.period !== 'custom' || (!!filters.from && !!filters.to),
  });

  const pass = (r: Pick<GrowthRow, 'segment' | 'family' | 'status' | 'campaign'>) =>
    (filters.segment === 'all' || r.segment === filters.segment) &&
    (!filters.families.length || filters.families.includes(r.family)) &&
    (!filters.statuses.length || filters.statuses.includes(r.status)) &&
    (!filters.campaign || (r.campaign ?? '').toLowerCase().includes(filters.campaign.toLowerCase()));
  const rows = useMemo(() => (results.data?.rows ?? []).filter(pass), [results.data, filters]); // eslint-disable-line react-hooks/exhaustive-deps
  const prev = useMemo(() => (results.data?.previous ?? []).filter(pass), [results.data, filters]); // eslint-disable-line react-hooks/exhaustive-deps
  const agg = useMemo(() => aggregateGrowth(rows), [rows]);
  const prevByFamily = useMemo(() => {
    const m = new Map<GrowthFamily, number>();
    for (const r of prev) m.set(r.family, (m.get(r.family) ?? 0) + 1);
    return m;
  }, [prev]);

  const saveView = useMutation({
    mutationFn: (v: { name: string; shared: boolean; isDefault: boolean; id?: string }) =>
      v.id ? api<View>(`/api/growth/views/${v.id}`, { method: 'PATCH', body: { ...v, filters } }) : api<View>('/api/growth/views', { method: 'POST', body: { ...v, filters } }),
    onSuccess: (v) => {
      toast(`Vue « ${v.name} » enregistrée.`);
      setViewId(v.id);
      setSaving(false);
      qc.invalidateQueries({ queryKey: ['growth-views'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const deleteView = useMutation({
    mutationFn: (id: string) => api(`/api/growth/views/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setViewId(null);
      qc.invalidateQueries({ queryKey: ['growth-views'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const currentView = views.data?.find((v) => v.id === viewId) ?? null;
  const dirty = !!currentView && JSON.stringify(growthFiltersSchema.parse(currentView.filters)) !== JSON.stringify(filters);
  const activeFilters = filters.families.length + filters.statuses.length + (filters.campaign ? 1 : 0);

  if (results.error) return <ErrorState error={results.error} />;
  const d = results.data;
  const segLabel = SEGMENTS.find((s) => s.value === filters.segment)!.label;
  const hs = d?.sources.hubspot;
  const calendlyOn = !!(d?.sources.calendly?.enabled || d?.sources.calendly_asso?.enabled);

  return (
    <>
      <PageHeader
        title="Résultats growth"
        subtitle={
          <span className="text-[12px] text-muted">
            RDV apportés par le growth (HubSpot · Apporteur RDV){hs?.lastSuccessAt ? ` · mis à jour ${fmtAgo(hs.lastSuccessAt)}` : ''}
            {!calendlyOn && ' · statuts Calendly non branchés'}
          </span>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Menu>
              <MenuTrigger asChild>
                <Button><Bookmark size={13} /> {currentView ? currentView.name : 'Vues'}{dirty ? ' •' : ''} <ChevronDown size={12} /></Button>
              </MenuTrigger>
              <MenuContent align="end" className="w-72">
                <MenuLabel>Vues enregistrées</MenuLabel>
                {(views.data ?? []).length === 0 && <p className="px-2 py-1.5 text-[12px] text-muted">Aucune vue pour l’instant.</p>}
                {(views.data ?? []).map((v) => (
                  <MenuItem key={v.id} onSelect={() => { setViewId(v.id); setFilters(growthFiltersSchema.parse(v.filters)); }}>
                    {v.id === viewId ? <Check size={13} /> : <span className="w-[13px]" />}
                    <span className="flex-1 truncate">{v.name}</span>
                    {v.shared && <Share2 size={11} className="text-muted" />}
                    {v.isDefault && <Badge>défaut</Badge>}
                  </MenuItem>
                ))}
                <MenuSeparator />
                {currentView && dirty && (currentView.ownerId === me.id || can('admin')) && (
                  <MenuItem onSelect={() => saveView.mutate({ id: currentView.id, name: currentView.name, shared: currentView.shared, isDefault: currentView.isDefault })}><Save size={13} /> Mettre à jour « {currentView.name} »</MenuItem>
                )}
                <MenuItem onSelect={() => setSaving(true)}><Plus size={13} /> Enregistrer comme nouvelle vue</MenuItem>
                {currentView && (currentView.ownerId === me.id || can('admin')) && (
                  <MenuItem danger onSelect={async () => { if (await confirm({ title: `Supprimer la vue « ${currentView.name} » ?`, danger: true, confirmLabel: 'Supprimer' })) deleteView.mutate(currentView.id); }}><Trash2 size={13} /> Supprimer cette vue</MenuItem>
                )}
                {(currentView || activeFilters > 0) && <MenuItem onSelect={() => { setViewId(null); setFilters(DEFAULT_FILTERS); }}><RotateCcw size={13} /> Réinitialiser les filtres</MenuItem>}
              </MenuContent>
            </Menu>
            {editor && <Button variant="ghost" onClick={() => setRulesOpen(true)}><Settings2 size={13} /> Libellés</Button>}
          </div>
        }
      />

      {/* Filters: one quiet line. */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-border bg-panel p-0.5" role="radiogroup" aria-label="Segment">
          {SEGMENTS.map((s) => (
            <button key={s.value} role="radio" aria-checked={filters.segment === s.value} onClick={() => set({ segment: s.value })}
              className={cn('rounded-md px-3 py-1 text-[13px] font-medium transition-colors', filters.segment === s.value ? 'bg-brand text-white' : 'text-muted hover:text-text')}>
              {s.label}
            </button>
          ))}
        </div>
        <Select value={filters.period} onChange={(e) => set({ period: e.target.value as GrowthFilters['period'] })} aria-label="Période">
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </Select>
        {filters.period === 'custom' && (
          <span className="flex items-center gap-1">
            <Input type="date" className="w-36" value={filters.from ?? ''} onChange={(e) => set({ from: e.target.value || undefined })} aria-label="Du" />
            <span className="text-muted">→</span>
            <Input type="date" className="w-36" value={filters.to ?? ''} onChange={(e) => set({ to: e.target.value || undefined })} aria-label="Au" />
          </span>
        )}
        <Select value={filters.dateMode} onChange={(e) => set({ dateMode: e.target.value as GrowthFilters['dateMode'] })} aria-label="Date comptée" title="Date utilisée pour ranger les RDV dans la période">
          <option value="booked">Date de prise du RDV</option>
          <option value="meeting" disabled={!calendlyOn}>Date du RDV{calendlyOn ? '' : ' (Calendly à brancher)'}</option>
        </Select>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant={activeFilters ? 'primary' : 'secondary'}><Filter size={13} /> Filtres{activeFilters ? ` (${activeFilters})` : ''}</Button>
          </PopoverTrigger>
          <PopoverContent className="w-80 space-y-3">
            <div>
              <Label>Canaux</Label>
              <MultiSelect options={GROWTH_FAMILIES.map((f) => ({ value: f.key, label: f.label }))} value={filters.families} onChange={(v) => set({ families: v as GrowthFamily[] })} placeholder="Tous les canaux" />
            </div>
            <div>
              <Label>Statut du RDV (Calendly)</Label>
              <MultiSelect options={(Object.keys(GROWTH_STATUS_LABEL) as GrowthStatus[]).map((s) => ({ value: s, label: GROWTH_STATUS_LABEL[s] }))} value={filters.statuses} onChange={(v) => set({ statuses: v as GrowthStatus[] })} placeholder="Tous les statuts" />
            </div>
            <div>
              <Label>Campagne (UTM)</Label>
              <Input value={filters.campaign} onChange={(e) => set({ campaign: e.target.value })} placeholder="ex. pharma_perso_test_nov26" />
            </div>
            <label className="flex items-center justify-between text-[13px]">Comparer à la période précédente <Switch checked={filters.compare} onChange={(v) => set({ compare: v })} label="Comparer" /></label>
          </PopoverContent>
        </Popover>
        {filters.families.map((f) => (
          <button key={f} onClick={() => set({ families: filters.families.filter((x) => x !== f) })} className="inline-flex items-center gap-1 rounded-full border border-border bg-panel px-2.5 py-1 text-[12px] hover:bg-panel-2">
            <span className="size-2 rounded-full" style={{ background: FAMILY_COLOR[f] }} /> {GROWTH_FAMILY_LABEL[f]} <X size={11} />
          </button>
        ))}
      </div>

      {!d ? (
        <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-80" /></div>
      ) : d.rows.length === 0 && !hs?.lastSuccessAt ? (
        <Card><EmptyState title="Pas encore de données">Les RDV growth arrivent à la prochaine synchronisation HubSpot (toutes les 4 h, ou « Lancer maintenant » dans Connecteurs → HubSpot).</EmptyState></Card>
      ) : (
        <>
          {/* Hero: the sentence, like a slide. */}
          <section className="mb-4 rounded-xl border border-border bg-panel px-6 py-5">
            <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-brand">
              {segLabel} · {agg.total} RDV {periodLabel(filters, d.range)} · d’où ils viennent
            </p>
            <h2 className="mt-1 text-[26px] font-bold leading-tight tracking-tight md:text-[32px]">{agg.headline}</h2>
          </section>

          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
            <Kpi label="RDV" value={agg.total} prev={filters.compare ? prev.length : null} />
            <Kpi label="Taux de présence" value={agg.showRate === null ? '—' : `${Math.round(agg.showRate * 100)} %`} hint={calendlyOn ? `${agg.statuses.honore} honorés, ${agg.statuses.absent} absents` : 'Branchez Calendly'} />
            <Kpi label="Après un appel" value={rows.filter((r) => r.call).length} prev={filters.compare ? prev.filter((r) => r.call).length : null} />
            <Kpi label="Devenus clients" value={agg.customers} hint="Signés après le RDV (HubSpot)" />
            <Kpi label="Non trackés" value={rows.filter((r) => r.family === 'non_tracke').length} hint="À corriger : UTM absent" warn={rows.some((r) => r.family === 'non_tracke')} />
          </div>

          {agg.total === 0 ? (
            <Card><EmptyState title="Aucun RDV avec ces filtres">Changez la période ou le segment.</EmptyState></Card>
          ) : (
            <>
              <div className="mb-4 grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                <Card title="Répartition par canal">
                  <Donut agg={agg} prevByFamily={filters.compare ? prevByFamily : null} onPick={(f) => set({ families: filters.families.includes(f) ? filters.families.filter((x) => x !== f) : [f] })} />
                </Card>
                <Card title="Par semaine">
                  <Weekly agg={agg} />
                </Card>
              </div>
              <Card title="D’où viennent les RDV" className="mb-4">
                <Flow agg={agg} onPick={(f) => set({ families: [f] })} />
              </Card>
              {(filters.families.length === 0 || filters.families.includes('outbound')) && <LemlistCard filters={filters} editor={editor} />}
              <MeetingsList rows={rows} editor={editor} onEdit={setEditing} />
            </>
          )}
        </>
      )}

      <SaveViewDialog open={saving} onClose={() => setSaving(false)} onSave={(v) => saveView.mutate(v)} pending={saveView.isPending} />
      {editor && <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />}
      {editing && <OverrideDialog row={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function Kpi({ label, value, prev, hint, warn }: { label: string; value: number | string; prev?: number | null; hint?: string; warn?: boolean }) {
  const delta = typeof value === 'number' && prev !== null && prev !== undefined && prev > 0 ? Math.round(((value - prev) / prev) * 100) : null;
  return (
    <div className={cn('rounded-xl border bg-panel px-4 py-3', warn ? 'border-warm/50' : 'border-border')}>
      <p className="text-[12px] text-muted">{label}</p>
      <p className="tabular mt-0.5 flex items-baseline gap-2 text-[24px] font-semibold">
        {value}
        {delta !== null && (
          <span className={cn('inline-flex items-center text-[12px] font-medium', delta >= 0 ? 'text-brand' : 'text-danger')} title={`Période précédente : ${prev}`}>
            {delta >= 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}{Math.abs(delta)} %
          </span>
        )}
      </p>
      {hint && <p className="text-[11px] text-muted">{hint}</p>}
    </div>
  );
}

// ─── Donut ────────────────────────────────────────────────────────────────────
function Donut({ agg, prevByFamily, onPick }: { agg: GrowthAggregate; prevByFamily: Map<GrowthFamily, number> | null; onPick: (f: GrowthFamily) => void }) {
  return (
    <div className="flex flex-col items-center gap-4 p-4 sm:flex-row">
      <div className="relative size-52 shrink-0">
        <ResponsiveContainer>
          <PieChart>
            <Pie data={agg.families} dataKey="count" nameKey="label" innerRadius="62%" outerRadius="100%" paddingAngle={2} stroke="none" isAnimationActive={false} onClick={(e: { key?: GrowthFamily; payload?: { key: GrowthFamily } }) => onPick((e.payload?.key ?? e.key)!)}>
              {agg.families.map((f) => <Cell key={f.key} fill={f.color} className="cursor-pointer outline-none" />)}
            </Pie>
            <RTooltip formatter={(v: number, n: string) => [`${v} RDV`, n]} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div><p className="tabular text-[34px] font-bold leading-none">{agg.total}</p><p className="text-[12px] text-muted">RDV</p></div>
        </div>
      </div>
      <ul className="w-full space-y-1.5">
        {agg.families.map((f) => {
          const p = prevByFamily?.get(f.key) ?? 0;
          const delta = prevByFamily ? f.count - p : null;
          return (
            <li key={f.key}>
              <button onClick={() => onPick(f.key)} className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-panel-2">
                <span className="size-2.5 shrink-0 rounded-sm" style={{ background: f.color }} />
                <span className="flex-1">{f.label}</span>
                <span className="tabular font-semibold">{f.count}</span>
                <span className="tabular w-11 text-right text-muted">{f.pct} %</span>
                {delta !== null && <span className={cn('tabular w-10 text-right text-[11px]', delta > 0 ? 'text-brand' : delta < 0 ? 'text-danger' : 'text-muted')}>{delta > 0 ? '+' : ''}{delta}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─── Weekly stacked bars ──────────────────────────────────────────────────────
function Weekly({ agg }: { agg: GrowthAggregate }) {
  const data = agg.weekly.map((w) => ({ ...w, label: new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(new Date(w.week)) }));
  return (
    <div className="h-64 p-3">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
          <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} stroke="var(--muted)" />
          <RTooltip cursor={{ fill: 'var(--panel-2)' }} labelFormatter={(l) => `Semaine du ${l}`} />
          {GROWTH_FAMILIES.filter((f) => agg.families.some((x) => x.key === f.key)).map((f, i, arr) => (
            <Bar key={f.key} dataKey={f.key} name={f.label} stackId="a" fill={f.color} radius={i === arr.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ─── Flow (Sankey-like), drawn by hand to match the slide ─────────────────────
interface FlowItem { family: GrowthFamily; color: string; count: number; label: string; sub: string; call: boolean }

/** « SEO · Google » + « SEO · Bing » → one line « SEO · Google 35, Bing 2 ». */
function flowItems(agg: GrowthAggregate): Map<GrowthFamily, FlowItem[]> {
  const out = new Map<GrowthFamily, FlowItem[]>();
  for (const f of agg.families) {
    const groups = new Map<string, { count: number; call: boolean; subs: Array<[string, number]> }>();
    for (const d of f.details) {
      const [head, ...rest] = d.label.split(' · ');
      const key = rest.length ? head! : d.label;
      const g = groups.get(key) ?? { count: 0, call: false, subs: [] };
      g.count += d.count;
      g.call ||= d.call;
      if (rest.length) g.subs.push([rest.join(' · '), d.count]);
      groups.set(key, g);
    }
    out.set(
      f.key,
      [...groups.entries()]
        .map(([label, g]) => ({ family: f.key, color: f.color, count: g.count, label, call: g.call, sub: g.subs.length ? g.subs.sort((a, b) => b[1] - a[1]).map(([s, n]) => (g.subs.length > 1 ? `${s} ${n}` : s)).join(', ') : '' }))
        .sort((a, b) => b.count - a.count),
    );
  }
  return out;
}

function Flow({ agg, onPick }: { agg: GrowthAggregate; onPick: (f: GrowthFamily) => void }) {
  const items = flowItems(agg);
  const W = 1100;
  const colX = { total: 120, mid: 330, midW: 240, right: 720 };
  /** Rough width of a label at 15 px (enough to keep the APPEL pill clear of the text). */
  const textW = (s: string) => s.length * 8.2;
  const n = [...items.values()].reduce((s, l) => s + l.length, 0);
  const ROW = 34;
  const H = Math.max(260, n * ROW + agg.families.length * 18 + 40);
  const usable = H - 40 - (n - 1) * 8 - (agg.families.length - 1) * 18;
  const k = Math.max(0.6, usable / Math.max(1, agg.total)); // px per meeting on the right
  // Right column: one bar per item, min height 6.
  let y = 20;
  const right: Array<FlowItem & { y: number; h: number }> = [];
  const famSpan = new Map<GrowthFamily, { top: number; bottom: number }>();
  for (const f of agg.families) {
    const top = y;
    for (const it of items.get(f.key) ?? []) {
      const h = Math.max(6, it.count * k);
      right.push({ ...it, y, h });
      y += Math.max(h, 24) + 8;
    }
    famSpan.set(f.key, { top, bottom: y - 8 });
    y += 18;
  }
  const height = Math.max(H, y + 10);
  // Middle boxes centred on their items; left bar contiguous.
  const totalH = Math.min(height - 40, agg.total * k * 0.9 + 40);
  const leftTop = (height - totalH) / 2;
  let ly = leftTop;
  const mids = agg.families.map((f) => {
    const span = famSpan.get(f.key)!;
    const h = Math.max(34, Math.min(span.bottom - span.top, f.count * k));
    const my = (span.top + span.bottom) / 2 - h / 2;
    const lh = (f.count / agg.total) * totalH;
    const seg = { y: ly, h: lh };
    ly += lh;
    return { ...f, my, h, seg };
  });
  const band = (x1: number, y1: number, h1: number, x2: number, y2: number, h2: number) => {
    const c = (x1 + x2) / 2;
    return `M${x1},${y1} C${c},${y1} ${c},${y2} ${x2},${y2} L${x2},${y2 + h2} C${c},${y2 + h2} ${c},${y1 + h1} ${x1},${y1 + h1} Z`;
  };
  return (
    <div className="overflow-x-auto p-3">
      <svg viewBox={`0 0 ${W + 60} ${height}`} className="h-auto w-full min-w-[720px]" role="img" aria-label="Flux des RDV par canal et par source">
        {/* total */}
        <text x={colX.total - 18} y={height / 2 + 6} textAnchor="end" className="fill-[var(--text)]" fontSize="46" fontWeight="800">{agg.total}</text>
        <text x={colX.total - 18} y={height / 2 + 30} textAnchor="end" className="fill-[var(--muted)]" fontSize="14">RDV</text>
        <rect x={colX.total} y={leftTop} width={12} height={totalH} rx={3} className="fill-[var(--text)]" />
        {mids.map((m) => {
          // left → middle
          const links = [<path key="l" d={band(colX.total + 12, m.seg.y, m.seg.h, colX.mid, m.my, m.h)} fill={m.color} opacity={0.28} />];
          // middle → right, slices of the box proportional to each item
          let sy = m.my;
          const its = right.filter((r) => r.family === m.key);
          const sum = its.reduce((s, r) => s + r.count, 0) || 1;
          for (const r of its) {
            const sh = (r.count / sum) * m.h;
            links.push(<path key={r.label} d={band(colX.mid + colX.midW, sy, sh, colX.right, r.y, r.h)} fill={m.color} opacity={0.22} />);
            sy += sh;
          }
          return (
            <g key={m.key} className="cursor-pointer" onClick={() => onPick(m.key)}>
              {links}
              <rect x={colX.mid} y={m.my} width={colX.midW} height={m.h} rx={10} fill={m.color} />
              <text x={colX.mid + 16} y={m.my + m.h / 2 + 5} fill="#fff" fontSize="16" fontWeight="700">{m.label}</text>
              <text x={colX.mid + colX.midW - 14} y={m.my + m.h / 2 + 5} fill="#fff" fontSize="14" textAnchor="end" opacity={0.95}>{m.count} · {m.pct} %</text>
            </g>
          );
        })}
        {right.map((r) => (
          <g key={`${r.family}-${r.label}`}>
            <rect x={colX.right} y={r.y} width={9} height={r.h} rx={2} fill={r.color} />
            <text x={colX.right + 22} y={r.y + Math.max(r.h, 18) / 2 + 5} fontSize="15" className="fill-[var(--text)]">
              <tspan fontWeight="700">{r.count}</tspan> {r.label}
              {r.sub && <tspan className="fill-[var(--muted)]"> · {r.sub}</tspan>}
            </text>
            {r.call && (
              <g transform={`translate(${Math.max(W - 86, colX.right + 22 + textW(`${r.count} ${r.label}${r.sub ? ` · ${r.sub}` : ''}`) + 14)}, ${r.y + Math.max(r.h, 18) / 2 - 11})`}>
                <rect width={80} height={22} rx={11} fill="#8b7cf8" />
                <text x={40} y={15} textAnchor="middle" fill="#fff" fontSize="11" fontWeight="700" letterSpacing="0.5">APPEL</text>
              </g>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}

// ─── lemlist campaigns ────────────────────────────────────────────────────────
interface Camp { id: string; name: string; status: string; contacted: number; delivered: number; opened: number; replied: number; interested: number; meetingBooked: number; bounced: number; unsubscribed: number; growthMeetings: number; linkedUtm: string[] }
function LemlistCard({ filters, editor }: { filters: GrowthFilters; editor: boolean }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const q = { period: filters.period, from: filters.from, to: filters.to };
  const lem = useQuery({ queryKey: ['growth-lemlist', q], queryFn: () => api<{ computedAt: string; utmCampaigns: string[]; campaigns: Camp[] }>('/api/growth/lemlist', { query: q }), enabled: open, staleTime: 10 * 60_000 });
  const link = useMutation({
    mutationFn: (v: { id: string; utm: string[] }) => api(`/api/growth/lemlist-map/${encodeURIComponent(v.id)}`, { method: 'PUT', body: { utm: v.utm } }),
    onSuccess: () => { toast('Campagne reliée à ses UTM.'); qc.invalidateQueries({ queryKey: ['growth-lemlist'] }); },
    onError: (e) => toast(e.message, 'error'),
  });
  const rate = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10} %` : '—');
  return (
    <Card
      title="Campagnes outbound (lemlist)"
      className="mb-4"
      action={!open ? <Button size="sm" onClick={() => setOpen(true)}>Afficher les campagnes</Button> : lem.data ? <span className="text-[11px] text-muted">calculé {fmtAgo(lem.data.computedAt)}</span> : null}
    >
      {!open ? (
        <p className="px-4 py-3 text-[12px] text-muted">Envois, réponses et RDV par campagne sur la période (lecture lemlist, environ 10 s).</p>
      ) : lem.isLoading ? (
        <div className="p-3"><Skeleton className="h-24" /></div>
      ) : lem.error ? (
        <p className="px-4 py-3 text-[13px] text-danger">{(lem.error as Error).message}</p>
      ) : !lem.data?.campaigns.length ? (
        <p className="px-4 py-3 text-[13px] text-muted">Aucune activité lemlist sur la période.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
              <tr><th className="px-4 py-2">Campagne</th><th className="px-2 py-2 text-right">Contactés</th><th className="px-2 py-2 text-right">Réponses</th><th className="px-2 py-2 text-right">Taux</th><th className="px-2 py-2 text-right" title="RDV marqués dans lemlist">RDV lemlist</th><th className="px-4 py-2 text-right" title="RDV growth HubSpot venus de cette campagne (via l’UTM campagne du lien Calendly)">RDV growth</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lem.data.campaigns.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-2"><p className="font-medium">{c.name}</p><p className="text-[11px] text-muted">{c.status}</p></td>
                  <td className="tabular px-2 py-2 text-right">{c.contacted}</td>
                  <td className="tabular px-2 py-2 text-right">{c.replied}</td>
                  <td className="tabular px-2 py-2 text-right">{rate(c.replied, c.contacted)}</td>
                  <td className="tabular px-2 py-2 text-right">{c.meetingBooked || '—'}</td>
                  <td className="px-4 py-2 text-right">
                    <span className="tabular font-semibold">{c.growthMeetings || '—'}</span>
                    {editor && (
                      <MultiSelect
                        className="ml-auto mt-1 w-56"
                        options={[...new Set([...(lem.data?.utmCampaigns ?? []), ...c.linkedUtm])].map((u) => ({ value: u, label: u }))}
                        value={c.linkedUtm}
                        onChange={(v) => link.mutate({ id: c.id, utm: v })}
                        placeholder="Relier à un UTM…"
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ─── List of meetings ─────────────────────────────────────────────────────────
function MeetingsList({ rows, editor, onEdit }: { rows: Row[]; editor: boolean; onEdit: (r: Row) => void }) {
  const [limit, setLimit] = useState(25);
  return (
    <Card title={`Les RDV (${rows.length})`}>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="text-left text-[11px] uppercase tracking-wide text-muted">
            <tr><th className="px-4 py-2">Contact</th><th className="px-2 py-2">Pris le</th><th className="px-2 py-2">Source</th><th className="px-2 py-2">Statut</th><th className="px-4 py-2" /></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.slice(0, limit).map((r) => (
              <tr key={r.id} className="align-top">
                <td className="px-4 py-2">
                  <p className="font-medium">{r.organizationId && r.company ? <OrgLink id={r.organizationId} name={r.company} /> : (r.company ?? r.name)}</p>
                  <p className="text-[11px] text-muted">{r.company ? r.name : r.email}{r.segment === 'association' ? ' · association' : ''}</p>
                </td>
                <td className="whitespace-nowrap px-2 py-2">{fmtDate(r.bookedAt)}{r.meetingAt && <p className="text-[11px] text-muted">RDV {fmtDate(r.meetingAt)}</p>}</td>
                <td className="px-2 py-2">
                  <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: FAMILY_COLOR[r.family] }} />{r.detail}{r.call && <Phone size={11} className="text-[#8b7cf8]" aria-label="Après un appel" />}{r.overridden && <Badge>corrigé</Badge>}</span>
                  <p className="max-w-md truncate text-[11px] text-muted" title={r.evidence}>{r.evidence}</p>
                </td>
                <td className="px-2 py-2">{r.status !== 'inconnu' ? <Badge tone={STATUS_TONE[r.status]}>{GROWTH_STATUS_LABEL[r.status]}</Badge> : <span className="text-muted">—</span>}{r.customer && <Badge tone="brand" className="ml-1">client</Badge>}</td>
                <td className="px-4 py-2 text-right">{editor && <Button size="sm" variant="ghost" onClick={() => onEdit(r)} aria-label={`Corriger la source de ${r.name}`}><Pencil size={12} /></Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <div className="border-t border-border p-2 text-center"><Button size="sm" onClick={() => setLimit((l) => l + 50)}>Afficher 50 RDV de plus</Button></div>}
    </Card>
  );
}

// ─── Dialogs ──────────────────────────────────────────────────────────────────
function SaveViewDialog({ open, onClose, onSave, pending }: { open: boolean; onClose: () => void; onSave: (v: { name: string; shared: boolean; isDefault: boolean }) => void; pending: boolean }) {
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Enregistrer la vue" description="Les filtres actuels (segment, période, canaux, statuts, campagne) sont gardés sous ce nom."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!name.trim() || pending} onClick={() => onSave({ name: name.trim(), shared, isDefault })}>Enregistrer</Button></>}>
      <div className="space-y-3">
        <div><Label>Nom</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Pharmacies · mois en cours" autoFocus /></div>
        <label className="flex items-center justify-between text-[13px]">Partager avec l’équipe <Switch checked={shared} onChange={setShared} label="Partager" /></label>
        <label className="flex items-center justify-between text-[13px]">Vue par défaut à l’ouverture <Switch checked={isDefault} onChange={setIsDefault} label="Par défaut" /></label>
      </div>
    </Dialog>
  );
}

function OverrideDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [family, setFamily] = useState<GrowthFamily>(row.family);
  const [detail, setDetail] = useState(row.detail);
  const [call, setCall] = useState(row.call);
  const save = useMutation({
    mutationFn: (override: { family: GrowthFamily; detail: string; call: boolean } | null) => api(`/api/growth/meetings/${row.id}`, { method: 'PATCH', body: { override } }),
    onSuccess: () => { toast('Source mise à jour.'); qc.invalidateQueries({ queryKey: ['growth'] }); onClose(); },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Corriger la source · ${row.company ?? row.name}`} description={row.evidence}
      footer={<>
        {row.overridden && <Button variant="ghost" onClick={() => save.mutate(null)}>Revenir à l’automatique</Button>}
        <Button variant="ghost" onClick={onClose}>Annuler</Button>
        <Button variant="primary" disabled={!detail.trim() || save.isPending} onClick={() => save.mutate({ family, detail: detail.trim(), call })}>Enregistrer</Button>
      </>}>
      <div className="space-y-3">
        <div><Label>Canal</Label><Select className="w-full" value={family} onChange={(e) => setFamily(e.target.value as GrowthFamily)}>{GROWTH_FAMILIES.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select></div>
        <div><Label>Détail</Label><Input value={detail} onChange={(e) => setDetail(e.target.value)} /></div>
        <label className="flex items-center justify-between text-[13px]">RDV obtenu après un appel <Switch checked={call} onChange={setCall} label="Appel" /></label>
        <p className="text-[11px] text-muted">La correction reste dans l’outil (tracée dans le journal) : rien n’est modifié dans HubSpot.</p>
      </div>
    </Dialog>
  );
}

function RulesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['growth-rules'], queryFn: () => api<{ rules: GrowthRule[]; defaults: GrowthRule[] }>('/api/growth/rules'), enabled: open });
  const [rules, setRules] = useState<GrowthRule[] | null>(null);
  useEffect(() => { if (q.data && open) setRules(q.data.rules); }, [q.data, open]);
  const save = useMutation({
    mutationFn: (r: GrowthRule[]) => api('/api/growth/rules', { method: 'PUT', body: { rules: r } }),
    onSuccess: () => { toast('Libellés enregistrés.'); qc.invalidateQueries({ queryKey: ['growth'] }); qc.invalidateQueries({ queryKey: ['growth-rules'] }); onClose(); },
    onError: (e) => toast(e.message, 'error'),
  });
  const upd = (i: number, patch: Partial<GrowthRule>) => setRules((rs) => rs!.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const list = (v: string) => { const a = v.split(',').map((s) => s.trim()).filter(Boolean); return a.length ? a : undefined; };
  const move = (i: number, d: -1 | 1) => setRules((rs) => { const c = [...rs!]; const [x] = c.splice(i, 1); c.splice(i + d, 0, x!); return c; });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Libellés du détail"
      description="Chaque RDV prend le libellé de la première règle qui lui correspond (de haut en bas). Conditions sur les UTM Calendly : laissez vide pour « peu importe ». {source}, {campaign}, {content} et {step} (M1, M2…) sont remplacés."
      footer={<><Button variant="ghost" onClick={() => setRules(DEFAULT_GROWTH_RULES)}><RotateCcw size={13} /> Règles d’origine</Button><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!rules || save.isPending} onClick={() => save.mutate(rules!)}>Enregistrer</Button></>}>
      {!rules ? <Skeleton className="h-40" /> : (
        <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
          {rules.map((r, i) => (
            <div key={`${r.id}-${i}`} className="grid grid-cols-12 items-center gap-1.5 rounded-md border border-border p-2 text-[12px]">
              <Input className="col-span-12 sm:col-span-4" value={r.label} onChange={(e) => upd(i, { label: e.target.value })} aria-label="Libellé" />
              <Input className="col-span-6 sm:col-span-2" value={(r.canal ?? []).join(', ')} placeholder="canal" title="Canal HubSpot (site_seo, outbound…)" onChange={(e) => upd(i, { canal: list(e.target.value) })} />
              <Input className="col-span-6 sm:col-span-2" value={(r.medium ?? []).join(', ')} placeholder="utm_medium" onChange={(e) => upd(i, { medium: list(e.target.value) })} />
              <Input className="col-span-6 sm:col-span-2" value={r.campaignContains ?? ''} placeholder="campagne contient" onChange={(e) => upd(i, { campaignContains: e.target.value || undefined })} />
              <label className="col-span-3 flex items-center gap-1 sm:col-span-1" title="RDV obtenu après un appel"><input type="checkbox" checked={!!r.call} onChange={(e) => upd(i, { call: e.target.checked || undefined })} /> Appel</label>
              <span className="col-span-3 flex justify-end gap-0.5 sm:col-span-1">
                <button className="rounded px-1 hover:bg-panel-2 disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter">↑</button>
                <button className="rounded px-1 hover:bg-panel-2 disabled:opacity-30" disabled={i === rules.length - 1} onClick={() => move(i, 1)} aria-label="Descendre">↓</button>
                <button className="rounded px-1 text-danger hover:bg-panel-2" onClick={() => setRules(rules.filter((_, j) => j !== i))} aria-label="Supprimer">✕</button>
              </span>
            </div>
          ))}
          <Button size="sm" onClick={() => setRules([...rules, { id: `r${Date.now().toString(36)}`, label: 'Nouveau libellé' }])}><Plus size={12} /> Ajouter une règle</Button>
        </div>
      )}
    </Dialog>
  );
}

