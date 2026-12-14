import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  CircleAlert,
  Clock,
  ExternalLink,
  KeyRound,
  Lock,
  Play,
  Plus,
  Plug,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  anthropicConfigSchema,
  CLAUDE_MODELS,
  CONNECTOR_CATEGORIES,
  CRON_PRESETS,
  newId,
  suggestListForAirtableMotif,
  type ConnectorCategory,
  type ConnectorFieldDef,
} from '@pg/shared';
import { Sheet, Switch, Tabs, useConfirm } from '@/components/primitives';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  Label,
  PageHeader,
  Select,
  Skeleton,
  useToast,
} from '@/components/ui';
import { useAuth } from '@/features/auth';
import type { EnrichmentUsage } from '@/features/enrichment';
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
  /** MCP servers: authorized with the person's own account (OAuth), no token pasted. */
  oauth: { connected: boolean; redirectUrl: string } | null;
  lastRun: {
    status: string;
    startedAt: string;
    finishedAt: string | null;
    readCount: number;
    error: string | null;
  } | null;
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
  details: {
    notes?: string[];
    removed?: number;
    unmatched?: number;
    unmatchedSample?: string[];
    organizationsCreated?: number;
    closed?: number;
  } | null;
}

const useConnectors = () =>
  useQuery({
    queryKey: ['connectors'],
    queryFn: () =>
      api<{
        worker: { alive: boolean; lastSeen: string | null };
        runner: { lastRunAt: string; failed: string[]; recent: boolean } | null;
        connectors: Connector[];
      }>('/api/connectors'),
    refetchInterval: 15_000,
  });

