import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Clock, ExternalLink, KeyRound, Lock, Play, Plus, Plug, RefreshCw, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CONNECTOR_CATEGORIES, CRON_PRESETS, newId, suggestListForAirtableMotif, type ConnectorCategory, type ConnectorFieldDef } from '@pg/shared';
import { Sheet, Switch, Tabs, useConfirm } from '@/components/primitives';
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { api } from '@/lib/api';
import type { SuppressionList } from '@/lib/types';
import { cn, fmtAgo, fmtDateTime } from '@/lib/utils';
import { ConnectorWeb, connectorState, STATE_META, StateLegend, type ConnectorView } from './connectors-web';

interface Connector extends ConnectorView {
  description: string;
  feeds: string[];
  scopes: string[];
  docsUrl: string | null;
  fields: ConnectorFieldDef[];
  scheduleCron: string | null;
  nextRunAt: string | null;
  config: Record<string, unknown>;
  discovered: Record<string, unknown> | null;
  lastTestAt: string | null;
  lastTestMessage: string | null;
  secrets: Record<string, { configured: boolean; last4?: string; updatedAt?: string }>;
  lastRun: { status: string; startedAt: string; finishedAt: string | null; readCount: number; error: string | null } | null;
}
interface Run {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'success' | 'failed';
  trigger: 'schedule' | 'manual';
  readCount: number;
  createdCount: number;
  updatedCount: number;
  errorCount: number;
  error: string | null;
  details: { notes?: string[]; removed?: number; unmatched?: number; unmatchedSample?: string[]; organizationsCreated?: number; closed?: number } | null;
}

const useConnectors = () => useQuery({ queryKey: ['connectors'], queryFn: () => api<{ worker: { alive: boolean; lastSeen: string | null }; connectors: Connector[] }>('/api/connectors'), refetchInterval: 15_000 });

