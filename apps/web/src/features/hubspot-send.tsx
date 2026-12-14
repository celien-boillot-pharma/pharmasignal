import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleSlash, FlaskConical, Send, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Dialog, Input, Label, Select, Skeleton, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, fmtAgo } from '@/lib/utils';

/**
 * « Envoyer vers HubSpot » (ADR 0020): a selection of cross-sell clients becomes HubSpot tasks or notes, assigned to a
 * HubSpot user, so the team works from HubSpot. Configure → preview (who is found, who is skipped) → send.
 * While HUBSPOT_WRITE_DRY_RUN is on, the send is only simulated: nothing is written to HubSpot.
 */

type Kind = 'task' | 'note';
interface Params {
  kind: Kind;
  taskType: 'CALL' | 'EMAIL' | 'TODO';
  priority: 'LOW' | 'MEDIUM' | 'HIGH';
  dueDate: string;
  ownerId: string;
  subject: string;
  body: string;
}
type Status = 'ready' | 'no_hubspot' | 'blocked' | 'duplicate';
interface Target {
  sourceId: string;
  name: string;
  city: string | null;
  hubspotCompanyId: string | null;
  hubspotContactId: string | null;
  status: Status;
  reason: string | null;
}
interface Preview {
  dryRun: boolean;
  counts: Record<Status, number>;
  targets: Target[];
}
interface SendResult {
  batchId: string;
  dryRun: boolean;
  /** unknown: HubSpot gave no clear answer (the row may exist: check before resending). Absent on older sends. */
  counts: { selected: number; sent: number; simulated: number; skipped: number; failed: number; unknown?: number; pending?: number };
  items: Array<{ sourceId: string; name: string; city: string | null; status: 'sent' | 'simulated' | 'skipped' | 'failed' | 'unknown' | 'pending'; reason: string | null; hubspotObjectId: string | null }>;
}

const TASK_TYPES = { CALL: 'Appeler', EMAIL: 'Envoyer un email', TODO: 'À faire' } as const;
const PRIORITIES = { HIGH: 'Haute', MEDIUM: 'Moyenne', LOW: 'Basse' } as const;
const STATUS_LABEL: Record<Status, string> = { ready: 'Prêts', no_hubspot: 'Introuvables dans HubSpot', blocked: 'Bloqués', duplicate: 'Déjà envoyés' };
const VARS = ['nom', 'ville', 'contact', 'angle', 'score', 'palier', 'pourquoi'];

const DEFAULT_BODY = `Opportunité cross-sell Exp-Easy (score {{score}}, {{palier}}).

Angle : {{angle}}

Pourquoi maintenant :
{{pourquoi}}

Contact : {{contact}}`;

/** Two working days from today (yyyy-mm-dd). */
function inTwoWorkingDays(): string {
  const d = new Date();
  let added = 0;
  while (added < 2) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) added++;
  }
  return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
}

const initial = (): Params => ({ kind: 'task', taskType: 'CALL', priority: 'MEDIUM', dueDate: inTwoWorkingDays(), ownerId: '', subject: 'Appeler {{nom}} : Exp-Easy', body: DEFAULT_BODY });