export function ConnectorsPage() {
  const { can } = useAuth();
  const q = useConnectors();
  const [selected, setSelected] = useState<string | null>(null);
  const [addMcp, setAddMcp] = useState(false);
  const [addAirtable, setAddAirtable] = useState(false);
  const [view, setView] = useState<'web' | 'list'>('web');
  const toast = useToast();
  // Back from an OAuth authorization (the API redirects here with the outcome).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const outcome = p.get('oauth');
    if (!outcome) return;
    if (outcome === 'ok') toast(`Autorisation accordée : ${p.get('message') ?? 'connexion vérifiée.'}`);
    else toast(`Autorisation non aboutie : ${p.get('message') ?? 'erreur inconnue.'}`, 'error');
    if (p.get('key')) setSelected(p.get('key'));
    window.history.replaceState(null, '', window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (q.error) return <ErrorState error={q.error} />;
  const list = q.data?.connectors ?? [];
  const current = list.find((c) => c.key === selected) ?? null;
  const counts = list.reduce<Record<string, number>>(
    (acc, c) => ({ ...acc, [connectorState(c)]: (acc[connectorState(c)] ?? 0) + 1 }),
    {},
  );

  return (
    <>
      <PageHeader
        title="Connecteurs"
        subtitle="Les outils que la plateforme lit pour remplir le référentiel et les blacklists, automatiquement, comme un scénario Make."
        actions={
          <>
            {q.data && (q.data.worker.alive || !q.data.runner?.recent) && (
              <Badge tone={q.data.worker.alive ? 'brand' : 'warm'}>
                <span className={cn('size-1.5 rounded-full', q.data.worker.alive ? 'bg-brand' : 'bg-warm')} />
                {q.data.worker.alive ? 'Worker actif' : 'Worker arrêté'}
              </Badge>
            )}
            {q.data?.runner && (
              <span
                title={
                  q.data.runner.failed.length
                    ? `En échec au dernier passage : ${q.data.runner.failed.join(', ')}`
                    : 'Synchros planifiées par GitHub Actions : 7 h (tout), 12 h et 17 h (Webflow, lemlist).'
                }
              >
                <Badge tone={q.data.runner.recent && !q.data.runner.failed.length ? 'brand' : 'warm'}>
                  <span
                    className={cn('size-1.5 rounded-full', q.data.runner.recent ? 'bg-brand' : 'bg-warm')}
                  />
                  Synchro GitHub · {fmtAgo(q.data.runner.lastRunAt)}
                  {q.data.runner.failed.length > 0 && ` · ${q.data.runner.failed.length} en échec`}
                </Badge>
              </span>
            )}
            {can('admin') && (
              <Button onClick={() => setAddAirtable(true)}>
                <Plus size={14} /> Table Airtable
              </Button>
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
          <strong>Lecture seule.</strong> La plateforme lit vos outils et n’écrit jamais dedans : seules les
          requêtes de lecture existent dans le code, et côté MCP seuls les outils de lecture que vous
          autorisez sont appelés.
          {q.data &&
            !q.data.worker.alive &&
            !q.data.runner?.recent &&
            ' Aucune synchro automatique récente : vérifiez GitHub Actions (« Synchros planifiées ») ou lancez le worker.'}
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
              {counts.live ?? 0} synchronisé(s) · {counts.ready ?? 0} prêt(s) · {counts.todo ?? 0} à
              configurer · {counts.error ?? 0} en erreur
            </span>
          </div>
          {view === 'web' ? (
            <div className="px-2 pt-2 pb-4">
              <ConnectorWeb
                connectors={list}
                onSelect={setSelected}
                selected={selected}
                onAddMcp={can('admin') ? () => setAddMcp(true) : undefined}
              />
              <StateLegend className="justify-center" />
            </div>
          ) : (
            <ConnectorList list={list} onSelect={setSelected} />
          )}
        </Card>
      )}

      {current && <ConnectorSheet connector={current} onClose={() => setSelected(null)} />}
      <AddMcpDialog open={addMcp} onOpenChange={setAddMcp} onCreated={(k) => setSelected(k)} />
      <AddAirtableDialog open={addAirtable} onOpenChange={setAddAirtable} onCreated={(k) => setSelected(k)} />
    </>
  );
}

function ConnectorList({ list, onSelect }: { list: Connector[]; onSelect: (k: string) => void }) {
  const cats = [...new Set(list.map((c) => c.category))] as ConnectorCategory[];
  return (
    <div className="divide-y divide-border">
      {cats.map((cat) => (
        <div key={cat}>
          <p className="bg-panel-2 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
            {CONNECTOR_CATEGORIES[cat]}
          </p>
          <ul className="divide-y divide-border">
            {list
              .filter((c) => c.category === cat)
              .map((c) => {
                const st = connectorState(c);
                return (
                  <li key={c.key}>
                    <button
                      onClick={() => onSelect(c.key)}
                      className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left text-[13px] hover:bg-panel-2"
                    >
                      <Plug size={15} className="text-muted" />
                      <span className="min-w-40 flex-1">
                        <span className="font-medium">{c.label}</span>
                        <span className="block truncate text-xs text-muted">{c.feeds.join(' · ')}</span>
                      </span>
                      <Badge tone={STATE_META[st].tone}>{STATE_META[st].label}</Badge>
                      <span className="w-44 text-xs text-muted">
                        {c.lastSuccessAt
                          ? `Dernière synchro ${fmtAgo(c.lastSuccessAt)}`
                          : 'Jamais synchronisé'}
                      </span>
                      <span className="w-44 text-xs text-muted">
                        {c.nextRunAt
                          ? `Prochaine ${fmtDateTime(c.nextRunAt)}`
                          : c.availability === 'planned'
                            ? 'Phase suivante'
                            : 'Non planifié'}
                      </span>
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
    mutationFn: () =>
      api<{ ok: boolean; message: string }>(`/api/connectors/${c.key}/test`, { method: 'POST' }),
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
      toast('Connecteur supprimé. Ses entrées de blacklist ont été retirées.');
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
          <Badge>
            <Lock size={10} /> lecture seule
          </Badge>
        </span>
      }
      description={c.description}
      footer={
        c.availability === 'available' && admin ? (
          <>
            {(c.kind === 'mcp' || c.key.startsWith('airtable_')) && (
              <Button
                variant="ghost"
                className="mr-auto text-danger"
                onClick={async () =>
                  (await confirm({
                    title: `Supprimer « ${c.label} » ?`,
                    description:
                      'Ses secrets sont effacés et les entrées de blacklist qu’il alimentait sont retirées (tracé).',
                    danger: true,
                    confirmLabel: 'Supprimer',
                  })) && remove.mutate()
                }
              >
                <Trash2 size={14} /> Supprimer
              </Button>
            )}
            <Button onClick={() => test.mutate()} disabled={test.isPending}>
              <RefreshCw size={14} className={test.isPending ? 'animate-spin' : ''} /> Tester la connexion
            </Button>
            {c.key !== 'anthropic' && (
              <Button
                variant="primary"
                onClick={() => run.mutate()}
                disabled={!c.lastTestOk || run.isPending}
              >
                <Play size={14} /> Lancer maintenant
              </Button>
            )}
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
            <div
              className={cn(
                'mb-4 flex items-start gap-2 rounded-md border px-3 py-2 text-[13px]',
                c.lastTestOk
                  ? 'border-brand/30 bg-brand-soft text-brand'
                  : 'border-danger/30 bg-hot-soft text-danger',
              )}
            >
              {c.lastTestOk ? (
                <CheckCircle2 size={15} className="mt-0.5 shrink-0" />
              ) : (
                <XCircle size={15} className="mt-0.5 shrink-0" />
              )}
              <span>
                {c.lastTestMessage} <span className="opacity-70">({fmtAgo(c.lastTestAt)})</span>
              </span>
            </div>
          )}
          <Tabs
            className="mb-4"
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'setup', label: 'Accès & synchro' },
              { value: 'mapping', label: 'Ce qu’il alimente' },
              { value: 'runs', label: 'Historique' },
            ]}
          />
          {tab === 'setup' && <SetupTab c={c} admin={admin} onPatch={(b) => patch.mutate(b)} />}
          {tab === 'mapping' && (
            <MappingTab
              key={c.lastTestAt ?? 'never'}
              c={c}
              admin={admin}
              onSave={(config) =>
                patch.mutate(
                  { config },
                  {
                    onSuccess: () =>
                      toast('Mapping enregistré. Il s’applique à la prochaine synchronisation.'),
                  },
                )
              }
            />
          )}
          {tab === 'runs' && <RunsTab connectorKey={c.key} />}
        </>
      )}
    </Sheet>
  );
}

/**
 * « Se connecter avec mon compte » (OAuth, standard MCP): the platform registers itself with the tool's authorization
 * server, the person approves in the browser, tokens are stored encrypted and refreshed on their own.
 */
function McpOAuth({ c, admin }: { c: Connector; admin: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const start = useMutation({
    mutationFn: () =>
      api<{ authorizeUrl?: string; authorized?: boolean; ok?: boolean; message?: string }>(
        `/api/connectors/${c.key}/oauth/start`,
        { method: 'POST' },
      ),
    onSuccess: (r) => {
      if (r.authorizeUrl) window.location.assign(r.authorizeUrl);
      else {
        if (r.ok) toast('Déjà autorisé : connexion vérifiée.');
        else toast(r.message ?? 'Autorisé, mais le test a échoué.', 'error');
        qc.invalidateQueries({ queryKey: ['connectors'] });
      }
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const disconnect = useMutation({
    mutationFn: () => api(`/api/connectors/${c.key}/oauth/disconnect`, { method: 'POST' }),
    onSuccess: () => {
      toast('Autorisation retirée de cet outil.');
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
  });
  const connected = !!c.oauth?.connected;
  const isAirtable = c.key === 'airtable';
  const missingClient = isAirtable && !c.config.oauthClientId;
  const [clientId, setClientId] = useState(String(c.config.oauthClientId ?? ''));
  const saveClient = useMutation({
    mutationFn: (v: string) =>
      api(`/api/connectors/${c.key}`, { method: 'PATCH', body: { config: { oauthClientId: v } } }),
    onSuccess: () => {
      toast('Client ID enregistré : vous pouvez vous connecter.');
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <div className="rounded-md border border-border p-3 text-[13px]">
      {isAirtable && (
        <div className="mb-2 space-y-1 text-[12px] text-muted">
          <p>
            Pour se connecter sans jeton : créez une fois une intégration sur{' '}
            <a
              href="https://airtable.com/create/oauth"
              target="_blank"
              rel="noreferrer noopener"
              className="text-brand hover:underline"
            >
              airtable.com/create/oauth
            </a>
            , avec uniquement les scopes <code>data.records:read</code> et <code>schema.bases:read</code>, et
            cette URL de retour :
          </p>
          <p className="flex items-center gap-2">
            <code className="rounded bg-panel-2 px-1.5 py-0.5 text-text">{c.oauth?.redirectUrl}</code>
            <button
              type="button"
              className="text-brand hover:underline"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(c.oauth?.redirectUrl ?? '')
                  .then(() => toast('URL de retour copiée.'))
              }
            >
              Copier
            </button>
          </p>
          <div className="flex items-end gap-2 pt-1">
            <div className="flex-1">
              <Label>Client ID de l’intégration</Label>
              <Input
                disabled={!admin}
                placeholder="Collez le Client ID affiché par Airtable"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              disabled={
                !admin ||
                !clientId.trim() ||
                clientId.trim() === String(c.config.oauthClientId ?? '') ||
                saveClient.isPending
              }
              onClick={() => saveClient.mutate(clientId.trim())}
            >
              Enregistrer
            </Button>
          </div>
          <p>
            Si Airtable a généré un secret, collez-le dans « OAuth : Client secret » plus bas. Ne collez rien
            dans « Personal Access Token » si vous utilisez l’OAuth.
          </p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium">
          <ShieldCheck size={14} className={connected ? 'text-brand' : 'text-muted'} />
          {connected ? 'Autorisé avec votre compte (OAuth)' : 'Connexion avec votre compte (OAuth)'}
        </span>
        {admin && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={connected ? 'ghost' : 'primary'}
              disabled={start.isPending || missingClient}
              onClick={() => start.mutate()}
            >
              {connected ? 'Ré-autoriser' : 'Se connecter avec mon compte'}
            </Button>
            {connected && (
              <Button
                size="sm"
                variant="ghost"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate()}
              >
                Déconnecter
              </Button>
            )}
          </div>
        )}
      </div>
      {missingClient && (
        <p className="mt-1 text-[12px] text-warm">
          Bouton inactif : enregistrez d’abord le Client ID ci-dessus.
        </p>
      )}
      {isAirtable && c.secrets.token?.configured && (
        <p className="mt-1 text-[12px] text-warm">
          Un Personal Access Token est enregistré : s’il est valide (« pat… »), il est utilisé à la place de
          l’OAuth. Retirez-le si vous passez par l’OAuth.
        </p>
      )}
      <p className="mt-1 text-[11px] text-muted">
        {isAirtable
          ? 'Airtable vous demande d’autoriser l’accès en lecture aux bases que vous choisissez. L’accès se renouvelle seul (il expire après 60 jours sans aucune synchro). Un Personal Access Token collé reste prioritaire.'
          : 'L’outil vous demande d’autoriser l’accès, comme une application tierce : aucun jeton à copier. L’accès se renouvelle seul ; seuls les outils de lecture que vous cochez sont appelés. Si l’outil fournit plutôt un jeton, collez-le ci-dessous.'}
      </p>
    </div>
  );
}

function SetupTab({
  c,
  admin,
  onPatch,
}: {
  c: Connector;
  admin: boolean;
  onPatch: (b: Record<string, unknown>) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [cron, setCron] = useState(c.scheduleCron ?? '');
  useEffect(() => setCron(c.scheduleCron ?? ''), [c.scheduleCron]);
  const saveSecret = useMutation({
    mutationFn: ({ field, value }: { field: string; value: string }) =>
      api<{ last4: string }>(`/api/connectors/${c.key}/secret`, { method: 'PUT', body: { field, value } }),
    onSuccess: (r, v) => {
      toast(`Secret enregistré et chiffré (…${r.last4}). Testez la connexion.`);
      setValues((s) => ({ ...s, [v.field]: '' }));
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  // The Airtable OAuth client id is edited in the OAuth block itself.
  const removeSecret = useMutation({
    mutationFn: (field: string) => api(`/api/connectors/${c.key}/secret/${field}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Secret retiré.');
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const textFields = c.fields.filter((f) => f.type !== 'secret' && !(c.oauth && f.key === 'oauthClientId'));
  const preset = CRON_PRESETS.some((p) => p.value === cron);

  return (
    <div className="space-y-5">
      <section>
        <p className="mb-2 text-[13px] font-semibold">Accès</p>
        {c.fields.length === 0 && c.kind !== 'mcp' && (
          <p className="text-[13px] text-muted">
            Aucun identifiant nécessaire : données publiques en accès libre.
          </p>
        )}
        <div className="space-y-3">
          {c.kind === 'mcp' && (
            <div>
              <Label>URL du serveur MCP</Label>
              <Input
                defaultValue={String(c.config.url ?? '')}
                disabled={!admin}
                onBlur={(e) =>
                  e.target.value !== c.config.url && onPatch({ config: { url: e.target.value } })
                }
              />
            </div>
          )}
          {c.oauth && <McpOAuth c={c} admin={admin} />}
          {c.fields
            .filter((f) => f.type === 'secret')
            .map((f) => {
              const s = c.secrets[f.key];
              return (
                <div key={f.key}>
                  <Label className="flex items-center justify-between">
                    <span>{f.label}</span>
                    {s?.configured ? (
                      <span className="flex items-center gap-1 text-brand">
                        <KeyRound size={11} /> configuré {s.last4 ? `…${s.last4}` : ''}
                      </span>
                    ) : (
                      <span className="text-warm">non configuré</span>
                    )}
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      type="password"
                      autoComplete="off"
                      disabled={!admin}
                      placeholder={s?.configured ? 'Remplacer le secret…' : f.placeholder}
                      value={values[f.key] ?? ''}
                      onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                    />
                    <Button
                      disabled={!admin || (values[f.key]?.length ?? 0) < 4 || saveSecret.isPending}
                      onClick={() => saveSecret.mutate({ field: f.key, value: values[f.key] ?? '' })}
                    >
                      Enregistrer
                    </Button>
                    {s?.configured && admin && (
                      <Button
                        variant="ghost"
                        disabled={removeSecret.isPending}
                        onClick={() => removeSecret.mutate(f.key)}
                        aria-label={`Retirer ${f.label}`}
                      >
                        Retirer
                      </Button>
                    )}
                  </div>
                  {f.help && <p className="mt-1 text-[11px] text-muted">{f.help}</p>}
                </div>
              );
            })}
          {textFields.map((f) => (
            <div key={f.key}>
              <Label>{f.label}</Label>
              <Input
                placeholder={f.placeholder}
                disabled={!admin}
                defaultValue={String(c.config[f.key] ?? '')}
                onBlur={(e) =>
                  e.target.value !== (c.config[f.key] ?? '') &&
                  onPatch({ config: { [f.key]: e.target.value } })
                }
              />
            </div>
          ))}
        </div>
        {c.scopes.length > 0 && (
          <div className="mt-3 rounded-md bg-panel-2 px-3 py-2 text-xs">
            <p className="mb-1 flex items-center gap-1.5 font-medium">
              <ShieldCheck size={13} /> Droits minimum à accorder (lecture seule)
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {c.scopes.map((s) => (
                <li key={s}>
                  <code className="rounded bg-panel px-1.5 py-0.5">{s}</code>
                </li>
              ))}
            </ul>
            {c.docsUrl && (
              <a
                href={c.docsUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="mt-1.5 inline-flex items-center gap-1 text-brand hover:underline"
              >
                Documentation officielle <ExternalLink size={10} />
              </a>
            )}
          </div>
        )}
      </section>

      {c.key !== 'anthropic' && (
        <section>
          <p className="mb-2 text-[13px] font-semibold">Synchronisation automatique</p>
          <div className="space-y-3 rounded-lg border border-border p-3 text-[13px]">
            <label className="flex items-center justify-between gap-3">
              <span>
                Activer la synchronisation planifiée
                <span className="block text-[11px] text-muted">
                  {c.lastTestOk
                    ? 'Le worker lancera ce connecteur tout seul à la fréquence choisie.'
                    : 'Disponible après un test de connexion réussi.'}
                </span>
              </span>
              <Switch
                checked={c.enabled}
                disabled={!admin || (!c.lastTestOk && !c.enabled)}
                onChange={(v) => onPatch({ enabled: v })}
                label="Activer"
              />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <span>Fréquence</span>
              <Select
                disabled={!admin}
                value={preset ? cron : 'custom'}
                onChange={(e) => {
                  if (e.target.value !== 'custom') {
                    setCron(e.target.value);
                    onPatch({ scheduleCron: e.target.value });
                  } else setCron('');
                }}
              >
                {CRON_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
                <option value="custom">Personnalisée (cron)…</option>
              </Select>
              {!preset && (
                <>
                  <Input
                    className="w-40 font-mono text-xs"
                    disabled={!admin}
                    value={cron}
                    placeholder="0 */4 * * *"
                    onChange={(e) => setCron(e.target.value)}
                  />
                  <Button
                    size="sm"
                    disabled={!admin || !cron}
                    onClick={() => onPatch({ scheduleCron: cron })}
                  >
                    Appliquer
                  </Button>
                </>
              )}
            </div>
            <p className="text-xs text-muted">
              {c.nextRunAt
                ? `Prochaine exécution : ${fmtDateTime(c.nextRunAt)} (heure de Paris).`
                : 'Aucune exécution planifiée.'}{' '}
              Après chaque synchro : règles de blacklist → scores → listes.
            </p>
          </div>
        </section>
      )}
    </div>
  );
}

// ─── Mapping tab (what the connector feeds) ────────────────────────────────────

function useOrgLists() {
  return useQuery({
    queryKey: ['suppression-lists'],
    queryFn: () => api<SuppressionList[]>('/api/suppression/lists'),
  });
}

function ListSelect({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  disabled?: boolean;
}) {
  const lists = useOrgLists();
  return (
    <Select
      disabled={disabled}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
      className={cn('w-56', !value && 'text-muted')}
    >
      <option value="">— Ignorer —</option>
      {lists.data
        ?.filter((l) => l.scope === 'org' || l.scope === 'email')
        .map((l) => (
          <option key={l.key} value={l.key}>
            {l.label}
          </option>
        ))}
    </Select>
  );
}

function MappingTab({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (config: Record<string, unknown>) => void;
}) {
  if (c.key === 'finess') {
    return (
      <div className="space-y-3 text-[13px]">
        <p>
          FINESS alimente le <strong>référentiel des officines</strong> (catégorie 620) : création des
          nouvelles officines, mise à jour des adresses et SIRET, passage en « fermée ».
        </p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>
            Officine apparue depuis la dernière synchro et ouverte depuis moins de 6 mois → signal « ouverture
            d’officine ».
          </li>
          <li>Officine fermée → exclue du scoring et des listes.</li>
          <li>
            Le premier import (environ 22 000 officines, fichier de ~50 Mo) peut prendre quelques minutes.
          </li>
          <li>Les 600 officines de démonstration restent à part (marquées « démo »).</li>
        </ul>
        <p className="rounded-md bg-panel-2 px-3 py-2 text-xs text-muted">
          Pourquoi en plus de HubSpot ? FINESS est publié chaque jour par l’ANS : c’est la source officielle.
          La copie dans HubSpot est un instantané, et les deux sont reliées par le numéro FINESS.
        </p>
      </div>
    );
  }
  if (c.key === 'hubspot') return <HubspotMapping c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'airtable' || c.key.startsWith('airtable_'))
    return <AirtableMapping c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'webflow') return <WebflowMapping c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'brevo') return <BrevoMapping c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'lemlist') return <LemlistInfo c={c} />;
  if (c.key.startsWith('calendly')) return <CalendlyMapping c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'anthropic') return <ClaudeSettings c={c} admin={admin} onSave={onSave} />;
  if (c.key === 'rpps') {
    return (
      <div className="space-y-3 text-[13px]">
        <p>
          L’Annuaire Santé (RPPS, open data ANS) alimente les <strong>contacts</strong> : chaque titulaire
          d’officine est rattaché à son officine par le n° FINESS du site.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>Nouveau titulaire sur une officine déjà connue → signal « changement de titulaire (RPPS) ».</li>
          <li>Ancien titulaire absent de l’annuaire → gardé, mais n’est plus décisionnaire.</li>
          <li>
            Importez FINESS avant : un titulaire dont le FINESS est inconnu est ignoré (compté dans
            l’historique).
          </li>
          <li>Environ 24 000 titulaires : le premier import prend quelques minutes.</li>
        </ul>
      </div>
    );
  }
  if (c.kind === 'mcp') return <McpMapping c={c} admin={admin} onSave={onSave} />;
  return null;
}

type Stage = { id: string; label: string; pipeline: string; listKey: string | null };
type Lifecycle = { value: string; label: string; listKey: string | null };

function HubspotMapping({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const [stages, setStages] = useState<Stage[]>((c.config.dealStages as Stage[]) ?? []);
  const [lifecycle, setLifecycle] = useState<Lifecycle[]>((c.config.lifecycle as Lifecycle[]) ?? []);
  const [finessProperty, setFinessProperty] = useState(
    String(c.config.finessProperty ?? 'finess_geographique'),
  );
  const [siretProperty, setSiretProperty] = useState(String(c.config.siretProperty ?? 'siret'));
  if (stages.length === 0 && lifecycle.length === 0) {
    return (
      <EmptyState title="Testez la connexion d’abord" icon={<CircleAlert size={20} />}>
        Le test charge vos pipelines et stades de cycle de vie depuis HubSpot et propose un mapping
        automatique.
      </EmptyState>
    );
  }
  const pipelines = [...new Set(stages.map((s) => s.pipeline))];
  return (
    <div className="space-y-5 text-[13px]">
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <Label>Propriété entreprise contenant le FINESS</Label>
          <Input
            disabled={!admin}
            value={finessProperty}
            onChange={(e) => setFinessProperty(e.target.value)}
          />
        </div>
        <div>
          <Label>Propriété entreprise contenant le SIRET</Label>
          <Input disabled={!admin} value={siretProperty} onChange={(e) => setSiretProperty(e.target.value)} />
        </div>
      </div>
      <section>
        <p className="mb-1 font-semibold">Cycle de vie de l’entreprise → blacklist</p>
        <ul className="divide-y divide-border rounded-md border border-border">
          {lifecycle.map((l, i) => (
            <li key={l.value} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span>{l.label}</span>
              <ListSelect
                disabled={!admin}
                value={l.listKey}
                onChange={(v) => setLifecycle(lifecycle.map((x, j) => (j === i ? { ...x, listKey: v } : x)))}
              />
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
                  <ListSelect
                    disabled={!admin}
                    value={s.listKey}
                    onChange={(v) => setStages(stages.map((x, j) => (j === i ? { ...x, listKey: v } : x)))}
                  />
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted">
        Les blacklists alimentées par HubSpot sont resynchronisées à chaque passage : une officine qui sort
        d’une étape sort de la blacklist (avec la raison tracée).
      </p>
      {admin && (
        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() => onSave({ dealStages: stages, lifecycle, finessProperty, siretProperty })}
          >
            Enregistrer le mapping
          </Button>
        </div>
      )}
    </div>
  );
}

function AirtableMapping({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const fields = (c.discovered?.fields as Array<{ name: string; choices: string[] }>) ?? [];
  const fieldNames = fields.map((f) => f.name);
  const [cfg, setCfg] = useState({
    finessField: String(c.config.finessField ?? ''),
    siretField: String(c.config.siretField ?? 'SIREN'),
    statusField: String(c.config.statusField ?? ''),
    activeStatuses: ((c.config.activeStatuses as string[]) ?? []).join(', '),
    motifField: String(c.config.motifField ?? ''),
  });
  const [defaultListKey, setDefaultListKey] = useState<string | null>(
    (c.config.defaultListKey as string | null) ?? 'manuel',
  );
  const statusChoices = fields.find((f) => f.name === cfg.statusField)?.choices ?? [];
  const initialStatus = (c.config.statusMap as Array<{ value: string; listKey: string | null }>) ?? [];
  const [statusMap, setStatusMap] = useState<Array<{ value: string; listKey: string | null }>>(initialStatus);
  useEffect(() => {
    if (statusChoices.length)
      setStatusMap((prev) =>
        statusChoices.map((v) => prev.find((m) => m.value === v) ?? { value: v, listKey: null }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.statusField, statusChoices.join('|')]);
  const choices = fields.find((f) => f.name === cfg.motifField)?.choices ?? [];
  const initialMotifs = (c.config.motifs as Array<{ value: string; listKey: string | null }>) ?? [];
  const [motifs, setMotifs] = useState<Array<{ value: string; listKey: string | null }>>(
    choices.length
      ? choices.map(
          (v) =>
            initialMotifs.find((m) => m.value === v) ?? { value: v, listKey: suggestListForAirtableMotif(v) },
        )
      : initialMotifs,
  );
  const fieldInput = (k: keyof typeof cfg, label: string, optional = false) => (
    <div>
      <Label>{label}</Label>
      {fieldNames.length ? (
        <Select
          key={k}
          disabled={!admin}
          className="w-full"
          value={cfg[k]}
          onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })}
        >
          {optional && <option value="">— Aucun —</option>}
          {cfg[k] && !fieldNames.includes(cfg[k]) && <option value={cfg[k]}>{cfg[k]} (introuvable)</option>}
          {fieldNames.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          disabled={!admin}
          value={cfg[k]}
          placeholder={optional ? 'Facultatif' : ''}
          onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })}
        />
      )}
    </div>
  );
  const mapRows = (
    rows: Array<{ value: string; listKey: string | null }>,
    set: (r: Array<{ value: string; listKey: string | null }>) => void,
  ) => (
    <ul className="divide-y divide-border rounded-md border border-border">
      {rows.map((m, i) => (
        <li key={m.value} className="flex items-center justify-between gap-2 px-3 py-1.5">
          <span>{m.value}</span>
          <ListSelect
            disabled={!admin}
            value={m.listKey}
            onChange={(v) => set(rows.map((x, j) => (j === i ? { ...x, listKey: v } : x)))}
          />
        </li>
      ))}
    </ul>
  );
  return (
    <div className="space-y-5 text-[13px]">
      {!fieldNames.length && (
        <p className="rounded-md bg-panel-2 px-3 py-2 text-xs text-muted">
          Testez la connexion pour charger la liste des champs de la table.
        </p>
      )}
      <p className="text-muted">
        Chaque ligne de la table est rattachée à une officine (FINESS, sinon SIRET / SIREN) puis placée dans
        une blacklist. Une ligne qui disparaît de la table sort de la blacklist au passage suivant.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {fieldInput('siretField', 'Champ SIRET / SIREN')}
        {fieldInput('finessField', 'Champ FINESS (facultatif)', true)}
        {fieldInput('statusField', 'Champ statut (facultatif)', true)}
        <div>
          <Label>Ne garder que ces statuts (vide = toutes les lignes)</Label>
          <Input
            disabled={!admin}
            value={cfg.activeStatuses}
            onChange={(e) => setCfg({ ...cfg, activeStatuses: e.target.value })}
            placeholder="Ex. Donatrice, Partenaire"
          />
        </div>
        {fieldInput('motifField', 'Champ motif (facultatif)', true)}
        <div>
          <Label>Blacklist par défaut</Label>
          <ListSelect disabled={!admin} value={defaultListKey} onChange={setDefaultListKey} />
        </div>
      </div>
      {statusMap.length > 0 && (
        <section>
          <p className="mb-1 font-semibold">
            Statut → blacklist{' '}
            <span className="font-normal text-muted">(prioritaire ; « Ignorer » = blacklist par défaut)</span>
          </p>
          {mapRows(statusMap, setStatusMap)}
        </section>
      )}
      {cfg.motifField && (
        <section>
          <p className="mb-1 font-semibold">Motif → blacklist</p>
          {motifs.length === 0 ? (
            <p className="text-xs text-muted">
              Les motifs seront rattachés automatiquement (Client → Clients actifs, En cours → En cours
              commercial, Refus → Pas intéressé, Pharmacall → Portefeuille Pharmacall, sinon blacklist par
              défaut).
            </p>
          ) : (
            mapRows(motifs, setMotifs)
          )}
        </section>
      )}
      {admin && (
        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              onSave({
                ...cfg,
                activeStatuses: cfg.activeStatuses
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
                statusMap: statusMap.filter((m) => m.listKey),
                motifs,
                defaultListKey,
              })
            }
          >
            Enregistrer le mapping
          </Button>
        </div>
      )}
    </div>
  );
}

type WfForm = { elementId: string; name: string; pages: string[]; role: 'simulator' | 'contact' | 'ignore' };
const WF_ROLES = [
  { value: 'simulator', label: 'Simulateur terminé' },
  { value: 'contact', label: 'Demande de contact' },
  { value: 'ignore', label: 'Ignorer' },
] as const;

function WebflowMapping({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const saved = (c.config.forms as WfForm[]) ?? [];
  const found = (c.discovered?.forms as WfForm[]) ?? [];
  const merged = [
    ...found.map((f) => ({ ...f, role: saved.find((s) => s.elementId === f.elementId)?.role ?? f.role })),
    ...saved.filter((s) => !found.some((f) => f.elementId === s.elementId)),
  ];
  const [forms, setForms] = useState<WfForm[]>(merged);
  const [days, setDays] = useState(Number(c.config.inboundExclusionDays ?? 30));
  return (
    <div className="space-y-5 text-[13px]">
      <p className="text-muted">
        Chaque envoi de formulaire devient un <strong>signal</strong> rattaché à l’officine par l’email
        (contact ou email de l’officine). Un email inconnu part dans la <strong>revue d’identité</strong>. Le
        contenu des messages n’est jamais copié.
      </p>
      {forms.length === 0 ? (
        <EmptyState title="Testez la connexion d’abord" icon={<CircleAlert size={20} />}>
          Le test liste les formulaires du site et propose un rôle pour chacun.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {forms.map((f, i) => (
            <li key={f.elementId} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate font-medium">{f.name}</p>
                <p className="truncate text-xs text-muted">
                  {f.pages.length ? f.pages.join(' · ') : f.elementId}
                </p>
              </div>
              <Select
                disabled={!admin}
                className="w-48 shrink-0"
                value={f.role}
                onChange={(e) =>
                  setForms(
                    forms.map((x, j) => (j === i ? { ...x, role: e.target.value as WfForm['role'] } : x)),
                  )
                }
              >
                {WF_ROLES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-end gap-3">
        <div>
          <Label>Exclusion lemlist d’un lead inbound (jours)</Label>
          <Input
            disabled={!admin}
            type="number"
            min={1}
            max={365}
            className="w-32"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </div>
        <p className="pb-2 text-xs text-muted">
          Un lead qui remplit le simulateur ou le formulaire reste inbound : il est traité par les
          commerciaux, jamais poussé dans une séquence.
        </p>
      </div>
      {admin && (
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => onSave({ forms, inboundExclusionDays: days })}>
            Enregistrer
          </Button>
        </div>
      )}
    </div>
  );
}

function BrevoMapping({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const lists = (c.discovered?.lists as Array<{ id: number; name: string; size: number | null }>) ?? [];
  const [selected, setSelected] = useState<number[]>((c.config.simulatorListIds as number[]) ?? []);
  const [days, setDays] = useState(Number(c.config.inboundExclusionDays ?? 30));
  const [seqDays, setSeqDays] = useState(Number(c.config.sequenceDays ?? 8));
  const toggle = (id: number) =>
    setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="space-y-5 text-[13px]">
      <ul className="list-disc space-y-1 pl-5 text-muted">
        <li>
          Les membres des listes « simulateur » cochées → signal « simulateur terminé » (compté une seule fois
          avec Webflow le même jour).
        </li>
        <li>
          Pendant la <strong>séquence de relance</strong> (3 emails sur 7 jours), le lead est en blacklist{' '}
          <strong>Séquence simulateur en cours</strong> : aucun email ni séquence ne peut partir, même en
          ré-incluant le contact à la main. À la fin, sans RDV Calendly, un signal « Relance simulateur
          terminée sans RDV » apparaît (liste « Fin de relance simulateur → à rappeler »).
        </li>
        <li>
          Les contacts désinscrits ou bloqués dans Brevo → blacklist <strong>Désinscrits</strong> (permanente,
          jamais retirée).
        </li>
        <li>Les ouvertures et clics des emails d’automation ne sont pas exposés par l’API Brevo.</li>
      </ul>
      {lists.length === 0 ? (
        <EmptyState title="Testez la connexion d’abord" icon={<CircleAlert size={20} />}>
          Le test charge vos listes Brevo.
        </EmptyState>
      ) : (
        <section>
          <p className="mb-1 font-semibold">Listes du simulateur</p>
          <ul className="max-h-72 divide-y divide-border overflow-auto rounded-md border border-border">
            {lists.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span>
                  {l.name}{' '}
                  <span className="text-xs text-muted">
                    #{l.id}
                    {l.size !== null ? ` · ${l.size} contacts` : ''}
                  </span>
                </span>
                <Switch
                  disabled={!admin}
                  checked={selected.includes(l.id)}
                  onChange={() => toggle(l.id)}
                  label={l.name}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap gap-6">
        <div>
          <Label>Exclusion lemlist d’un lead inbound (jours)</Label>
          <Input
            disabled={!admin}
            type="number"
            min={1}
            max={365}
            className="w-32"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          />
        </div>
        <div>
          <Label>Durée de la séquence de relance (jours)</Label>
          <Input
            disabled={!admin}
            type="number"
            min={1}
            max={60}
            className="w-32"
            value={seqDays}
            onChange={(e) => setSeqDays(Number(e.target.value))}
          />
          <p className="mt-1 text-[11px] text-muted">
            Automation Brevo actuelle : 10 min + 2 j + 5 j = 7 j, plus 1 j de marge. La même durée s’applique
            côté Webflow.
          </p>
        </div>
      </div>
      {admin && (
        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              onSave({ simulatorListIds: selected, inboundExclusionDays: days, sequenceDays: seqDays })
            }
          >
            Enregistrer
          </Button>
        </div>
      )}
    </div>
  );
}

function ClaudeSettings({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const cfg = anthropicConfigSchema.parse(c.config ?? {});
  const [d, setD] = useState(cfg);
  const usage = useQuery({
    queryKey: ['enrichment-usage'],
    queryFn: () => api<EnrichmentUsage>('/api/enrichment/usage'),
  });
  const num = (k: keyof typeof d, v: string) => setD({ ...d, [k]: Number(v) });
  return (
    <div className="space-y-5 text-[13px]">
      <ul className="list-disc space-y-1 pl-5 text-muted">
        <li>
          <strong>Recherche</strong> : Claude cherche sur le web (au plus {d.maxSearches} recherche(s) par
          officine) et lit le site de l’officine. LinkedIn est bloqué. Chaque fait doit venir d’une page
          réellement consultée, sinon il est écarté.
        </li>
        <li>
          <strong>Rédaction</strong> : l’accroche n’utilise que les faits que vous gardez. Mots interdits et
          chiffres non vérifiables sont contrôlés comme d’habitude.
        </li>
        <li>
          Une officine enrichie n’est pas re-cherchée avant {d.cacheDays} jours, sauf si vous cliquez «
          Relancer ».
        </li>
        <li>
          Les données envoyées à Anthropic : nom, adresse et groupement de l’officine, nom du titulaire,
          signal détecté. Rien d’autre.
        </li>
      </ul>
      {usage.data && (
        <div className="rounded-md bg-panel-2 px-3 py-2">
          Ce mois-ci : <strong>{usage.data.spentEur.toFixed(2)} €</strong> sur {usage.data.budgetEur} € ·{' '}
          {usage.data.doneThisMonth} officine(s) enrichie(s)
          {usage.data.avgEur !== null ? ` · ${usage.data.avgEur.toFixed(3)} € en moyenne` : ''}
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <Label>Modèle de recherche</Label>
          <Select
            disabled={!admin}
            className="w-full"
            value={d.researchModel}
            onChange={(e) => setD({ ...d, researchModel: e.target.value as typeof d.researchModel })}
          >
            {CLAUDE_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Modèle de rédaction</Label>
          <Select
            disabled={!admin}
            className="w-full"
            value={d.writingModel}
            onChange={(e) => setD({ ...d, writingModel: e.target.value as typeof d.writingModel })}
          >
            {CLAUDE_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Budget mensuel (€)</Label>
          <Input
            disabled={!admin}
            type="number"
            min={0}
            max={5000}
            className="w-32"
            value={d.monthlyBudgetEur}
            onChange={(e) => num('monthlyBudgetEur', e.target.value)}
          />
        </div>
        <div>
          <Label>Recherches web max par officine</Label>
          <Input
            disabled={!admin}
            type="number"
            min={0}
            max={5}
            className="w-32"
            value={d.maxSearches}
            onChange={(e) => num('maxSearches', e.target.value)}
          />
        </div>
        <div>
          <Label>Cache (jours)</Label>
          <Input
            disabled={!admin}
            type="number"
            min={1}
            max={365}
            className="w-32"
            value={d.cacheDays}
            onChange={(e) => num('cacheDays', e.target.value)}
          />
        </div>
        <div>
          <Label>Confiance minimale pour garder un fait (0 à 1)</Label>
          <Input
            disabled={!admin}
            type="number"
            step={0.05}
            min={0}
            max={1}
            className="w-32"
            value={d.minConfidence}
            onChange={(e) => num('minConfidence', e.target.value)}
          />
        </div>
      </div>
      <p className="text-[11px] text-muted">
        Tarifs Anthropic au 27/11/2026 : Haiku 5.5 0,10 $ / 0,50 $ par million de tokens, Sonnet 5.5 2 $ / 10
        $, Opus 5.5 4 $ / 20 $ ; recherche web 0,01 $. Budget converti à {d.eurPerUsd} € pour 1 $.
      </p>
      {admin && (
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => onSave(d)}>
            Enregistrer
          </Button>
        </div>
      )}
    </div>
  );
}

function CalendlyMapping({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const types = (c.discovered?.eventTypes as Array<{ name: string; questions: string[] }>) ?? [];
  const [freeze, setFreeze] = useState(Number(c.config.freezeDaysAfter ?? 30));
  const [pharmacyQ, setPharmacyQ] = useState(String(c.config.pharmacyQuestion ?? 'pharmacie'));
  const [phoneQ, setPhoneQ] = useState(String(c.config.phoneQuestion ?? 'téléphone'));
  return (
    <div className="space-y-5 text-[13px]">
      <ul className="list-disc space-y-1 pl-5 text-muted">
        <li>
          Chaque RDV (pris, annulé, absent) apparaît dans l’écran <strong>Rendez-vous</strong> avec
          l’officine, la personne, le créneau et le canal (inbound simulateur ou site, outbound lemlist, UTM).
        </li>
        <li>
          Rattachement à l’officine : email, puis téléphone, sinon passage en{' '}
          <strong>Revue d’identité</strong> avec le nom de pharmacie saisi.
        </li>
        <li>
          RDV confirmé → blacklist <strong>RDV planifié</strong> jusqu’à la date du RDV + {freeze} j ; RDV
          annulé → retiré de la blacklist.
        </li>
        <li>Les réponses libres (« tout ce qui pourra être utile… ») ne sont jamais copiées.</li>
        <li>
          Relu toutes les 5 minutes. En production, le webhook signé déclenche la relecture en quelques
          secondes (voir docs/RUNBOOK.md).
        </li>
      </ul>
      {types.length > 0 && (
        <section>
          <p className="mb-1 font-semibold">Types de RDV actifs</p>
          <ul className="divide-y divide-border rounded-md border border-border">
            {types.map((t) => (
              <li key={t.name} className="px-3 py-1.5">
                {t.name}
                <span className="block text-[11px] text-muted">
                  Questions : {t.questions.join(' · ') || '—'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap gap-4">
        <div>
          <Label>Gel après le RDV (jours)</Label>
          <Input
            disabled={!admin}
            type="number"
            min={0}
            max={180}
            className="w-32"
            value={freeze}
            onChange={(e) => setFreeze(Number(e.target.value))}
          />
        </div>
        <div>
          <Label>Question « nom de la pharmacie » contient</Label>
          <Input
            disabled={!admin}
            className="w-48"
            value={pharmacyQ}
            onChange={(e) => setPharmacyQ(e.target.value)}
          />
        </div>
        <div>
          <Label>Question « téléphone » contient</Label>
          <Input
            disabled={!admin}
            className="w-48"
            value={phoneQ}
            onChange={(e) => setPhoneQ(e.target.value)}
          />
        </div>
      </div>
      {admin && (
        <div className="flex justify-end">
          <Button
            variant="primary"
            onClick={() =>
              onSave({ freezeDaysAfter: freeze, pharmacyQuestion: pharmacyQ, phoneQuestion: phoneQ })
            }
          >
            Enregistrer
          </Button>
        </div>
      )}
    </div>
  );
}

function LemlistInfo({ c }: { c: Connector }) {
  const campaigns = (c.discovered?.campaigns as Array<{ id: string; name: string; status?: string }>) ?? [];
  return (
    <div className="space-y-4 text-[13px]">
      <p>
        lemlist est surtout une <strong>destination</strong> : les lots validés dans « Envois » y sont
        poussés. La synchro, elle, ne fait que lire :
      </p>
      <ul className="list-disc space-y-1 pl-5 text-muted">
        <li>
          Leads actifs dans une campagne → blacklist <strong>En séquence</strong> (resynchronisée à chaque
          passage).
        </li>
        <li>
          Désinscriptions lemlist → blacklist <strong>Désinscrits</strong> (permanente).
        </li>
        <li>
          Le push réel exige un lot validé par un humain <em>et</em> <code>LEMLIST_DRY_RUN=false</code> côté
          serveur ; sinon tout reste en simulation.
        </li>
      </ul>
      {campaigns.length > 0 && (
        <section>
          <p className="mb-1 font-semibold">Campagnes disponibles ({campaigns.length})</p>
          <ul className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border">
            {campaigns.map((x) => (
              <li key={x.id} className="flex justify-between px-3 py-1.5">
                <span>{x.name}</span>
                <span className="text-xs text-muted">{x.status ?? ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

type McpSource = {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  itemsPath: string;
  idType: 'finess' | 'siret' | 'email';
  idPath: string;
  reasonPath: string;
  listKey: string;
};

function McpMapping({
  c,
  admin,
  onSave,
}: {
  c: Connector;
  admin: boolean;
  onSave: (cfg: Record<string, unknown>) => void;
}) {
  const tools =
    (c.discovered?.tools as Array<{
      name: string;
      description: string;
      readOnly: boolean;
      reason: string;
    }>) ?? [];
  const [sources, setSources] = useState<McpSource[]>((c.config.sources as McpSource[]) ?? []);
  const [argsText, setArgsText] = useState<Record<string, string>>(() =>
    Object.fromEntries(sources.map((s) => [s.id, JSON.stringify(s.args ?? {}, null, 0)])),
  );
  const readable = tools.filter((t) => t.readOnly);
  const set = (i: number, patch: Partial<McpSource>) =>
    setSources(sources.map((s, j) => (j === i ? { ...s, ...patch } : s)));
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
                <span className="min-w-0 flex-1">
                  <code className="text-xs">{t.name}</code>
                  <span className="block truncate text-[11px] text-muted">
                    {t.readOnly ? t.description : `Refusé : ${t.reason}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <div className="mb-1 flex items-center justify-between">
          <p className="font-semibold">Sources de blacklist</p>
          {admin && readable.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const id = newId();
                setSources([
                  ...sources,
                  {
                    id,
                    tool: readable[0]!.name,
                    args: {},
                    itemsPath: '',
                    idType: 'finess',
                    idPath: 'finess',
                    reasonPath: '',
                    listKey: 'manuel',
                  },
                ]);
                setArgsText({ ...argsText, [id]: '{}' });
              }}
            >
              <Plus size={13} /> Ajouter une source
            </Button>
          )}
        </div>
        {sources.length === 0 && (
          <p className="text-xs text-muted">
            Choisissez un outil de lecture, indiquez où se trouve l’identifiant (FINESS, SIRET ou email) dans
            sa réponse, et la blacklist à alimenter.
          </p>
        )}
        <div className="space-y-3">
          {sources.map((s, i) => (
            <div key={s.id} className="grid gap-2 rounded-md border border-border p-3 md:grid-cols-2">
              <div>
                <Label>Outil (lecture seule)</Label>
                <Select
                  disabled={!admin}
                  className="w-full"
                  value={s.tool}
                  onChange={(e) => set(i, { tool: e.target.value })}
                >
                  {readable.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label>Arguments (JSON)</Label>
                <Input
                  disabled={!admin}
                  className="font-mono text-xs"
                  value={argsText[s.id] ?? '{}'}
                  onChange={(e) => setArgsText({ ...argsText, [s.id]: e.target.value })}
                />
              </div>
              <div>
                <Label>Chemin du tableau dans la réponse</Label>
                <Input
                  disabled={!admin}
                  placeholder="ex. records (vide = racine)"
                  value={s.itemsPath}
                  onChange={(e) => set(i, { itemsPath: e.target.value })}
                />
              </div>
              <div className="flex gap-2">
                <div className="w-28">
                  <Label>Identifiant</Label>
                  <Select
                    disabled={!admin}
                    className="w-full"
                    value={s.idType}
                    onChange={(e) => set(i, { idType: e.target.value as McpSource['idType'] })}
                  >
                    <option value="finess">FINESS</option>
                    <option value="siret">SIRET</option>
                    <option value="email">Email</option>
                  </Select>
                </div>
                <div className="flex-1">
                  <Label>Chemin de l’identifiant</Label>
                  <Input
                    disabled={!admin}
                    placeholder="ex. fields.FINESS"
                    value={s.idPath}
                    onChange={(e) => set(i, { idPath: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <Label>Chemin de la raison (optionnel)</Label>
                <Input
                  disabled={!admin}
                  value={s.reasonPath}
                  onChange={(e) => set(i, { reasonPath: e.target.value })}
                />
              </div>
              <div className="flex items-end justify-between gap-2">
                <div>
                  <Label>Blacklist</Label>
                  <ListSelect
                    disabled={!admin}
                    value={s.listKey}
                    onChange={(v) => v && set(i, { listKey: v })}
                  />
                </div>
                {admin && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSources(sources.filter((_, j) => j !== i))}
                    aria-label="Retirer"
                  >
                    <Trash2 size={13} />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
      {admin && (
        <div className="flex justify-end">
          <Button variant="primary" onClick={save}>
            Enregistrer
          </Button>
        </div>
      )}
    </div>
  );
}

function RunsTab({ connectorKey }: { connectorKey: string }) {
  const q = useQuery({
    queryKey: ['connector-runs', connectorKey],
    queryFn: () => api<Run[]>(`/api/connectors/${connectorKey}/runs`),
    refetchInterval: 5000,
  });
  if (!q.data) return <Skeleton className="h-40" />;
  if (q.data.length === 0)
    return (
      <EmptyState title="Aucune exécution" icon={<Clock size={20} />}>
        Lancez le connecteur ou activez la synchronisation planifiée.
      </EmptyState>
    );
  return (
    <ul className="space-y-2">
      {q.data.map((r) => (
        <li key={r.id} className="rounded-md border border-border p-3 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={r.status === 'success' ? 'brand' : r.status === 'failed' ? 'danger' : 'cold'}>
              {{ success: 'Succès', failed: 'Échec', running: 'En cours…' }[r.status]}
            </Badge>
            <Badge>{r.trigger === 'schedule' ? 'planifiée' : 'manuelle'}</Badge>
            <span className="text-xs text-muted">
              {fmtDateTime(r.startedAt)}
              {r.finishedAt
                ? ` · ${Math.max(1, Math.round((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000))} s`
                : ''}
            </span>
          </div>
          {r.status !== 'running' && (
            <p className="mt-1.5 text-xs text-muted">
              {r.readCount} lus · {r.createdCount} créés · {r.updatedCount} mis à jour ·{' '}
              {r.details?.removed ?? 0} retirés des blacklists · {r.details?.unmatched ?? 0} non rapprochés
              {r.details?.closed ? ` · ${r.details.closed} fermetures` : ''}
            </p>
          )}
          {r.details?.notes?.map((n, i) => (
            <p key={i} className="mt-1 text-xs">
              {n}
            </p>
          ))}
          {!!r.details?.unmatchedSample?.length && (
            <p className="mt-1 text-[11px] text-muted">
              Exemples non rapprochés : {r.details.unmatchedSample.join(', ')}
            </p>
          )}
          {r.error && <p className="mt-1 text-xs text-danger">{r.error}</p>}
        </li>
      ))}
    </ul>
  );
}

function AddMcpDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (key: string) => void;
}) {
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
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annuler
          </Button>
          <Button
            variant="primary"
            disabled={label.trim().length < 2 || !url || m.isPending}
            onClick={() => m.mutate()}
          >
            Ajouter
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <Label>Nom</Label>
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Ex. Outil interne Pharmagreen"
            autoFocus
          />
        </div>
        <div>
          <Label>URL du serveur (HTTPS)</Label>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/mcp" />
        </div>
      </div>
    </Dialog>
  );
}

function AddAirtableDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (key: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [label, setLabel] = useState('');
  const [baseId, setBaseId] = useState('');
  const [tableId, setTableId] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api<{ key: string }>('/api/connectors/airtable', {
        method: 'POST',
        body: { label, baseId: baseId.trim(), tableId: tableId.trim() },
      }),
    onSuccess: (r) => {
      toast(
        'Table ajoutée. Elle utilise le jeton Airtable principal : testez la connexion puis réglez le mapping.',
      );
      qc.invalidateQueries({ queryKey: ['connectors'] });
      onOpenChange(false);
      setLabel('');
      setBaseId('');
      setTableId('');
      onCreated(r.key);
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const valid =
    label.trim().length >= 2 && /^app[A-Za-z0-9]{14}$/.test(baseId.trim()) && tableId.trim().length >= 3;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Ajouter une table Airtable"
      description="Une autre table à lire (ex. blacklist de prospection, portefeuille d’un partenaire). Lecture seule, même jeton que le connecteur Airtable principal sauf si vous en saisissez un autre."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annuler
          </Button>
          <Button variant="primary" disabled={!valid || m.isPending} onClick={() => m.mutate()}>
            Ajouter
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <Label>Nom</Label>
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Ex. Blacklist prospection"
            autoFocus
          />
        </div>
        <div>
          <Label>ID de la base (app…)</Label>
          <Input value={baseId} onChange={(e) => setBaseId(e.target.value)} placeholder="appXXXXXXXXXXXXXX" />
        </div>
        <div>
          <Label>ID ou nom de la table</Label>
          <Input
            value={tableId}
            onChange={(e) => setTableId(e.target.value)}
            placeholder="tblXXXXXXXXXXXXXX"
          />
        </div>
        <p className="text-xs text-muted">
          Les deux identifiants se lisent dans l’URL de la table : airtable.com/<strong>app…</strong>/
          <strong>tbl…</strong>
        </p>
      </div>
    </Dialog>
  );
}
