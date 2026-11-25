import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, Plus, Workflow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { describeCondition, emptyGroup, rootConditionSchema, type GroupNode } from '@pg/shared';
import { ConditionBuilder, useDescribe } from '@/components/ConditionBuilder';
import { Sheet, Switch, useConfirm } from '@/components/primitives';
import { Badge, Button, Card, EmptyState, Input, Label, Select, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { api } from '@/lib/api';
import type { SuppressionList } from '@/lib/types';
import { fmtDateTime } from '@/lib/utils';

interface Rule {
  id: string;
  name: string;
  source: string;
  condition: GroupNode;
  action: 'add' | 'remove';
  targetListKey: string;
  listLabel: string | null;
  ttlDays: number | null;
  enabled: boolean;
  lastRunAt: string | null;
  author: string | null;
}

const SOURCES = [
  { value: 'internal', label: 'Signaux et données internes', connected: true },
  { value: 'hubspot', label: 'HubSpot', connected: false },
  { value: 'airtable', label: 'Airtable', connected: false },
  { value: 'lemlist', label: 'lemlist', connected: false },
  { value: 'brevo', label: 'Brevo', connected: false },
  { value: 'calendly', label: 'Calendly', connected: false },
];

function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function RulesSection({ lists }: { lists: SuppressionList[] }) {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const describe = useDescribe();
  const [editing, setEditing] = useState<Partial<Rule> | null>(null);
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => api<Rule[]>('/api/suppression/rules') });
  const toggle = useMutation({
    mutationFn: (r: Rule) => api(`/api/suppression/rules/${r.id}`, { method: 'PATCH', body: { enabled: !r.enabled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rules'] }),
    onError: (e) => toast(e.message, 'error'),
  });
  const run = useMutation({
    mutationFn: (id: string) => api<{ affected: number }>(`/api/suppression/rules/${id}/run`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(`Règle exécutée : ${r.affected} officine(s) concernée(s).`);
      qc.invalidateQueries();
    },
    onError: (e) => toast(e.message, 'error'),
  });

  return (
    <Card
      className="mb-4"
      title={<span className="flex items-center gap-2"><Workflow size={14} /> Règles automatiques « Si… alors… »</span>}
      action={editor && <Button size="sm" onClick={() => setEditing({ name: '', source: 'internal', condition: emptyGroup(), action: 'add', targetListKey: 'manuel', ttlDays: null, enabled: false })}><Plus size={13} /> Nouvelle règle</Button>}
    >
      {rules.data?.length === 0 ? (
        <EmptyState title="Aucune règle">Créez une règle pour alimenter une blacklist automatiquement à chaque cycle.</EmptyState>
      ) : (
        <ul className="divide-y divide-border">
          {rules.data?.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
              <Switch checked={r.enabled} disabled={!editor} onChange={() => toggle.mutate(r)} label={`Activer ${r.name}`} />
              <button className="min-w-0 flex-1 text-left" onClick={() => editor && setEditing(r)}>
                <p className="font-medium hover:text-brand">{r.name}</p>
                <p className="truncate text-xs text-muted">
                  Si {describeCondition(r.condition, describe)} → {r.action === 'add' ? 'ajouter à' : 'retirer de'} « {r.listLabel} »{r.ttlDays ? ` pour ${r.ttlDays} j` : ''}
                </p>
              </button>
              <Badge>{SOURCES.find((s) => s.value === r.source)?.label}</Badge>
              <span className="text-xs text-muted">{r.lastRunAt ? `Exécutée ${fmtDateTime(r.lastRunAt)}` : 'Jamais exécutée'}</span>
              {editor && r.source === 'internal' && (
                <Button size="sm" variant="ghost" onClick={async () => (await confirm({ title: `Exécuter « ${r.name} » maintenant ?`, description: 'Les officines concernées seront ajoutées (ou retirées) de la blacklist cible. Action tracée.' })) && run.mutate(r.id)}>
                  <Play size={12} /> Exécuter
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <RuleEditor rule={editing} lists={lists} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function RuleEditor({ rule, lists, onClose }: { rule: Partial<Rule>; lists: SuppressionList[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(rule.name ?? '');
  const [source, setSource] = useState(rule.source ?? 'internal');
  const [condition, setCondition] = useState<GroupNode>(rule.condition ?? emptyGroup());
  const [action, setAction] = useState<'add' | 'remove'>(rule.action ?? 'add');
  const [target, setTarget] = useState(rule.targetListKey ?? 'manuel');
  const [ttl, setTtl] = useState(rule.ttlDays ? String(rule.ttlDays) : '');
  const connected = SOURCES.find((s) => s.value === source)?.connected ?? false;
  const body = useDebounced({ condition, targetListKey: target, action });
  const check = rootConditionSchema.safeParse(body.condition);
  const incomplete = check.success ? null : (check.error.issues[0]?.message ?? 'Condition incomplète');
  const preview = useQuery({
    queryKey: ['rule-preview', body],
    queryFn: () => api<{ count: number; sample: Array<{ id: string; name: string; city: string | null }> }>('/api/suppression/rules/preview', { method: 'POST', body }),
    enabled: connected && !incomplete,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const save = useMutation({
    mutationFn: () => {
      const payload = { name, source, condition, action, targetListKey: target, ttlDays: ttl ? Number(ttl) : null };
      return rule.id ? api(`/api/suppression/rules/${rule.id}`, { method: 'PATCH', body: payload }) : api('/api/suppression/rules', { method: 'POST', body: { ...payload, enabled: false } });
    },
    onSuccess: () => {
      toast(rule.id ? 'Règle mise à jour.' : 'Règle créée (désactivée). Activez-la quand l’aperçu vous convient.');
      qc.invalidateQueries({ queryKey: ['rules'] });
      onClose();
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      width={760}
      title={rule.id ? 'Modifier la règle' : 'Nouvelle règle de blacklist'}
      description="Exécutée à chaque cycle de 4 h quand elle est active. Chaque ajout ou retrait est tracé."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" disabled={name.trim().length < 3 || save.isPending || !!incomplete} onClick={() => save.mutate()}>Enregistrer</Button></>}
    >
      <div className="space-y-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div><Label>Nom de la règle</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Redressement judiciaire → exclusion" /></div>
          <div>
            <Label>Source</Label>
            <Select className="w-full" value={source} onChange={(e) => setSource(e.target.value)}>
              {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}{s.connected ? '' : ' (connecteur requis)'}</option>)}
            </Select>
          </div>
        </div>
        {!connected && <p className="rounded-md bg-panel-2 px-3 py-2 text-[13px] text-muted">Les propriétés de cette source seront chargées dynamiquement depuis son API une fois le connecteur branché. En attendant, la règle peut être préparée mais pas activée.</p>}
        <div>
          <p className="mb-2 text-[13px] font-semibold">Si…</p>
          <ConditionBuilder value={condition} onChange={setCondition} />
        </div>
        <div>
          <p className="mb-2 text-[13px] font-semibold">Alors…</p>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Select value={action} onChange={(e) => setAction(e.target.value as 'add' | 'remove')}>
              <option value="add">ajouter à</option>
              <option value="remove">retirer de</option>
            </Select>
            <Select value={target} onChange={(e) => setTarget(e.target.value)}>
              {lists.filter((l) => l.scope === 'org').map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
            </Select>
            {action === 'add' && (
              <>
                <span>pendant</span>
                <Input type="number" min={1} className="w-24" placeholder="défaut" value={ttl} onChange={(e) => setTtl(e.target.value)} />
                <span>jours</span>
              </>
            )}
          </div>
        </div>
        {connected && (
          <div className="rounded-lg border border-border p-3">
            {incomplete ? <p className="text-[13px] text-muted">Complétez la condition pour voir l’aperçu — {incomplete}.</p> : <p className="text-[13px]">
              Cette règle toucherait <span className="tabular text-lg font-semibold">{preview.data?.count ?? '…'}</span> officine(s) maintenant.
            </p>}
            {preview.isError && <p className="text-[13px] text-danger">{preview.error.message}</p>}
            <p className="mt-1 text-xs text-muted">{preview.data?.sample.map((s) => `${s.name} (${s.city})`).join(' · ')}</p>
          </div>
        )}
      </div>
    </Sheet>
  );
}