export function HubspotSendDialog({ ids, open, onClose, onDone }: { ids: string[]; open: boolean; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [p, setP] = useState<Params>(initial);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  useEffect(() => {
    if (open) { setPreview(null); setResult(null); }
  }, [open]);

  const owners = useQuery({
    queryKey: ['hubspot-owners'],
    queryFn: () => api<{ owners: Array<{ id: string; name: string; email: string | null }>; error: string | null; dryRun: boolean }>('/api/crosssell/hubspot/owners'),
    enabled: open,
    staleTime: 600_000,
  });
  const history = useQuery({
    queryKey: ['hubspot-history'],
    queryFn: () => api<Array<{ id: string; kind: Kind; params: Partial<Params>; dryRun: boolean; counts: SendResult['counts']; createdAt: string; by: string | null }>>('/api/crosssell/hubspot/history'),
    enabled: open,
  });
  const body = () => ({
    ids,
    params: {
      kind: p.kind,
      body: p.body,
      ownerId: p.ownerId || null,
      ...(p.kind === 'task' ? { taskType: p.taskType, priority: p.priority, dueDate: p.dueDate, subject: p.subject } : {}),
    },
  });
  const runPreview = useMutation({
    mutationFn: () => api<Preview>('/api/crosssell/hubspot/preview', { method: 'POST', body: body() }),
    onSuccess: setPreview,
    onError: (e) => toast(e.message, 'error'),
  });
  // Blocks a second click before React re-renders the disabled button (the server also refuses duplicates).
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: () => api<SendResult>('/api/crosssell/hubspot/send', { method: 'POST', body: { ...body(), confirm: true } }),
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: ['hubspot-history'] });
      toast(r.dryRun ? `Simulation : ${r.counts.simulated} ${p.kind === 'task' ? 'tâches' : 'notes'} auraient été créées.` : `${r.counts.sent} ${p.kind === 'task' ? 'tâches' : 'notes'} créées dans HubSpot.`);
    },
    onError: (e) => {
      toast(`${e.message} : vérifiez « Derniers envois » avant de relancer (les lignes déjà parties ne seront pas renvoyées).`, 'error');
      qc.invalidateQueries({ queryKey: ['hubspot-history'] });
    },
    onSettled: () => { sending.current = false; },
  });
  const startSend = () => {
    if (sending.current) return;
    sending.current = true;
    send.mutate();
  };
  const set = <K extends keyof Params>(k: K, v: Params[K]) => { setP({ ...p, [k]: v }); setPreview(null); };
  const dryRun = preview?.dryRun ?? owners.data?.dryRun ?? true;
  const noun = p.kind === 'task' ? 'tâche' : 'note';
  const ready = preview?.counts.ready ?? 0;

  const footer = result ? (
    <Button variant="primary" onClick={() => { onDone(); onClose(); }}>Fermer</Button>
  ) : preview ? (
    <>
      <Button variant="ghost" onClick={() => setPreview(null)}>Modifier</Button>
      <Button variant="primary" disabled={ready === 0 || send.isPending} onClick={startSend}>
        {dryRun ? <FlaskConical size={13} /> : <Send size={13} />}
        {send.isPending ? (dryRun ? 'Simulation…' : `Envoi en cours (≈ ${Math.max(1, Math.ceil(ready / 8))} s)…`) : dryRun ? `Simuler ${ready} ${noun}${ready > 1 ? 's' : ''}` : `Créer ${ready} ${noun}${ready > 1 ? 's' : ''} dans HubSpot`}
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={onClose}>Annuler</Button>
      <Button variant="primary" disabled={runPreview.isPending || !p.body.trim() || (p.kind === 'task' && (!p.subject.trim() || !p.dueDate))} onClick={() => runPreview.mutate()}>
        {runPreview.isPending ? 'Vérification…' : 'Voir l’aperçu'}
      </Button>
    </>
  );

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={`Envoyer vers HubSpot · ${ids.length} client${ids.length > 1 ? 's' : ''}`} description="Crée des tâches ou des notes sur les fiches HubSpot (entreprise et contact), pour travailler depuis HubSpot. Rien d’existant n’est modifié." footer={footer}>
      {dryRun && (
        <p className="mb-3 flex items-start gap-2 rounded-md border border-warm/40 bg-warm/10 p-2 text-[12px]">
          <FlaskConical size={14} className="mt-0.5 shrink-0" />
          <span>Mode simulation (<code>HUBSPOT_WRITE_DRY_RUN=true</code>) : l’envoi est vérifié et tracé, mais <b>rien n’est écrit dans HubSpot</b>. L’administrateur le désactive quand l’équipe est prête.</span>
        </p>
      )}

      {result ? (
        <ResultView r={result} noun={noun} />
      ) : preview ? (
        <PreviewView preview={preview} />
      ) : (
        <div className="space-y-3">
          <div className="flex gap-1 rounded-md border border-border p-0.5" role="tablist" aria-label="Type d’action">
            {(['task', 'note'] as const).map((k) => (
              <button key={k} role="tab" aria-selected={p.kind === k} onClick={() => set('kind', k)} className={cn('flex-1 rounded px-2 py-1 text-[13px] font-medium', p.kind === k ? 'bg-brand text-white' : 'hover:bg-panel-2')}>
                {k === 'task' ? 'Tâche à faire' : 'Note sur la fiche'}
              </button>
            ))}
          </div>

          {p.kind === 'task' && (
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Type</Label><Select className="w-full" value={p.taskType} onChange={(e) => set('taskType', e.target.value as Params['taskType'])}>{Object.entries(TASK_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
              <div><Label>Priorité</Label><Select className="w-full" value={p.priority} onChange={(e) => set('priority', e.target.value as Params['priority'])}>{Object.entries(PRIORITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
              <div><Label>Échéance</Label><Input type="date" value={p.dueDate} onChange={(e) => set('dueDate', e.target.value)} /></div>
              <div>
                <Label>Assignée à</Label>
                {owners.isLoading ? <Skeleton className="h-8" /> : (
                  <Select className="w-full" value={p.ownerId} onChange={(e) => set('ownerId', e.target.value)}>
                    <option value="">Personne (non assignée)</option>
                    {owners.data?.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </Select>
                )}
              </div>
            </div>
          )}
          {owners.data?.error && <p className="text-[11px] text-danger">{owners.data.error}</p>}
          {p.kind === 'task' && <div><Label>Titre de la tâche</Label><Input value={p.subject} onChange={(e) => set('subject', e.target.value)} maxLength={250} /></div>}
          <div>
            <Label>{p.kind === 'task' ? 'Notes de la tâche' : 'Texte de la note'}</Label>
            <textarea className="h-36 w-full rounded-md border border-border bg-panel p-2 text-[13px] focus:border-brand focus:outline-none" value={p.body} onChange={(e) => set('body', e.target.value)} maxLength={5000} />
            <p className="mt-1 text-[11px] text-muted">Variables remplacées pour chaque client : {VARS.map((v) => <code key={v} className="mr-1">{`{{${v}}}`}</code>)}</p>
          </div>

          {!!history.data?.length && (
            <div>
              <Label>Derniers envois</Label>
              <ul className="space-y-1 text-[12px] text-muted">
                {history.data.slice(0, 4).map((h) => (
                  <li key={h.id}>
                    {fmtAgo(h.createdAt)} · {h.by ?? '—'} · {h.kind === 'task' ? `${TASK_TYPES[(h.params.taskType ?? 'CALL') as Params['taskType']]}` : 'Note'} ·{' '}
                    {h.dryRun ? `${h.counts.simulated} simulée(s)` : `${h.counts.sent} créée(s)`}{h.counts.failed ? `, ${h.counts.failed} en échec` : ''}{h.counts.unknown ? `, ${h.counts.unknown} à vérifier` : ''}{h.counts.pending ? `, ${h.counts.pending} interrompue(s)` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

function PreviewView({ preview }: { preview: Preview }) {
  const skipped = preview.targets.filter((t) => t.status !== 'ready');
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
          <div key={s} className={cn('rounded-md border p-2', s === 'ready' ? 'border-brand/50 bg-brand-soft' : 'border-border')}>
            <p className="text-[11px] text-muted">{STATUS_LABEL[s]}</p>
            <p className="tabular text-lg font-semibold">{preview.counts[s]}</p>
          </div>
        ))}
      </div>
      {skipped.length > 0 && (
        <div>
          <Label>Ignorés ({skipped.length})</Label>
          <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border text-[12px]">
            {skipped.map((t) => (
              <li key={t.sourceId} className="flex items-start gap-2 px-2 py-1.5">
                <CircleSlash size={12} className="mt-0.5 shrink-0 text-muted" />
                <span className="min-w-0"><b>{t.name}</b>{t.city ? ` · ${t.city}` : ''}<span className="block text-muted">{t.reason}</span></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[11px] text-muted">Rattachement : fiche entreprise HubSpot de l’officine, et contact HubSpot quand l’email est connu. Une même action n’est pas renvoyée sur une fiche pendant 14 jours.</p>
    </div>
  );
}

function ResultView({ r, noun }: { r: SendResult; noun: string }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {r.dryRun ? <Badge tone="warm">{r.counts.simulated} simulée(s)</Badge> : <Badge tone="brand">{r.counts.sent} créée(s)</Badge>}
        {r.counts.skipped > 0 && <Badge>{r.counts.skipped} ignorée(s)</Badge>}
        {r.counts.failed > 0 && <Badge tone="danger">{r.counts.failed} en échec</Badge>}
        {!!r.counts.unknown && <Badge tone="warm">{r.counts.unknown} à vérifier dans HubSpot</Badge>}
      </div>
      {!!r.counts.unknown && (
        <p className="text-[12px] text-muted">
          HubSpot n’a pas répondu clairement pour ces lignes : la {noun} existe peut-être déjà. Elles ne seront pas renvoyées automatiquement ; vérifiez dans HubSpot.
        </p>
      )}
      <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border text-[12px]">
        {r.items.map((it) => (
          <li key={it.sourceId} className="flex items-start gap-2 px-2 py-1.5">
            {it.status === 'sent' ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-brand" /> : it.status === 'failed' ? <XCircle size={13} className="mt-0.5 shrink-0 text-danger" /> : it.status === 'unknown' || it.status === 'pending' ? <AlertTriangle size={13} className="mt-0.5 shrink-0 text-warm" /> : <CircleSlash size={13} className="mt-0.5 shrink-0 text-muted" />}
            <span className="min-w-0 flex-1"><b>{it.name}</b>{it.city ? ` · ${it.city}` : ''}{it.reason && <span className="block text-muted">{it.reason}</span>}</span>
            {it.hubspotObjectId && <span className="shrink-0 text-muted" title={`Identifiant HubSpot de la ${noun}`}>n° {it.hubspotObjectId}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
