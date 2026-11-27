import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Eye, History, Lock, Pause, Pencil, Play, Plus, ShieldCheck, Sparkles, Trash2, Unlock, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AUTO_DAILY_CAP_MAX, describeCondition, emptyGroup, SCENARIO_MODE_HELP, SCENARIO_MODE_LABELS, SCENARIO_MODES, scenarioInputSchema, type ConditionNode, type GroupNode, type ScenarioMode, type ScenarioTemplate } from '@pg/shared';
import { ConditionBuilder, useDescribe } from '@/components/ConditionBuilder';
import { Sheet, Switch, useConfirm } from '@/components/primitives';
import { Badge, Button, Card, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton, TemperatureBadge, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { useCampaigns, useDebounced } from '@/features/lists';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import type { Temperature } from '@/lib/types';
import { fmtAgo, fmtDateTime } from '@/lib/utils';

interface Scenario {
  id: string;
  name: string;
  description: string;
  condition: GroupNode;
  mode: ScenarioMode;
  enabled: boolean;
  listId: string;
  lemlistCampaignId: string | null;
  dailyCap: number;
  cooldownDays: number;
  enrich: boolean;
  lastRunAt: string | null;
  lastRunSummary: { matched: number; handled: number; skippedCap: number; batchId: string | null; mode: ScenarioMode } | null;
  createdByName: string | null;
  handled7d: number;
  shadow7d: number;
  members: number;
}
interface ScenarioEvent {
  id: string;
  createdAt: string;
  mode: ScenarioMode;
  action: 'would_handle' | 'added' | 'batch_prepared' | 'skipped_cap' | 'auto_pushed' | 'sent_to_review';
  batchId: string | null;
  detail: string | null;
  organizationId: string;
  organizationName: string;
  city: string | null;
  contactName: string | null;
}
type Draft = { id?: string; name: string; description: string; condition: GroupNode; mode: ScenarioMode; lemlistCampaignId: string | null; dailyCap: number; cooldownDays: number; enabled: boolean; enrich: boolean };

const MODE_TONE: Record<ScenarioMode, 'neutral' | 'cold' | 'brand' | 'hot'> = { shadow: 'neutral', manual: 'cold', semi_auto: 'brand', auto: 'hot' };
const ACTION_LABEL: Record<ScenarioEvent['action'], string> = {
  would_handle: 'Aurait été traitée',
  added: 'Ajoutée à la liste',
  batch_prepared: 'Lot à valider préparé',
  skipped_cap: 'Plafond atteint',
  auto_pushed: 'Envoyée automatiquement',
  sent_to_review: 'Envoyée en revue humaine',
};

interface Automation {
  envEnabled: boolean;
  globalEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  lemlistDryRun: boolean;
  autoBatchesToday: number;
}
const useAutomation = () => useQuery({ queryKey: ['automation'], queryFn: () => api<Automation>('/api/automation') });

/** The three locks of the Auto mode, always visible (ADR 0011). */
function AutomationBanner() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const q = useAutomation();
  const sw = useMutation({
    mutationFn: (enabled: boolean) => api('/api/automation', { method: 'PUT', body: { enabled } }),
    onSuccess: (_r, enabled) => {
      toast(enabled ? 'Envois automatiques autorisés.' : 'Envois automatiques coupés : les lots Auto attendent désormais une validation humaine.');
      qc.invalidateQueries({ queryKey: ['automation'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const a = q.data;
  if (!a) return null;
  const open = a.envEnabled && a.globalEnabled;
  const LockChip = ({ on, label, hint }: { on: boolean; label: string; hint: string }) => (
    <Tooltip content={hint}>
      <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${on ? 'border-brand/40 bg-brand-soft text-brand' : 'border-border text-muted'}`}>
        {on ? <Unlock size={11} /> : <Lock size={11} />} {label}
      </span>
    </Tooltip>
  );
  return (
    <div className={`mb-4 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-[12px] ${open ? 'border-hot/40 bg-hot-soft' : 'border-border bg-panel'}`}>
      <span className="font-semibold">Envois automatiques (mode Auto) :</span>
      <LockChip on={a.envEnabled} label="Serveur" hint="Variable AUTO_PUSH_ENABLED=true sur le serveur (réglée par la personne qui l’exploite)." />
      <LockChip on={a.globalEnabled} label="Interrupteur général" hint={a.updatedBy ? `Dernier changement par ${a.updatedBy}` : 'Réservé aux Admins'} />
      <span className="text-muted">+ scénario réglé sur Auto par un Admin</span>
      <span className="text-muted">· {open ? `actifs${a.lemlistDryRun ? ' (simulation : LEMLIST_DRY_RUN)' : ''}` : 'coupés : les lots Auto attendent une validation humaine'} · {a.autoBatchesToday} lot(s) auto aujourd’hui</span>
      {can('admin') && (
        <span className="ml-auto flex items-center gap-2">
          Interrupteur général
          <Switch
            checked={a.globalEnabled}
            label="Interrupteur général des envois automatiques"
            onChange={async (v) => {
              if (!v || (await confirm({ title: 'Autoriser les envois automatiques ?', description: 'Les scénarios en mode Auto valideront et enverront eux-mêmes leurs lots dans lemlist, dans leur plafond quotidien, avec tous les contrôles habituels. Vous pourrez couper à tout moment ici.', confirmLabel: 'Autoriser' })))
                sw.mutate(v);
            }}
          />
        </span>
      )}
    </div>
  );
}

const blank = (): Draft => ({ name: '', description: '', condition: emptyGroup('and'), mode: 'shadow', lemlistCampaignId: null, dailyCap: 20, cooldownDays: 90, enabled: false, enrich: false });

/** The pipeline, step by step, as the user configures it. Enrichment arrives in phase 2. */
function Pipeline({ d, campaignName }: { d: Draft; campaignName: string | null }) {
  const steps: Array<{ label: string; on: boolean; hint: string }> = [
    { label: 'Conditions', on: true, hint: 'Signaux, score, zone…' },
    { label: 'Liste du scénario', on: d.mode !== 'shadow', hint: 'Blacklists exclues, titulaire joignable' },
    { label: 'Enrichissement Claude', on: d.enrich && d.mode !== 'shadow', hint: d.enrich ? 'Faits publics sourcés + accroche, dans le budget du mois' : 'Désactivé pour ce scénario' },
    { label: d.enrich ? 'Accroche 100 % personnalisée' : 'Accroche (modèle)', on: d.mode === 'semi_auto' || d.mode === 'auto', hint: d.enrich ? 'Rédigée à partir des faits sourcés' : 'Modèle basé sur le signal et sa preuve' },
    d.mode === 'auto'
      ? { label: `Envoi automatique${campaignName ? ` · ${campaignName}` : ''}`, on: true, hint: 'Sous triple verrou ; les lignes douteuses partent en revue humaine' }
      : { label: d.mode === 'semi_auto' ? `Lot à valider${campaignName ? ` · ${campaignName}` : ''}` : 'Lot à valider', on: d.mode === 'semi_auto', hint: 'Vous validez dans Envois' },
  ];
  return (
    <ol className="flex flex-wrap items-center gap-1.5 text-[12px]">
      {steps.map((s, i) => (
        <li key={s.label} className="flex items-center gap-1.5">
          <Tooltip content={s.hint}>
            <span className={`rounded-md border px-2 py-1 ${s.on ? 'border-brand/40 bg-brand-soft text-brand' : 'border-border text-muted'}`}>{s.label}</span>
          </Tooltip>
          {i < steps.length - 1 && <ArrowRight size={12} className="text-muted" />}
        </li>
      ))}
    </ol>
  );
}

function ScenarioEditor({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (o: boolean) => void; initial: Draft }) {
  const qc = useQueryClient();
  const toast = useToast();
  const describe = useDescribe();
  const campaigns = useCampaigns();
  const isAdmin = useAuth().can('admin');
  const [d, setD] = useState<Draft>(initial);
  useEffect(() => {
    if (open) setD(structuredClone(initial));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const debounced = useDebounced(d.condition);
  const check = scenarioInputSchema.safeParse({ ...d, name: d.name || 'x' });
  const invalid = check.success ? null : (check.error.issues[0]?.message ?? 'Scénario incomplet');
  const preview = useQuery({
    queryKey: ['scenario-preview', debounced],
    queryFn: () => api<{ count: number; sample: Array<{ id: string; name: string; city: string | null; total: number | null; temperature: Temperature | null }> }>('/api/scenarios/preview', { method: 'POST', body: { condition: debounced } }),
    enabled: open && debounced.children.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const save = useMutation({
    mutationFn: () => {
      const { id, ...body } = d;
      return id ? api(`/api/scenarios/${id}`, { method: 'PUT', body }) : api('/api/scenarios', { method: 'POST', body });
    },
    onSuccess: () => {
      toast(d.id ? 'Scénario mis à jour.' : 'Scénario créé.');
      qc.invalidateQueries({ queryKey: ['scenarios'] });
      onOpenChange(false);
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const campaignName = campaigns.data?.campaigns.find((c) => c.id === d.lemlistCampaignId)?.name ?? null;

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      width={860}
      title={d.id ? 'Modifier le scénario' : 'Nouveau scénario'}
      description={d.mode === 'auto' ? 'Mode Auto : le scénario valide et envoie lui-même ses lots, uniquement si les trois verrous sont ouverts. Les lignes douteuses partent en revue humaine.' : 'Quand une officine remplit ces conditions, le scénario s’en occupe. Hors mode Auto, il prépare au plus un lot que vous validez.'}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Annuler</Button>
          <Button variant="primary" disabled={d.name.trim().length < 2 || !!invalid || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Enregistrement…' : d.id ? 'Enregistrer' : 'Créer le scénario'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <Label>Nom</Label>
            <Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} placeholder="Ex. Nouveau titulaire très chaud" autoFocus />
          </div>
          <div>
            <Label>Description</Label>
            <Input value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="Pourquoi ce scénario ?" />
          </div>
        </div>

        <section>
          <p className="mb-2 text-[13px] font-semibold">Quand… et si…</p>
          <ConditionBuilder value={d.condition} onChange={(condition) => setD({ ...d, condition })} />
          <p className="mt-2 text-[11px] text-muted">Toujours exclus : officines blacklistées (dont « séquence simulateur en cours » et désinscrits), fermées, ou sans titulaire joignable par email.</p>
        </section>

        <section>
          <p className="mb-2 text-[13px] font-semibold">Alors… (niveau d’autonomie)</p>
          <div className="grid gap-2 md:grid-cols-3" role="radiogroup" aria-label="Niveau d’autonomie">
            {SCENARIO_MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={d.mode === m}
                disabled={(m === 'auto' || initial.mode === 'auto') && !isAdmin}
                onClick={() => setD({ ...d, mode: m, dailyCap: m === 'auto' ? Math.min(d.dailyCap, AUTO_DAILY_CAP_MAX) : d.dailyCap })}
                className={`rounded-lg border p-3 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${d.mode === m ? (m === 'auto' ? 'border-hot bg-hot-soft' : 'border-brand bg-brand-soft') : 'border-border hover:bg-panel-2'}`}
              >
                <span className="font-semibold">{SCENARIO_MODE_LABELS[m]}</span>
                <span className="mt-1 block text-[11px] text-muted">{SCENARIO_MODE_HELP[m]}</span>
                {m === 'auto' && !isAdmin && <span className="mt-1 block text-[11px] text-muted">Réservé aux Admins.</span>}
              </button>
            ))}
          </div>
        </section>

        <div className="grid gap-3 rounded-lg border border-border p-3 md:grid-cols-3">
          <div>
            <Label>Campagne lemlist {d.mode === 'semi_auto' && <span className="text-danger">*</span>}</Label>
            <Select className="w-full" value={d.lemlistCampaignId ?? ''} onChange={(e) => setD({ ...d, lemlistCampaignId: e.target.value || null })}>
              <option value="">— Aucune —</option>
              {campaigns.data?.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <div>
            <Label>Maximum par jour</Label>
            <Input type="number" min={1} max={d.mode === 'auto' ? AUTO_DAILY_CAP_MAX : 200} className="w-28" value={d.dailyCap} onChange={(e) => setD({ ...d, dailyCap: Math.max(1, Number(e.target.value) || 1) })} />
          </div>
          <div>
            <Label>Ne pas retraiter avant (jours)</Label>
            <Input type="number" min={1} max={365} className="w-28" value={d.cooldownDays} onChange={(e) => setD({ ...d, cooldownDays: Math.max(1, Number(e.target.value) || 1) })} />
          </div>
          <label className="flex items-center justify-between gap-3 text-[13px] md:col-span-3">
            <span>
              Enrichir avec Claude
              <span className="block text-[11px] text-muted">Pour chaque officine traitée : faits publics sourcés + accroche personnalisée, appliquée au lot à valider. Quelques centimes par officine, dans le budget du mois.</span>
            </span>
            <Switch checked={d.enrich} onChange={(v) => setD({ ...d, enrich: v })} label="Enrichir avec Claude" />
          </label>
          <label className="flex items-center justify-between gap-3 text-[13px] md:col-span-3">
            <span>
              Actif
              <span className="block text-[11px] text-muted">S’exécute après chaque synchronisation (toutes les 4 h et sur les événements temps réel).</span>
            </span>
            <Switch checked={d.enabled} onChange={(v) => setD({ ...d, enabled: v })} label="Actif" />
          </label>
        </div>

        <Card title={<span className="flex items-center gap-2"><Workflow size={14} className="text-brand" /> Ce que fera le scénario</span>}>
          <div className="space-y-3 p-4">
            <Pipeline d={d} campaignName={campaignName} />
            {invalid && d.name.trim().length >= 2 && <p className="text-[12px] text-danger">{invalid}</p>}
            {debounced.children.length === 0 ? (
              <p className="text-[13px] text-muted">Ajoutez au moins une condition pour voir les officines concernées.</p>
            ) : preview.isError ? (
              <p className="text-[13px] text-danger">{preview.error.message}</p>
            ) : (
              <>
                <p className="text-[13px]">
                  <span className="tabular text-2xl font-semibold">{preview.data?.count.toLocaleString('fr-FR') ?? '…'}</span> <span className="text-muted">officines correspondent aujourd’hui</span>
                  {preview.data && preview.data.count > d.dailyCap && <span className="text-muted"> · {d.dailyCap} traitées au maximum par jour</span>}
                </p>
                <p className="text-xs text-muted">{describeCondition(d.condition as ConditionNode, describe)}</p>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {preview.data?.sample.slice(0, 6).map((m) => (
                    <li key={m.id} className="flex items-center gap-3 px-3 py-1.5 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">{m.name}</span>
                      <span className="text-xs text-muted">{m.city}</span>
                      <TemperatureBadge value={m.temperature} />
                      <span className="tabular w-6 text-right font-semibold">{m.total}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Card>
      </div>
    </Sheet>
  );
}

function JournalSheet({ scenario, onOpenChange }: { scenario: Scenario | null; onOpenChange: (o: boolean) => void }) {
  const q = useQuery({ queryKey: ['scenario-events', scenario?.id], queryFn: () => api<ScenarioEvent[]>(`/api/scenarios/${scenario!.id}/events`), enabled: !!scenario });
  return (
    <Sheet open={!!scenario} onOpenChange={onOpenChange} width={720} title={`Journal · ${scenario?.name ?? ''}`} description="90 derniers jours : chaque officine traitée (ou qui l’aurait été en mode fantôme).">
      {q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data ? (
        <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-8" />)}</div>
      ) : q.data.length === 0 ? (
        <EmptyState title="Rien pour l’instant" icon={<History size={20} />}>Le journal se remplit à chaque exécution.</EmptyState>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border text-[13px]">
          {q.data.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <OrgLink id={e.organizationId} name={e.organizationName} />
                <span className="block text-[11px] text-muted">{[e.city, e.contactName].filter(Boolean).join(' · ')}</span>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={e.action === 'would_handle' ? 'neutral' : 'brand'}>{ACTION_LABEL[e.action]}</Badge>
                <span className="text-[11px] text-muted">
                  {fmtDateTime(e.createdAt)}
                  {e.batchId && (
                    <>
                      {' · '}
                      <Link to="/envois/$id" params={{ id: e.batchId }} className="text-brand hover:underline">voir le lot</Link>
                    </>
                  )}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

export function ScenariosPage() {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const isAdmin = can('admin');
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const campaigns = useCampaigns();
  const list = useQuery({ queryKey: ['scenarios'], queryFn: () => api<Scenario[]>('/api/scenarios') });
  const templates = useQuery({ queryKey: ['scenario-templates'], queryFn: () => api<ScenarioTemplate[]>('/api/scenarios/templates'), staleTime: Infinity });
  const [editing, setEditing] = useState<Draft | null>(null);
  const [journal, setJournal] = useState<Scenario | null>(null);

  const toDraft = (s: Scenario): Draft => ({ id: s.id, name: s.name, description: s.description, condition: s.condition, mode: s.mode, lemlistCampaignId: s.lemlistCampaignId, dailyCap: s.dailyCap, cooldownDays: s.cooldownDays, enabled: s.enabled, enrich: s.enrich });
  const toggle = useMutation({
    mutationFn: (s: Scenario) => {
      const { id, ...body } = { ...toDraft(s), enabled: !s.enabled };
      return api(`/api/scenarios/${id}`, { method: 'PUT', body });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['scenarios'] }),
    onError: (e) => toast(e.message, 'error'),
  });
  const run = useMutation({
    mutationFn: (s: Scenario) => api<{ handled: number; matched: number; skippedCap: number; batchId: string | null; mode: ScenarioMode }>(`/api/scenarios/${s.id}/run`, { method: 'POST' }),
    onSuccess: (r) => {
      const what = r.mode === 'shadow' ? 'auraient été traitées' : r.batchId ? 'mises dans un lot à valider (Envois)' : 'ajoutées à la liste';
      toast(`${r.handled} officine(s) ${what} · ${r.matched} correspondent${r.skippedCap ? ` · ${r.skippedCap} reportée(s) (plafond du jour)` : ''}.`);
      qc.invalidateQueries({ queryKey: ['scenarios'] });
      qc.invalidateQueries({ queryKey: ['batches'] });
      qc.invalidateQueries({ queryKey: ['nav-counts'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const pause = useMutation({
    mutationFn: (id: string) => api(`/api/scenarios/${id}/pause`, { method: 'POST' }),
    onSuccess: () => {
      toast('Scénario mis en pause.');
      qc.invalidateQueries({ queryKey: ['scenarios'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/scenarios/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Scénario supprimé.');
      qc.invalidateQueries({ queryKey: ['scenarios'] });
    },
  });
  const campaignName = (id: string | null) => (id ? (campaigns.data?.campaigns.find((c) => c.id === id)?.name ?? id) : null);

  return (
    <>
      <PageHeader
        title="Scénarios"
        subtitle="« Quand… et si… alors… » : vos automatisations, du signal jusqu’à l’envoi, avec le niveau d’autonomie de votre choix."
        actions={editor && <Button variant="primary" onClick={() => setEditing(blank())}><Plus size={14} /> Nouveau scénario</Button>}
      />

      <AutomationBanner />

      {editor && (
        <div className="mb-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {templates.data?.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setEditing({ ...blank(), name: t.name, description: t.description, condition: structuredClone(t.condition) as GroupNode })}
              className="rounded-lg border border-border bg-panel p-3 text-left transition-colors hover:border-brand/50 hover:bg-panel-2"
            >
              <span className="flex items-center gap-1.5 text-[13px] font-semibold"><Sparkles size={13} className="text-brand" /> {t.name}</span>
              <span className="mt-1 block text-[11px] text-muted">{t.description}</span>
            </button>
          ))}
        </div>
      )}

      {list.error ? (
        <ErrorState error={list.error} />
      ) : !list.data ? (
        <div className="space-y-2">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : list.data.length === 0 ? (
        <Card>
          <EmptyState title="Aucun scénario" icon={<Workflow size={20} />}>
            Partez d’un modèle ci-dessus : il démarre en mode <strong>Fantôme</strong>, pour voir ce qu’il ferait sans rien changer.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-3">
          {list.data.map((s) => (
            <Card key={s.id}>
              <div className="flex flex-wrap items-start gap-4 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-semibold">{s.name}</span>
                    <Badge tone={MODE_TONE[s.mode]}>{SCENARIO_MODE_LABELS[s.mode]}</Badge>
                    {!s.enabled && <Badge>En pause</Badge>}
                  </div>
                  {s.description && <p className="mt-0.5 text-[12px] text-muted">{s.description}</p>}
                  <div className="mt-2">
                    <Pipeline d={toDraft(s)} campaignName={campaignName(s.lemlistCampaignId)} />
                  </div>
                  <p className="mt-2 text-[12px] text-muted">
                    {s.members} officine(s) dans la liste · {s.mode === 'shadow' ? `${s.shadow7d} auraient été traitées` : `${s.handled7d} traitée(s)`} sur 7 j · max {s.dailyCap}/jour
                    {s.lastRunAt ? ` · dernière exécution ${fmtAgo(s.lastRunAt)}` : ' · jamais exécuté'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {editor && (s.mode !== 'auto' || isAdmin) && <Switch checked={s.enabled} onChange={() => toggle.mutate(s)} label={`Activer ${s.name}`} />}
                  {editor && s.mode === 'auto' && !isAdmin && s.enabled && (
                    <Button size="sm" variant="ghost" className="text-danger" onClick={() => pause.mutate(s.id)}><Pause size={13} /> Mettre en pause</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setJournal(s)}><Eye size={13} /> Journal</Button>
                  {editor && (
                    <>
                      <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => run.mutate(s)}><Play size={13} /> Exécuter</Button>
                      {(s.mode !== 'auto' || isAdmin) && <Button size="sm" variant="ghost" onClick={() => setEditing(toDraft(s))} aria-label="Modifier"><Pencil size={13} /></Button>}
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label="Supprimer"
                        onClick={async () => {
                          if (await confirm({ title: `Supprimer « ${s.name} » ?`, description: 'Le scénario et sa liste sont archivés. Les lots déjà préparés restent dans Envois.', confirmLabel: 'Supprimer', danger: true })) remove.mutate(s.id);
                        }}
                      >
                        <Trash2 size={13} />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </Card>
          ))}
          <p className="flex items-center gap-1.5 text-[11px] text-muted"><ShieldCheck size={12} /> En semi-auto, le lot attend votre validation dans Envois. En Auto, il ne part que si les trois verrous sont ouverts ; dans tous les cas, le contrôle final des blacklists et le plafond par campagne s’appliquent.</p>
        </div>
      )}

      {editing && <ScenarioEditor open={!!editing} onOpenChange={(o) => !o && setEditing(null)} initial={editing} />}
      <JournalSheet scenario={journal} onOpenChange={(o) => !o && setJournal(null)} />
    </>
  );
}
