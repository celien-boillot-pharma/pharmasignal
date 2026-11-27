import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, BookOpen, ListFilter, MoreHorizontal, Pencil, Plus, RefreshCw, Send, Sparkles, Trash2, Users, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip as RTooltip, XAxis } from 'recharts';
import { describeCondition, emptyGroup, listDefinitionSchema, type GroupNode, type ListDefinition, type Playbook } from '@pg/shared';
import { ConditionBuilder, useDescribe } from '@/components/ConditionBuilder';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Sheet, Switch, Tabs, useConfirm } from '@/components/primitives';
import { Badge, Button, Card, Dialog, EMAIL_STATUS, EmptyState, ErrorState, Input, Label, Meter, PageHeader, Pagination, Select, Skeleton, TemperatureBadge, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import type { Page, Temperature } from '@/lib/types';
import { fmtAgo, fmtDateTime } from '@/lib/utils';

export interface ListRow {
  id: string;
  name: string;
  description: string;
  definition: ListDefinition;
  refresh: 'manual' | 'every_run';
  lemlistCampaignId: string | null;
  campaignName: string | null;
  updatedAt: string;
  members: number;
  enteredWeek: number;
  batches: number;
  scenarioName?: string | null;
}
interface Member {
  id: string;
  name: string;
  city: string | null;
  department: string | null;
  fit: number | null;
  intent: number | null;
  total: number | null;
  temperature: Temperature | null;
  topSignalKey: string | null;
  enteredAt: string;
  contactName: string | null;
  emailStatus: string | null;
}
export interface Campaign {
  id: string;
  name: string;
  steps?: number;
  status?: string;
}

export const useCampaigns = () => useQuery({ queryKey: ['campaigns'], queryFn: () => api<{ mock: boolean; campaigns: Campaign[] }>('/api/lemlist/campaigns'), staleTime: 5 * 60_000 });

export function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const blankDefinition = (): ListDefinition => ({ condition: emptyGroup('and'), excludeSuppressed: true, requireContact: true, sort: 'total', limit: null });

// ─── Editor ────────────────────────────────────────────────────────────────────
export function ListEditor({ open, onOpenChange, initial, onSaved }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  initial: { id?: string; name: string; description: string; definition: ListDefinition; lemlistCampaignId: string | null; warning?: string };
  onSaved?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const describe = useDescribe();
  const campaigns = useCampaigns();
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [def, setDef] = useState<ListDefinition>(initial.definition);
  const [campaign, setCampaign] = useState(initial.lemlistCampaignId ?? '');
  useEffect(() => {
    if (open) {
      setName(initial.name);
      setDescription(initial.description);
      setDef(structuredClone(initial.definition));
      setCampaign(initial.lemlistCampaignId ?? '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const debounced = useDebounced(def);
  const check = listDefinitionSchema.safeParse(debounced);
  const incomplete = check.success ? null : (check.error.issues[0]?.message ?? 'Condition incomplète');
  const preview = useQuery({
    queryKey: ['list-preview', debounced],
    queryFn: () => api<{ count: number; sample: Member[] }>('/api/lists/preview', { method: 'POST', body: { definition: debounced } }),
    enabled: open && !incomplete,
    placeholderData: keepPreviousData,
    retry: false,
  });

  const save = useMutation({
    mutationFn: () => {
      const body = { name, description, definition: def, lemlistCampaignId: campaign || null };
      return initial.id
        ? api<{ id: string }>(`/api/lists/${initial.id}`, { method: 'PATCH', body })
        : api<{ id: string }>('/api/lists', { method: 'POST', body });
    },
    onSuccess: (r) => {
      toast(initial.id ? 'Liste mise à jour.' : 'Liste créée et calculée.');
      qc.invalidateQueries({ queryKey: ['lists'] });
      qc.invalidateQueries({ queryKey: ['list'] });
      onOpenChange(false);
      onSaved?.(r.id);
    },
    onError: (e) => toast(e.message, 'error'),
  });

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      width={820}
      title={initial.id ? 'Modifier la liste' : 'Nouvelle liste dynamique'}
      description="Les officines entrent et sortent automatiquement de la liste à chaque cycle, selon ces conditions."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Annuler</Button>
          <Button variant="primary" disabled={name.trim().length < 2 || save.isPending || !!incomplete} onClick={() => save.mutate()}>
            {save.isPending ? 'Enregistrement…' : initial.id ? 'Enregistrer' : 'Créer la liste'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {initial.warning && (
          <div className="flex gap-2 rounded-md border border-warm/40 bg-warm-soft px-3 py-2 text-[13px] text-warm">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {initial.warning}
          </div>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <Label>Nom</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Nouveaux titulaires Rhône-Alpes" autoFocus />
          </div>
          <div>
            <Label>Campagne lemlist par défaut</Label>
            <Select className="w-full" value={campaign} onChange={(e) => setCampaign(e.target.value)}>
              <option value="">— Aucune —</option>
              {campaigns.data?.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <div className="md:col-span-2">
            <Label>Description</Label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="À quoi sert cette liste ?" />
          </div>
        </div>

        <div>
          <p className="mb-2 text-[13px] font-semibold">Conditions</p>
          <ConditionBuilder value={def.condition as GroupNode} onChange={(condition) => setDef({ ...def, condition })} />
        </div>

        <div className="grid gap-3 rounded-lg border border-border p-3 md:grid-cols-2">
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span>
              Exclure les officines blacklistées
              <span className="block text-[11px] text-muted">Recommandé. Désactivez uniquement pour un usage interne.</span>
            </span>
            <Switch checked={def.excludeSuppressed} onChange={(v) => setDef({ ...def, excludeSuppressed: v })} label="Exclure les blacklistées" />
          </label>
          <label className="flex items-center justify-between gap-3 text-[13px]">
            <span>
              Titulaire joignable par email uniquement
              <span className="block text-[11px] text-muted">Email valide ou risqué.</span>
            </span>
            <Switch checked={def.requireContact} onChange={(v) => setDef({ ...def, requireContact: v })} label="Titulaire joignable" />
          </label>
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span>Trier par</span>
            <Select aria-label="Trier par" value={def.sort} onChange={(e) => setDef({ ...def, sort: e.target.value as ListDefinition['sort'] })}>
              <option value="total">Score global</option>
              <option value="intent">Intent</option>
              <option value="fit">Fit</option>
              <option value="signal_at">Signal le plus récent</option>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span>Limiter à</span>
            <Input type="number" min={1} className="w-28" aria-label="Limiter à" placeholder="illimité" value={def.limit ?? ''} onChange={(e) => setDef({ ...def, limit: e.target.value ? Math.max(1, Number(e.target.value)) : null })} />
          </div>
        </div>

        <Card title={<span className="flex items-center gap-2"><Sparkles size={14} className="text-brand" /> Aperçu en direct</span>} action={preview.isFetching ? <span className="text-xs text-muted">calcul…</span> : null}>
          {incomplete ? (
            <p className="p-4 text-[13px] text-muted">Complétez la condition pour voir l’aperçu — {incomplete}.</p>
          ) : preview.isError ? (
            <p className="p-4 text-[13px] text-danger">{preview.error.message}</p>
          ) : (
            <div className="p-4">
              <p className="text-[13px]">
                <span className="tabular text-2xl font-semibold">{preview.data?.count.toLocaleString('fr-FR') ?? '…'}</span>{' '}
                <span className="text-muted">officines correspondent</span>
              </p>
              <p className="mt-1 text-xs text-muted">{describeCondition(def.condition, describe)}</p>
              <ul className="mt-3 divide-y divide-border rounded-md border border-border">
                {preview.data?.sample.slice(0, 8).map((m) => (
                  <li key={m.id} className="flex items-center gap-3 px-3 py-1.5 text-[13px]">
                    <span className="min-w-0 flex-1 truncate">{m.name}</span>
                    <span className="text-xs text-muted">{m.city}</span>
                    <TemperatureBadge value={m.temperature} />
                    <span className="tabular w-6 text-right font-semibold">{m.total}</span>
                  </li>
                ))}
                {preview.data && preview.data.sample.length === 0 && <li className="px-3 py-3 text-center text-[13px] text-muted">Aucune officine.</li>}
              </ul>
            </div>
          )}
        </Card>
      </div>
    </Sheet>
  );
}

// ─── Prepare send dialog ───────────────────────────────────────────────────────
export function PrepareSendDialog({ list, open, onOpenChange }: { list: Pick<ListRow, 'id' | 'name' | 'lemlistCampaignId' | 'members'> | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const campaigns = useCampaigns();
  const [campaign, setCampaign] = useState('');
  useEffect(() => {
    if (open) setCampaign(list?.lemlistCampaignId ?? campaigns.data?.campaigns[0]?.id ?? '');
  }, [open, list, campaigns.data]);
  const m = useMutation({
    mutationFn: () => api<{ id: string; items: number }>('/api/push-batches', { method: 'POST', body: { listId: list!.id, lemlistCampaignId: campaign } }),
    onSuccess: (r) => {
      toast(`Envoi préparé : ${r.items} contacts à revoir.`);
      qc.invalidateQueries({ queryKey: ['batches'] });
      onOpenChange(false);
      navigate({ to: '/envois/$id', params: { id: r.id } });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Préparer un envoi"
      description={list ? `« ${list.name} » — ${list.members} officines. Les variables seront générées contact par contact, puis soumises à votre validation. Rien n’est envoyé à ce stade.` : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Annuler</Button>
          <Button variant="primary" disabled={!campaign || m.isPending} onClick={() => m.mutate()}>
            <Send size={14} /> {m.isPending ? 'Préparation…' : 'Préparer pour revue'}
          </Button>
        </>
      }
    >
      <Label>Campagne lemlist</Label>
      <Select className="w-full" value={campaign} onChange={(e) => setCampaign(e.target.value)}>
        {campaigns.data?.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}{c.steps ? ` (${c.steps} étapes)` : c.status ? ` · ${c.status}` : ""}</option>)}
      </Select>
      {campaigns.data?.mock && <p className="mt-2 text-xs text-muted">Campagnes simulées : le connecteur lemlist n’est pas encore branché.</p>}
    </Dialog>
  );
}

// ─── Index page ────────────────────────────────────────────────────────────────
export function ListsPage({ search = {} }: { search?: { new?: number; tab?: 'lists' | 'playbooks' } }) {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const describe = useDescribe();
  const confirm = useConfirm();
  const [tab, setTab] = useState<'lists' | 'playbooks'>(search.tab ?? 'lists');
  const [editing, setEditing] = useState<Parameters<typeof ListEditor>[0]['initial'] | null>(null);
  useEffect(() => {
    if (search.tab) setTab(search.tab);
    if (search.new && editor) setEditing({ name: '', description: '', definition: blankDefinition(), lemlistCampaignId: null });
    if (search.new || search.tab) navigate({ to: '/listes', search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.new, search.tab]);
  const [sending, setSending] = useState<ListRow | null>(null);
  const lists = useQuery({ queryKey: ['lists'], queryFn: () => api<ListRow[]>('/api/lists') });
  const playbooks = useQuery({ queryKey: ['playbooks'], queryFn: () => api<Playbook[]>('/api/lists/playbooks') });
  const refresh = useMutation({
    mutationFn: (id: string) => api<{ entered: number; exited: number; total: number }>(`/api/lists/${id}/refresh`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(`Liste rafraîchie : ${r.total} membres (+${r.entered} / −${r.exited}).`);
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/lists/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Liste supprimée.');
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
  });

  return (
    <>
      <PageHeader
        title="Listes"
        subtitle="Segments dynamiques d’officines, recalculés à chaque cycle. Une liste alimente un envoi après validation humaine."
        actions={editor && <Button variant="primary" onClick={() => setEditing({ name: '', description: '', definition: blankDefinition(), lemlistCampaignId: null })}><Plus size={14} /> Nouvelle liste</Button>}
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'lists', label: 'Mes listes', count: lists.data?.length },
          { value: 'playbooks', label: <span className="flex items-center gap-1.5"><BookOpen size={13} /> Playbooks</span>, count: playbooks.data?.length },
        ]}
      />

      {tab === 'lists' &&
        (lists.error ? (
          <ErrorState error={lists.error} />
        ) : !lists.data ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-40" />)}</div>
        ) : lists.data.length === 0 ? (
          <Card>
            <EmptyState title="Aucune liste" icon={<ListFilter size={20} />}>
              Créez une liste à partir de zéro ou d’un playbook prêt à l’emploi.
            </EmptyState>
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {lists.data.map((l) => (
              <Card key={l.id} className="flex flex-col transition-colors hover:border-brand/40">
                <div className="flex items-start gap-2 p-4 pb-2">
                  <Link to="/listes/$id" params={{ id: l.id }} className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 font-semibold hover:text-brand">
                      <span className="truncate">{l.name}</span>
                      {l.scenarioName && <Badge tone="brand"><Workflow size={10} /> scénario</Badge>}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted">{l.description || describeCondition(l.definition.condition, describe)}</p>
                  </Link>
                  {editor && (
                    <Menu>
                      <MenuTrigger asChild>
                        <button className="grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2" aria-label="Actions"><MoreHorizontal size={15} /></button>
                      </MenuTrigger>
                      <MenuContent>
                        <MenuItem onSelect={() => setSending(l)}><Send size={13} /> Préparer un envoi</MenuItem>
                        {l.scenarioName ? (
                          <MenuItem onSelect={() => navigate({ to: '/scenarios' })}><Workflow size={13} /> Modifier dans le scénario</MenuItem>
                        ) : (
                          <MenuItem onSelect={() => setEditing({ id: l.id, name: l.name, description: l.description, definition: l.definition, lemlistCampaignId: l.lemlistCampaignId })}><Pencil size={13} /> Modifier</MenuItem>
                        )}
                        <MenuItem onSelect={() => refresh.mutate(l.id)}><RefreshCw size={13} /> Rafraîchir maintenant</MenuItem>
                        <MenuSeparator />
                        <MenuItem danger onSelect={async () => (await confirm({ title: `Supprimer « ${l.name} » ?`, description: 'La liste disparaît, l’historique des envois est conservé.', confirmLabel: 'Supprimer', danger: true })) && remove.mutate(l.id)}><Trash2 size={13} /> Supprimer</MenuItem>
                      </MenuContent>
                    </Menu>
                  )}
                </div>
                <div className="mt-auto flex items-end justify-between px-4 pb-4">
                  <div>
                    <p className="tabular text-2xl font-semibold">{l.members.toLocaleString('fr-FR')}</p>
                    <p className="text-[11px] text-muted">membres · +{l.enteredWeek} cette semaine</p>
                  </div>
                  <div className="text-right text-[11px] text-muted">
                    {l.campaignName && <Badge tone="brand">{l.campaignName}</Badge>}
                    <p className="mt-1">MAJ {fmtAgo(l.updatedAt)}</p>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        ))}

      {tab === 'playbooks' && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {playbooks.data?.map((p) => (
            <Card key={p.key} className="flex flex-col">
              <div className="p-4">
                <p className="font-semibold">{p.name}</p>
                <p className="mt-1 text-[13px] text-muted">{p.description}</p>
                <p className="mt-2 text-xs"><span className="font-medium">Angle :</span> <span className="text-muted">{p.angle}</span></p>
                {p.channelWarning && <p className="mt-2 flex gap-1.5 text-xs text-warm"><AlertTriangle size={13} className="mt-px shrink-0" /> {p.channelWarning}</p>}
              </div>
              <div className="mt-auto flex justify-end border-t border-border px-4 py-2.5">
                <Button size="sm" disabled={!editor} onClick={() => setEditing({ name: p.name, description: p.description, definition: p.definition, lemlistCampaignId: null, warning: p.channelWarning })}>
                  Utiliser ce playbook
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {editing && <ListEditor open={!!editing} onOpenChange={(o) => !o && setEditing(null)} initial={editing} onSaved={(id) => navigate({ to: '/listes/$id', params: { id } })} />}
      <PrepareSendDialog list={sending} open={!!sending} onOpenChange={(o) => !o && setSending(null)} />
    </>
  );
}

// ─── Detail page ───────────────────────────────────────────────────────────────
export function ListDetailPage({ id }: { id: string }) {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const describe = useDescribe();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const list = useQuery({ queryKey: ['list', id], queryFn: () => api<ListRow & { history: Array<{ day: string; entered: number }> }>(`/api/lists/${id}`) });
  const members = useQuery({ queryKey: ['list', id, 'members', page], queryFn: () => api<Page<Member>>(`/api/lists/${id}/members`, { query: { page, pageSize: 50 } }), placeholderData: keepPreviousData });
  const refresh = useMutation({
    mutationFn: () => api<{ entered: number; exited: number; total: number }>(`/api/lists/${id}/refresh`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(`+${r.entered} entrées, −${r.exited} sorties. ${r.total} membres.`);
      qc.invalidateQueries({ queryKey: ['list', id] });
    },
  });
  if (list.error) return <ErrorState error={list.error} />;
  if (!list.data) return <Skeleton className="h-80" />;
  const l = list.data;

  return (
    <>
      <Link to="/listes" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-text"><ArrowLeft size={13} /> Listes</Link>
      <PageHeader
        title={l.name}
        subtitle={l.description}
        actions={
          editor && (
            <>
              <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}><RefreshCw size={14} className={refresh.isPending ? 'animate-spin' : ''} /> Rafraîchir</Button>
              <Button onClick={() => setEditing(true)}><Pencil size={14} /> Modifier</Button>
              <Button variant="primary" onClick={() => setSending(true)}><Send size={14} /> Préparer un envoi</Button>
            </>
          )
        }
      />
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Définition">
          <div className="space-y-2 p-4 text-[13px]">
            <p>{describeCondition(l.definition.condition, describe)}</p>
            <div className="flex flex-wrap gap-2">
              {l.definition.excludeSuppressed ? <Badge tone="brand">Hors blacklists</Badge> : <Badge tone="warm">Inclut les blacklistées</Badge>}
              {l.definition.requireContact && <Badge>Titulaire joignable</Badge>}
              <Badge>Tri : {{ total: 'score', intent: 'intent', fit: 'fit', signal_at: 'signal récent' }[l.definition.sort]}</Badge>
              {l.definition.limit && <Badge>Max {l.definition.limit}</Badge>}
              {l.campaignName && <Badge tone="brand">{l.campaignName}</Badge>}
            </div>
            <p className="text-xs text-muted">Recalculée à chaque cycle · dernière mise à jour {fmtDateTime(l.updatedAt)}</p>
          </div>
        </Card>
        <Card title="Entrées (30 j)">
          <div className="h-32 p-2">
            {l.history.length ? (
              <ResponsiveContainer>
                <BarChart data={l.history}>
                  <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(8)} tick={{ fill: 'var(--muted)', fontSize: 10 }} />
                  <RTooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)', fontSize: 12 }} />
                  <Bar dataKey="entered" name="Entrées" fill="var(--brand)" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <p className="p-2 text-[13px] text-muted">Pas encore d’historique.</p>
            )}
          </div>
        </Card>
      </div>
      <Card title={<span className="flex items-center gap-2"><Users size={14} /> Membres actuels</span>}>
        {!members.data ? (
          <Skeleton className="m-3 h-40" />
        ) : members.data.rows.length === 0 ? (
          <EmptyState title="Liste vide">Aucune officine ne correspond actuellement à ces conditions.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Officine</th>
                  <th className="px-4 py-2 font-medium">Score</th>
                  <th className="px-4 py-2 font-medium">Fit</th>
                  <th className="px-4 py-2 font-medium">Intent</th>
                  <th className="px-4 py-2 font-medium">Contact ciblé</th>
                  <th className="px-4 py-2 font-medium">Entrée</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {members.data.rows.map((m) => (
                  <tr key={m.id} className="hover:bg-panel-2">
                    <td className="px-4 py-2"><OrgLink id={m.id} name={m.name} /><span className="block text-[11px] text-muted">{m.city} ({m.department})</span></td>
                    <td className="px-4 py-2"><span className="tabular mr-2 font-semibold">{m.total}</span><TemperatureBadge value={m.temperature} /></td>
                    <td className="px-4 py-2"><Meter value={m.fit} /></td>
                    <td className="px-4 py-2"><Meter value={m.intent} color="var(--hot)" /></td>
                    <td className="px-4 py-2">{m.contactName ?? <span className="text-muted">—</span>} {m.emailStatus && <Badge tone={EMAIL_STATUS[m.emailStatus]?.tone}>{EMAIL_STATUS[m.emailStatus]?.label}</Badge>}</td>
                    <td className="px-4 py-2 text-xs text-muted">{fmtAgo(m.enteredAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {members.data && <Pagination page={page} pageSize={50} total={members.data.total} onPage={setPage} />}
      </Card>
      <ListEditor open={editing} onOpenChange={setEditing} initial={{ id: l.id, name: l.name, description: l.description, definition: l.definition, lemlistCampaignId: l.lemlistCampaignId }} />
      <PrepareSendDialog list={l} open={sending} onOpenChange={setSending} />
    </>
  );
}