export function ConnectorsPage() {
  const { can } = useAuth();
  const q = useConnectors();
  const [selected, setSelected] = useState<string | null>(null);
  const [addMcp, setAddMcp] = useState(false);
  const [view, setView] = useState<'web' | 'list'>('web');
  if (q.error) return <ErrorState error={q.error} />;
  const list = q.data?.connectors ?? [];
  const current = list.find((c) => c.key === selected) ?? null;
  const counts = list.reduce<Record<string, number>>((acc, c) => ({ ...acc, [connectorState(c)]: (acc[connectorState(c)] ?? 0) + 1 }), {});

  return (
    <>
      <PageHeader
        title="Connecteurs"
        subtitle="Les outils que la plateforme lit pour remplir le référentiel et les blacklists, automatiquement, comme un scénario Make."
        actions={
          <>
            {q.data && (
              <Badge tone={q.data.worker.alive ? 'brand' : 'warm'}>
                <span className={cn('size-1.5 rounded-full', q.data.worker.alive ? 'bg-brand' : 'bg-warm')} />
                {q.data.worker.alive ? 'Worker actif' : 'Worker arrêté'}
              </Badge>
            )}
            {can('admin') && (
              <Button variant="primary" onClick={() => setAddMcp(true)}>
                <Plus size={14} /> Ajouter un MCP
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-brand/30 bg-brand-soft px-4 py-2.5 text-[13px] text-brand">
        <Lock size={15} className="mt-0.5 shrink-0" />
        <p>
          <strong>Lecture seule.</strong> La plateforme lit vos outils et n’écrit jamais dedans : seules les requêtes de lecture existent dans le code, et côté MCP seuls les outils de lecture que vous autorisez sont appelés.
          {q.data && !q.data.worker.alive && ' Le worker (pnpm dev:worker) doit tourner pour les synchronisations automatiques.'}
        </p>
      </div>

      {!q.data ? (
        <Skeleton className="h-[480px]" />
      ) : (
        <Card>
          <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2.5">
            <Tabs
              className="border-0"
              value={view}
              onChange={setView}
              tabs={[
                { value: 'web', label: 'Toile' },
                { value: 'list', label: 'Liste', count: list.length },
              ]}
            />
            <span className="ml-auto text-xs text-muted">
              {counts.live ?? 0} synchronisé(s) · {counts.ready ?? 0} prêt(s) · {counts.todo ?? 0} à configurer · {counts.error ?? 0} en erreur
            </span>
          </div>
          {view === 'web' ? (
            <div className="px-2 pt-2 pb-4">
              <ConnectorWeb connectors={list} onSelect={setSelected} selected={selected} onAddMcp={can('admin') ? () => setAddMcp(true) : undefined} />
              <StateLegend className="justify-center" />
            </div>
          ) : (
            <ConnectorList list={list} onSelect={setSelected} />
          )}
        </Card>
      )}

      {current && <ConnectorSheet connector={current} onClose={() => setSelected(null)} />}
      <AddMcpDialog open={addMcp} onOpenChange={setAddMcp} onCreated={(k) => setSelected(k)} />
    </>
  );
}

function ConnectorList({ list, onSelect }: { list: Connector[]; onSelect: (k: string) => void }) {
  const cats = [...new Set(list.map((c) => c.category))] as ConnectorCategory[];
  return (
    <div className="divide-y divide-border">
      {cats.map((cat) => (
        <div key={cat}>
          <p className="bg-panel-2 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{CONNECTOR_CATEGORIES[cat]}</p>
          <ul className="divide-y divide-border">
            {list.filter((c) => c.category === cat).map((c) => {
              const st = connectorState(c);
              return (
                <li key={c.key}>
                  <button onClick={() => onSelect(c.key)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left text-[13px] hover:bg-panel-2">
                    <Plug size={15} className="text-muted" />
                    <span className="min-w-40 flex-1">
                      <span className="font-medium">{c.label}</span>
                      <span className="block truncate text-xs text-muted">{c.feeds.join(' · ')}</span>
                    </span>
                    <Badge tone={STATE_META[st].tone}>{STATE_META[st].label}</Badge>
                    <span className="w-44 text-xs text-muted">{c.lastSuccessAt ? `Dernière synchro ${fmtAgo(c.lastSuccessAt)}` : 'Jamais synchronisé'}</span>
                    <span className="w-44 text-xs text-muted">{c.nextRunAt ? `Prochaine ${fmtDateTime(c.nextRunAt)}` : c.availability === 'planned' ? 'Phase suivante' : 'Non planifié'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

// ─── Connector sheet ───────────────────────────────────────────────────────────

function ConnectorSheet({ connector: c, onClose }: { connector: Connector; onClose: () => void }) {
  const { can } = useAuth();
  const admin = can('admin');
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState<'setup' | 'mapping' | 'runs'>('setup');
  const st = connectorState(c);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['connectors'] });

  const test = useMutation({
    mutationFn: () => api<{ ok: boolean; message: string }>(`/api/connectors/${c.key}/test`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(r.message, r.ok ? 'success' : 'error');
      invalidate();
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/connectors/${c.key}`, { method: 'PATCH', body }),
    onSuccess: () => invalidate(),
    onError: (e) => toast(e.message, 'error'),
  });
  const run = useMutation({
    mutationFn: () => api<{ message: string }>(`/api/connectors/${c.key}/run`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(r.message);
      setTab('runs');
      setTimeout(() => qc.invalidateQueries({ queryKey: ['connector-runs', c.key] }), 1500);
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/connectors/${c.key}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('MCP supprimé. Ses entrées de blacklist ont été retirées.');
      invalidate();
      onClose();
    },
  });

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      width={780}
      title={
        <span className="flex items-center gap-2">
          {c.label} <Badge tone={STATE_META[st].tone}>{STATE_META[st].label}</Badge>
          <Badge><Lock size={10} /> lecture seule</Badge>
        </span>
      }
      description={c.description}
      footer={
        c.availability === 'available' && admin ? (
          <>
            {c.kind === 'mcp' && (
              <Button variant="ghost" className="mr-auto text-danger" onClick={async () => (await confirm({ title: `Supprimer le MCP « ${c.label} » ?`, description: 'Ses secrets sont effacés et les entrées de blacklist qu’il alimentait sont retirées (tracé).', danger: true, confirmLabel: 'Supprimer' })) && remove.mutate()}>
                <Trash2 size={14} /> Supprimer
              </Button>
            )}
            <Button onClick={() => test.mutate()} disabled={test.isPending}>
              <RefreshCw size={14} className={test.isPending ? 'animate-spin' : ''} /> Tester la connexion
            </Button>
            <Button variant="primary" onClick={() => run.mutate()} disabled={!c.lastTestOk || run.isPending}>
              <Play size={14} /> Lancer maintenant
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Fermer</Button>
        )
      }
    >
      {c.availability === 'planned' ? (
        <EmptyState title="Connecteur prévu dans une phase suivante" icon={<Clock size={20} />}>
          {c.feeds.join(' · ')}. La documentation officielle a déjà été vérifiée (docs/SOURCES.md).
        </EmptyState>
      ) : (
        <>
          {c.lastTestAt && (
            <div className={cn('mb-4 flex items-start gap-2 rounded-md border px-3 py-2 text-[13px]', c.lastTestOk ? 'border-brand/30 bg-brand-soft text-brand' : 'border-danger/30 bg-hot-soft text-danger')}>
              {c.lastTestOk ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <XCircle size={15} className="mt-0.5 shrink-0" />}
              <span>
                {c.lastTestMessage} <span className="opacity-70">({fmtAgo(c.lastTestAt)})</span>
              </span>
            </div>
          )}
          <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ value: 'setup', label: 'Accès & synchro' }, { value: 'mapping', label: 'Ce qu’il alimente' }, { value: 'runs', label: 'Historique' }]} />
          {tab === 'setup' && <SetupTab c={c} admin={admin} onPatch={(b) => patch.mutate(b)} />}
          {tab === 'mapping' && <MappingTab c={c} admin={admin} onSave={(config) => patch.mutate({ config }, { onSuccess: () => toast('Mapping enregistré. Il s’applique à la prochaine synchronisation.') })} />}
          {tab === 'runs' && <RunsTab connectorKey={c.key} />}
        </>
      )}
    </Sheet>
  );
}

function SetupTab({ c, admin, onPatch }: { c: Connector; admin: boolean; onPatch: (b: Record<string, unknown>) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [cron, setCron] = useState(c.scheduleCron ?? '');
  useEffect(() => setCron(c.scheduleCron ?? ''), [c.scheduleCron]);
  const saveSecret = useMutation({
    mutationFn: ({ field, value }: { field: string; value: string }) => api<{ last4: string }>(`/api/connectors/${c.key}/secret`, { method: 'PUT', body: { field, value } }),
    onSuccess: (r, v) => {
      toast(`Secret enregistré et chiffré (…${r.last4}). Testez la connexion.`);
      setValues((s) => ({ ...s, [v.field]: '' }));
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const textFields = c.fields.filter((f) => f.type !== 'secret');
  const preset = CRON_PRESETS.some((p) => p.value === cron);

  return (
    <div className="space-y-5">
      <section>
        <p className="mb-2 text-[13px] font-semibold">Accès</p>
        {c.fields.length === 0 && c.kind !== 'mcp' && <p className="text-[13px] text-muted">Aucun identifiant nécessaire : données publiques en accès libre.</p>}
        <div className="space-y-3">
          {c.kind === 'mcp' && (
            <div>
              <Label>URL du serveur MCP</Label>
              <Input defaultValue={String(c.config.url ?? '')} disabled={!admin} onBlur={(e) => e.target.value !== c.config.url && onPatch({ config: { url: e.target.value } })} />
            </div>
          )}
          {c.fields.filter((f) => f.type === 'secret').map((f) => {
            const s = c.secrets[f.key];
            return (
              <div key={f.key}>
                <Label className="flex items-center justify-between">
                  <span>{f.label}</span>
                  {s?.configured ? <span className="flex items-center gap-1 text-brand"><KeyRound size={11} /> configuré {s.last4 ? `…${s.last4}` : ''}</span> : <span className="text-warm">non configuré</span>}
                </Label>
                <div className="flex gap-2">
                  <Input type="password" autoComplete="off" disabled={!admin} placeholder={s?.configured ? 'Remplacer le secret…' : f.placeholder} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                  <Button disabled={!admin || (values[f.key]?.length ?? 0) < 4 || saveSecret.isPending} onClick={() => saveSecret.mutate({ field: f.key, value: values[f.key] ?? '' })}>Enregistrer</Button>
                </div>
                {f.help && <p className="mt-1 text-[11px] text-muted">{f.help}</p>}
              </div>
            );
          })}
          {textFields.map((f) => (
            <div key={f.key}>
              <Label>{f.label}</Label>
              <Input placeholder={f.placeholder} disabled={!admin} defaultValue={String(c.config[f.key] ?? '')} onBlur={(e) => e.target.value !== (c.config[f.key] ?? '') && onPatch({ config: { [f.key]: e.target.value } })} />
            </div>
          ))}
        </div>
        {c.scopes.length > 0 && (
          <div className="mt-3 rounded-md bg-panel-2 px-3 py-2 text-xs">
            <p className="mb-1 flex items-center gap-1.5 font-medium"><ShieldCheck size={13} /> Droits minimum à accorder (lecture seule)</p>
            <ul className="flex flex-wrap gap-1.5">{c.scopes.map((s) => <li key={s}><code className="rounded bg-panel px-1.5 py-0.5">{s}</code></li>)}</ul>
            {c.docsUrl && <a href={c.docsUrl} target="_blank" rel="noreferrer noopener" className="mt-1.5 inline-flex items-center gap-1 text-brand hover:underline">Documentation officielle <ExternalLink size={10} /></a>}
          </div>
        )}
      </section>

      <section>
        <p className="mb-2 text-[13px] font-semibold">Synchronisation automatique</p>
        <div className="space-y-3 rounded-lg border border-border p-3 text-[13px]">
          <label className="flex items-center justify-between gap-3">
            <span>
              Activer la synchronisation planifiée
              <span className="block text-[11px] text-muted">{c.lastTestOk ? 'Le worker lancera ce connecteur tout seul à la fréquence choisie.' : 'Disponible après un test de connexion réussi.'}</span>
            </span>
            <Switch checked={c.enabled} disabled={!admin || (!c.lastTestOk && !c.enabled)} onChange={(v) => onPatch({ enabled: v })} label="Activer" />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <span>Fréquence</span>
            <Select disabled={!admin} value={preset ? cron : 'custom'} onChange={(e) => { if (e.target.value !== 'custom') { setCron(e.target.value); onPatch({ scheduleCron: e.target.value }); } else setCron(''); }}>
              {CRON_PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              <option value="custom">Personnalisée (cron)…</option>
            </Select>
            {!preset && (
              <>
                <Input className="w-40 font-mono text-xs" disabled={!admin} value={cron} placeholder="0 */4 * * *" onChange={(e) => setCron(e.target.value)} />
                <Button size="sm" disabled={!admin || !cron} onClick={() => onPatch({ scheduleCron: cron })}>Appliquer</Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted">
            {c.nextRunAt ? `Prochaine exécution : ${fmtDateTime(c.nextRunAt)} (heure de Paris).` : 'Aucune exécution planifiée.'} Après chaque synchro : règles de blacklist → scores → listes.
          </p>
        </div>
      </section>
    </div>
  );
}

// ─── Mapping tab (what the connector feeds) ────────────────────────────────────

function useOrgLists() {
  return useQuery({ queryKey: ['suppression-lists'], queryFn: () => api<SuppressionList[]>('/api/suppression/lists') });
}

function ListSelect({ value, onChange, disabled }: { value: string | null; onChange: (v: string | null) => void; disabled?: boolean }) {
  const lists = useOrgLists();
  return (
    <Select disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} className={cn('w-56', !value && 'text-muted')}>
      <option value="">— Ignorer —</option>
      {lists.data?.filter((l) => l.scope === 'org' || l.scope === 'email').map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
    </Select>
  );
}

function MappingTab({ c, admin, onSave }: { c: Connector; admin: boolean; onSave: (config: Record<string, unknown>) => void }) {
  if (c.key === 'finess') {
    return (
      <div className="space-y-3 text-[13px]">
        <p>FINESS alimente le <strong>référentiel des officines</strong> (catégorie 620) : création des nouvelles officines, mise à jour des adresses et SIRET, passage en « fermée ».</p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>Officine apparue depuis la dernière synchro et ouverte depuis moins de 6 mois → signal « ouverture d’officine ».</li>
          <li>Officine fermée → exclue du scoring et des listes.</li>
          <li>Le premier import (environ 22 000 officines, fichier de ~50 Mo) peut prendre quelques minutes.</li>
          <li>Les 600 officines de démonstration restent à part (marquées « démo »).</li>
        </ul>
        <p className="rounded-md bg-panel-2 px-3 py-2 text-xs text-muted">Pourquoi en plus de HubSpot ? FINESS est publié chaque jour par l’ANS : c’est la source officielle. La copie dans HubSpot est un instantané, et les deux sont reliées par le numéro FINESS.</p>
      </div>
    );
  }
  if (c.key === 'hubspot') return <HubspotMapping c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'airtable') return <AirtableMapping c={c} admin={admin} onSave={onSave} />;
  if (c.kind === 'mcp') return <McpMapping c={c} admin={admin} onSave={onSave} />;
  return null;
}

type Stage = { id: string; label: string; pipeline: string; listKey: string | null };
type Lifecycle = { value: string; label: string; listKey: string | null };

function HubspotMapping({ c, admin, onSave }: { c: Connector; admin: boolean; onSave: (cfg: Record<string, unknown>) => void }) {
  const [stages, setStages] = useState<Stage[]>((c.config.dealStages as Stage[]) ?? []);
  const [lifecycle, setLifecycle] = useState<Lifecycle[]>((c.config.lifecycle as Lifecycle[]) ?? []);
  const [finessProperty, setFinessProperty] = useState(String(c.config.finessProperty ?? 'finess_geographique'));
  const [siretProperty, setSiretProperty] = useState(String(c.config.siretProperty ?? 'siret'));
  if (stages.length === 0 && lifecycle.length === 0) {
    return <EmptyState title="Testez la connexion d’abord" icon={<CircleAlert size={20} />}>Le test charge vos pipelines et stades de cycle de vie depuis HubSpot et propose un mapping automatique.</EmptyState>;
  }
  const pipelines = [...new Set(stages.map((s) => s.pipeline))];
  return (
    <div className="space-y-5 text-[13px]">
      <div className="grid gap-3 md:grid-cols-2">
        <div><Label>Propriété entreprise contenant le FINESS</Label><Input disabled={!admin} value={finessProperty} onChange={(e) => setFinessProperty(e.target.value)} /></div>
        <div><Label>Propriété entreprise contenant le SIRET</Label><Input disabled={!admin} value={siretProperty} onChange={(e) => setSiretProperty(e.target.value)} /></div>
      </div>
      <section>
        <p className="mb-1 font-semibold">Cycle de vie de l’entreprise → blacklist</p>
        <ul className="divide-y divide-border rounded-md border border-border">
          {lifecycle.map((l, i) => (
            <li key={l.value} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span>{l.label}</span>
              <ListSelect disabled={!admin} value={l.listKey} onChange={(v) => setLifecycle(lifecycle.map((x, j) => (j === i ? { ...x, listKey: v } : x)))} />
            </li>
          ))}
        </ul>
      </section>
      {pipelines.map((p) => (
        <section key={p}>
          <p className="mb-1 font-semibold">Pipeline « {p} » : étape de transaction → blacklist</p>
          <ul className="divide-y divide-border rounded-md border border-border">
            {stages.map((s, i) =>
              s.pipeline !== p ? null : (
                <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span>{s.label}</span>
                  <ListSelect disabled={!admin} value={s.listKey} onChange={(v) => setStages(stages.map((x, j) => (j === i ? { ...x, listKey: v } : x)))} />
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted">Les blacklists alimentées par HubSpot sont resynchronisées à chaque passage : une officine qui sort d’une étape sort de la blacklist (avec la raison tracée).</p>
      {admin && <div className="flex justify-end"><Button variant="primary" onClick={() => onSave({ dealStages: stages, lifecycle, finessProperty, siretProperty })}>Enregistrer le mapping</Button></div>}
    </div>
  );
}

function AirtableMapping({ c, admin, onSave }: { c: Connector; admin: boolean; onSave: (cfg: Record<string, unknown>) => void }) {
  const fields = ((c.discovered?.fields as Array<{ name: string; choices: string[] }>) ?? []);
  const fieldNames = fields.map((f) => f.name);
  const [cfg, setCfg] = useState({
    finessField: String(c.config.finessField ?? 'FINESS géographique'),
    siretField: String(c.config.siretField ?? 'SIREN'),
    statusField: String(c.config.statusField ?? 'Statut'),
    activeStatuses: ((c.config.activeStatuses as string[]) ?? ['Exclue', 'À vérifier']).join(', '),
    motifField: String(c.config.motifField ?? 'Motif principal'),
  });
  const choices = fields.find((f) => f.name === cfg.motifField)?.choices ?? [];
  const initialMotifs = (c.config.motifs as Array<{ value: string; listKey: string | null }>) ?? [];
  const [motifs, setMotifs] = useState<Array<{ value: string; listKey: string | null }>>(
    choices.length ? choices.map((v) => initialMotifs.find((m) => m.value === v) ?? { value: v, listKey: suggestListForAirtableMotif(v) }) : initialMotifs,
  );
  const fieldInput = (k: keyof typeof cfg, label: string) => (
    <div>
      <Label>{label}</Label>
      {fieldNames.length ? (
        <Select key={k} disabled={!admin} className="w-full" value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })}>
          {!fieldNames.includes(cfg[k]) && <option value={cfg[k]}>{cfg[k]} (introuvable)</option>}
          {fieldNames.map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      ) : (
        <Input disabled={!admin} value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
      )}
    </div>
  );
  return (
    <div className="space-y-5 text-[13px]">
      {!fieldNames.length && <p className="rounded-md bg-panel-2 px-3 py-2 text-xs text-muted">Testez la connexion pour charger la liste des champs de la table.</p>}
      <div className="grid gap-3 md:grid-cols-2">
        {fieldInput('finessField', 'Champ FINESS')}
        {fieldInput('siretField', 'Champ SIRET / SIREN')}
        {fieldInput('statusField', 'Champ statut')}
        <div><Label>Statuts à blacklister (séparés par des virgules)</Label><Input disabled={!admin} value={cfg.activeStatuses} onChange={(e) => setCfg({ ...cfg, activeStatuses: e.target.value })} /></div>
        {fieldInput('motifField', 'Champ motif')}
      </div>
      <section>
        <p className="mb-1 font-semibold">Motif → blacklist</p>
        {motifs.length === 0 ? (
          <p className="text-xs text-muted">Les motifs seront rattachés automatiquement (Client → Clients actifs, En cours → En cours commercial, Refus → Pas intéressé, Pharmacall → Portefeuille Pharmacall, sinon Manuel).</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {motifs.map((m, i) => (
              <li key={m.value} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span>{m.value}</span>
                <ListSelect disabled={!admin} value={m.listKey} onChange={(v) => setMotifs(motifs.map((x, j) => (j === i ? { ...x, listKey: v } : x)))} />
              </li>
            ))}
          </ul>
        )}
      </section>
      {admin && (
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => onSave({ ...cfg, activeStatuses: cfg.activeStatuses.split(',').map((s) => s.trim()).filter(Boolean), motifs })}>Enregistrer le mapping</Button>
        </div>
      )}
    </div>
  );
}

type McpSource = { id: string; tool: string; args: Record<string, unknown>; itemsPath: string; idType: 'finess' | 'siret' | 'email'; idPath: string; reasonPath: string; listKey: string };

function McpMapping({ c, admin, onSave }: { c: Connector; admin: boolean; onSave: (cfg: Record<string, unknown>) => void }) {
  const tools = (c.discovered?.tools as Array<{ name: string; description: string; readOnly: boolean; reason: string }>) ?? [];
  const [sources, setSources] = useState<McpSource[]>((c.config.sources as McpSource[]) ?? []);
  const [argsText, setArgsText] = useState<Record<string, string>>(() => Object.fromEntries(sources.map((s) => [s.id, JSON.stringify(s.args ?? {}, null, 0)])));
  const readable = tools.filter((t) => t.readOnly);
  const set = (i: number, patch: Partial<McpSource>) => setSources(sources.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const save = () => {
    try {
      onSave({ sources: sources.map((s) => ({ ...s, args: JSON.parse(argsText[s.id] || '{}') })) });
    } catch {
      alert('Arguments JSON invalides.');
    }
  };
  return (
    <div className="space-y-5 text-[13px]">
      <section>
        <p className="mb-1 font-semibold">Outils exposés par le serveur</p>
        {tools.length === 0 ? (
          <p className="text-xs text-muted">Testez la connexion pour lister les outils.</p>
        ) : (
          <ul className="max-h-44 divide-y divide-border overflow-y-auto rounded-md border border-border">
            {tools.map((t) => (
              <li key={t.name} className="flex items-start gap-2 px-3 py-1.5">
                {t.readOnly ? <Badge tone="brand">lecture</Badge> : <Badge tone="danger">bloqué</Badge>}
                <span className="min-w-0 flex-1"><code className="text-xs">{t.name}</code><span className="block truncate text-[11px] text-muted">{t.readOnly ? t.description : `Refusé : ${t.reason}`}</span></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <div className="mb-1 flex items-center justify-between">
          <p className="font-semibold">Sources de blacklist</p>
          {admin && readable.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => {
              const id = newId();
              setSources([...sources, { id, tool: readable[0]!.name, args: {}, itemsPath: '', idType: 'finess', idPath: 'finess', reasonPath: '', listKey: 'manuel' }]);
              setArgsText({ ...argsText, [id]: '{}' });
            }}><Plus size={13} /> Ajouter une source</Button>
          )}
        </div>
        {sources.length === 0 && <p className="text-xs text-muted">Choisissez un outil de lecture, indiquez où se trouve l’identifiant (FINESS, SIRET ou email) dans sa réponse, et la blacklist à alimenter.</p>}
        <div className="space-y-3">
          {sources.map((s, i) => (
            <div key={s.id} className="grid gap-2 rounded-md border border-border p-3 md:grid-cols-2">
              <div><Label>Outil (lecture seule)</Label><Select disabled={!admin} className="w-full" value={s.tool} onChange={(e) => set(i, { tool: e.target.value })}>{readable.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</Select></div>
              <div><Label>Arguments (JSON)</Label><Input disabled={!admin} className="font-mono text-xs" value={argsText[s.id] ?? '{}'} onChange={(e) => setArgsText({ ...argsText, [s.id]: e.target.value })} /></div>
              <div><Label>Chemin du tableau dans la réponse</Label><Input disabled={!admin} placeholder="ex. records (vide = racine)" value={s.itemsPath} onChange={(e) => set(i, { itemsPath: e.target.value })} /></div>
              <div className="flex gap-2">
                <div className="w-28"><Label>Identifiant</Label><Select disabled={!admin} className="w-full" value={s.idType} onChange={(e) => set(i, { idType: e.target.value as McpSource['idType'] })}><option value="finess">FINESS</option><option value="siret">SIRET</option><option value="email">Email</option></Select></div>
                <div className="flex-1"><Label>Chemin de l’identifiant</Label><Input disabled={!admin} placeholder="ex. fields.FINESS" value={s.idPath} onChange={(e) => set(i, { idPath: e.target.value })} /></div>
              </div>
              <div><Label>Chemin de la raison (optionnel)</Label><Input disabled={!admin} value={s.reasonPath} onChange={(e) => set(i, { reasonPath: e.target.value })} /></div>
              <div className="flex items-end justify-between gap-2">
                <div><Label>Blacklist</Label><ListSelect disabled={!admin} value={s.listKey} onChange={(v) => v && set(i, { listKey: v })} /></div>
                {admin && <Button size="sm" variant="ghost" onClick={() => setSources(sources.filter((_, j) => j !== i))} aria-label="Retirer"><Trash2 size={13} /></Button>}
              </div>
            </div>
          ))}
        </div>
      </section>
      {admin && <div className="flex justify-end"><Button variant="primary" onClick={save}>Enregistrer</Button></div>}
    </div>
  );
}

function RunsTab({ connectorKey }: { connectorKey: string }) {
  const q = useQuery({ queryKey: ['connector-runs', connectorKey], queryFn: () => api<Run[]>(`/api/connectors/${connectorKey}/runs`), refetchInterval: 5000 });
  if (!q.data) return <Skeleton className="h-40" />;
  if (q.data.length === 0) return <EmptyState title="Aucune exécution" icon={<Clock size={20} />}>Lancez le connecteur ou activez la synchronisation planifiée.</EmptyState>;
  return (
    <ul className="space-y-2">
      {q.data.map((r) => (
        <li key={r.id} className="rounded-md border border-border p-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={r.status === 'success' ? 'brand' : r.status === 'failed' ? 'danger' : 'cold'}>{{ success: 'Succès', failed: 'Échec', running: 'En cours…' }[r.status]}</Badge>
            <Badge>{r.trigger === 'schedule' ? 'planifiée' : 'manuelle'}</Badge>
            <span className="text-xs text-muted">{fmtDateTime(r.startedAt)}{r.finishedAt ? ` · ${Math.max(1, Math.round((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000))} s` : ''}</span>
          </div>
          {r.status !== 'running' && (
            <p className="mt-1.5 text-xs text-muted">
              {r.readCount} lus · {r.createdCount} créés · {r.updatedCount} mis à jour · {r.details?.removed ?? 0} retirés des blacklists · {r.details?.unmatched ?? 0} non rapprochés
              {r.details?.closed ? ` · ${r.details.closed} fermetures` : ''}
            </p>
          )}
          {r.details?.notes?.map((n, i) => <p key={i} className="mt-1 text-xs">{n}</p>)}
          {!!r.details?.unmatchedSample?.length && <p className="mt-1 text-[11px] text-muted">Exemples non rapprochés : {r.details.unmatchedSample.join(', ')}</p>}
          {r.error && <p className="mt-1 text-xs text-danger">{r.error}</p>}
        </li>
      ))}
    </ul>
  );
}

function AddMcpDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (key: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const m = useMutation({
    mutationFn: () => api<{ key: string }>('/api/connectors/mcp', { method: 'POST', body: { label, url } }),
    onSuccess: (r) => {
      toast('MCP ajouté. Renseignez son jeton puis testez la connexion.');
      qc.invalidateQueries({ queryKey: ['connectors'] });
      onOpenChange(false);
      setLabel('');
      setUrl('');
      onCreated(r.key);
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Ajouter un serveur MCP"
      description="Outil interne ou source de signaux exposé en MCP (HTTP streamable). La plateforme n’appellera que les outils de lecture que vous autoriserez."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Annuler</Button><Button variant="primary" disabled={label.trim().length < 2 || !url || m.isPending} onClick={() => m.mutate()}>Ajouter</Button></>}
    >
      <div className="space-y-3">
        <div><Label>Nom</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ex. Outil interne Pharmagreen" autoFocus /></div>
        <div><Label>URL du serveur (HTTPS)</Label><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/mcp" /></div>
      </div>
    </Dialog>
  );
}
