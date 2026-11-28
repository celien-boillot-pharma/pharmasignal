import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Ban, CheckCircle2, CircleDot, FlaskConical, Mail, Rocket, Send, ShieldCheck, Sparkles, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { LemlistVariables, ValidationIssue } from '@pg/shared';
import { Sheet, Tabs, useConfirm } from '@/components/primitives';
import { Badge, Button, Card, EMAIL_STATUS, EmptyState, ErrorState, Input, Label, PageHeader, Skeleton, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { useEnrichOrg } from '@/features/enrichment';
import { api } from '@/lib/api';
import { cn, fmtDateTime } from '@/lib/utils';

type BatchStatus = 'draft' | 'pending_review' | 'approved' | 'pushing' | 'pushed' | 'partially_failed' | 'cancelled';
const STATUS: Record<BatchStatus, { label: string; tone: 'neutral' | 'brand' | 'warm' | 'hot' | 'cold' | 'danger' }> = {
  draft: { label: 'Brouillon', tone: 'neutral' },
  pending_review: { label: 'À valider', tone: 'warm' },
  approved: { label: 'Validé', tone: 'cold' },
  pushing: { label: 'Envoi en cours', tone: 'cold' },
  pushed: { label: 'Envoyé', tone: 'brand' },
  partially_failed: { label: 'Partiel', tone: 'hot' },
  cancelled: { label: 'Annulé', tone: 'neutral' },
};

interface BatchRow {
  id: string;
  status: BatchStatus;
  campaignName: string;
  listName: string | null;
  listId: string | null;
  itemCount: number;
  included: number;
  pushed: number;
  dryRun: boolean;
  autoApproved?: boolean;
  createdAt: string;
  approvedAt: string | null;
  createdBy: string | null;
}
interface Item {
  id: string;
  variables: LemlistVariables;
  excluded: boolean;
  exclusionReason: string | null;
  status: 'pending' | 'pushed' | 'failed' | 'deferred' | 'skipped';
  emailStatus: string;
  organizationId: string;
  issues: ValidationIssue[];
  enrichment: { id: string; status: 'queued' | 'running' | 'done' | 'failed' | 'skipped_budget'; factsKept: number; hasHook: boolean } | null;
}
interface BatchDetail {
  id: string;
  status: BatchStatus;
  dryRun: boolean;
  listId: string | null;
  listName: string | null;
  approverName: string | null;
  autoApproved: boolean;
  scenarioId: string | null;
  approvedAt: string | null;
  createdAt: string;
  campaign: { id: string; name: string; steps?: number } | null;
  dailyCap: number;
  items: Item[];
}

export function PushesPage() {
  const [tab, setTab] = useState<'todo' | 'done' | 'all'>('todo');
  const q = useQuery({ queryKey: ['batches'], queryFn: () => api<BatchRow[]>('/api/push-batches') });
  const rows = (q.data ?? []).filter((b) => (tab === 'todo' ? ['pending_review', 'approved', 'draft'].includes(b.status) : tab === 'done' ? ['pushed', 'partially_failed', 'cancelled'].includes(b.status) : true));
  const todo = q.data?.filter((b) => ['pending_review', 'approved', 'draft'].includes(b.status)).length;
  return (
    <>
      <PageHeader title="Envois" subtitle="Chaque envoi vers lemlist passe par une revue contact par contact et une validation humaine. Le mode simulation (dry-run) est actif." />
      <DryRunBanner />
      <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[{ value: 'todo', label: 'À traiter', count: todo }, { value: 'done', label: 'Terminés' }, { value: 'all', label: 'Tous', count: q.data?.length }]} />
      <Card>
        {q.error ? (
          <ErrorState error={q.error} />
        ) : !q.data ? (
          <Skeleton className="m-3 h-40" />
        ) : rows.length === 0 ? (
          <EmptyState title="Aucun envoi" icon={<Send size={20} />}>
            Préparez un envoi depuis une <Link to="/listes" className="text-brand hover:underline">liste</Link>.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Statut</th>
                  <th className="px-4 py-2 font-medium">Liste</th>
                  <th className="px-4 py-2 font-medium">Campagne</th>
                  <th className="px-4 py-2 text-right font-medium">Contacts</th>
                  <th className="px-4 py-2 font-medium">Préparé</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((b) => (
                  <tr key={b.id} className="hover:bg-panel-2">
                    <td className="px-4 py-2.5"><Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>{b.dryRun && <Badge className="ml-1">simulation</Badge>}{b.autoApproved && <Badge tone="hot" className="ml-1">auto</Badge>}</td>
                    <td className="px-4 py-2.5 font-medium">{b.listName ?? '—'}</td>
                    <td className="px-4 py-2.5 text-muted">{b.campaignName}</td>
                    <td className="tabular px-4 py-2.5 text-right">{b.status === 'pushed' || b.status === 'partially_failed' ? `${b.pushed} / ${b.included}` : b.included}<span className="text-muted"> / {b.itemCount}</span></td>
                    <td className="px-4 py-2.5 text-xs text-muted">{fmtDateTime(b.createdAt)} · {b.createdBy}</td>
                    <td className="px-4 py-2.5 text-right"><Link to="/envois/$id" params={{ id: b.id }}><Button size="sm">{b.status === 'pending_review' ? 'Revoir' : 'Ouvrir'}</Button></Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function DryRunBanner() {
  return (
    <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-cold/30 bg-cold-soft px-4 py-2.5 text-[13px] text-cold">
      <FlaskConical size={16} className="mt-0.5 shrink-0" />
      <p>
        <strong>Mode simulation.</strong> Aucun lead n’est réellement envoyé à lemlist tant que le connecteur n’est pas branché et que <code className="text-xs">LEMLIST_DRY_RUN</code> n’est pas désactivé explicitement.
      </p>
    </div>
  );
}

const STEPS: Array<{ key: string; label: string; done: (s: BatchStatus) => boolean }> = [
  { key: 'prep', label: 'Préparé', done: () => true },
  { key: 'review', label: 'Revue', done: (s) => s !== 'pending_review' && s !== 'draft' },
  { key: 'approved', label: 'Validé', done: (s) => ['approved', 'pushing', 'pushed', 'partially_failed'].includes(s) },
  { key: 'pushed', label: 'Envoyé', done: (s) => ['pushed', 'partially_failed'].includes(s) },
];

function Stepper({ status }: { status: BatchStatus }) {
  if (status === 'cancelled') return <Badge>Annulé</Badge>;
  return (
    <ol className="flex items-center gap-2 text-xs">
      {STEPS.map((s, i) => (
        <li key={s.key} className="flex items-center gap-2">
          <span className={cn('flex items-center gap-1', s.done(status) ? 'text-brand' : 'text-muted')}>
            {s.done(status) ? <CheckCircle2 size={14} /> : <CircleDot size={14} />} {s.label}
          </span>
          {i < STEPS.length - 1 && <span className="h-px w-6 bg-border" />}
        </li>
      ))}
    </ol>
  );
}

type Filter = 'all' | 'review' | 'risky' | 'excluded';

export function PushReviewPage({ id }: { id: string }) {
  const { can } = useAuth();
  const editor = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<Item | null>(null);
  const q = useQuery({
    queryKey: ['batch', id],
    queryFn: () => api<BatchDetail>(`/api/push-batches/${id}`),
    // While Claude enriches rows, refresh so the new accroche shows up.
    refetchInterval: (query) => (query.state.data?.items.some((i) => i.enrichment?.status === 'queued' || i.enrichment?.status === 'running') ? 4000 : false),
  });
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['batch', id] });
    qc.invalidateQueries({ queryKey: ['batches'] });
    qc.invalidateQueries({ queryKey: ['nav-counts'] });
  };
  const patch = useMutation({
    mutationFn: ({ itemId, body }: { itemId: string; body: Record<string, unknown> }) => api(`/api/push-items/${itemId}`, { method: 'PATCH', body }),
    // Optimistic: including / excluding a contact is reflected instantly; rolled back if the server refuses (e.g. hard block).
    onMutate: async ({ itemId, body }) => {
      await qc.cancelQueries({ queryKey: ['batch', id] });
      const prev = qc.getQueryData<BatchDetail>(['batch', id]);
      if (prev && typeof body.excluded === 'boolean') {
        qc.setQueryData<BatchDetail>(['batch', id], {
          ...prev,
          items: prev.items.map((i) => (i.id === itemId ? { ...i, excluded: body.excluded as boolean, exclusionReason: body.excluded ? 'Exclu manuellement' : null } : i)),
        });
      }
      return { prev };
    },
    onSuccess: invalidate,
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['batch', id], ctx.prev);
      toast(e.message, 'error');
    },
  });
  const action = useMutation({
    mutationFn: (a: 'approve' | 'cancel' | 'push') => api<{ pushed?: number; blocked?: number; deferred?: number; duplicates?: number; failed?: number; dryRun?: boolean }>(`/api/push-batches/${id}/${a}`, { method: 'POST' }),
    onSuccess: (r, a) => {
      if (a === 'approve') toast('Envoi validé. Vous pouvez lancer l’envoi.');
      if (a === 'cancel') toast('Envoi annulé.');
      if (a === 'push')
        toast(
          `${r.dryRun ? 'Simulation terminée' : 'Envoi lemlist terminé'} : ${r.pushed} poussés, ${r.blocked} bloqués au contrôle final, ${r.deferred} reportés (plafond)` +
            (r.dryRun ? '.' : `, ${r.duplicates ?? 0} déjà dans lemlist, ${r.failed ?? 0} en échec.`),
          r.failed ? 'error' : 'success',
        );
      invalidate();
    },
    onError: (e) => toast(e.message, 'error'),
  });

  const stats = useMemo(() => {
    const items = q.data?.items ?? [];
    const inc = items.filter((i) => !i.excluded);
    return {
      included: inc.length,
      excluded: items.length - inc.length,
      review: inc.filter((i) => i.issues.length > 0).length,
      errors: inc.filter((i) => i.issues.some((x) => x.severity === 'error')).length,
      risky: inc.filter((i) => i.emailStatus === 'risky').length,
    };
  }, [q.data]);

  if (q.error) return <ErrorState error={q.error} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const b = q.data;
  const editable = editor && b.status === 'pending_review';
  const items = b.items.filter((i) =>
    filter === 'review' ? !i.excluded && i.issues.length > 0 : filter === 'risky' ? i.emailStatus === 'risky' : filter === 'excluded' ? i.excluded : true,
  );

  const approve = async () => {
    if (stats.errors > 0) return toast(`${stats.errors} contact(s) inclus ont des erreurs bloquantes : corrigez-les ou excluez-les.`, 'error');
    const ok = await confirm({
      title: `Valider l’envoi de ${stats.included} contacts ?`,
      description: `Campagne « ${b.campaign?.name} ». Votre validation est enregistrée dans le journal d’audit. Les variables ne seront plus modifiables.`,
      confirmLabel: 'Valider',
    });
    if (ok) action.mutate('approve');
  };
  const push = async () => {
    const ok = await confirm({
      title: b.dryRun ? 'Lancer l’envoi (simulation) ?' : `Pousser ${stats.included} contacts dans lemlist ?`,
      description: b.dryRun
        ? `Contrôle de dernière minute des blacklists, puis envoi simulé de ${stats.included} contacts (plafond : ${b.dailyCap}/jour pour cette campagne).`
        : `Envoi RÉEL vers la campagne « ${b.campaign?.name} » après contrôle de dernière minute des blacklists (plafond : ${b.dailyCap}/jour). Les leads ajoutés entrent dans la séquence lemlist.`,
      confirmLabel: 'Lancer',
    });
    if (ok) action.mutate('push');
  };

  return (
    <>
      <Link to="/envois" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-text"><ArrowLeft size={13} /> Envois</Link>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold tracking-tight">{b.listName ?? 'Envoi'}</h1>
            <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
          </div>
          <p className="mt-0.5 text-[13px] text-muted">
            → {b.campaign?.name} · préparé le {fmtDateTime(b.createdAt)}
            {b.approverName && ` · validé par ${b.approverName} le ${fmtDateTime(b.approvedAt)}`}
            {b.autoApproved && ` · validé automatiquement par un scénario Auto le ${fmtDateTime(b.approvedAt)}`}
          </p>
          <div className="mt-2"><Stepper status={b.status} /></div>
        </div>
        {editor && (
          <div className="flex gap-2">
            {['pending_review', 'approved'].includes(b.status) && <Button variant="ghost" onClick={async () => (await confirm({ title: 'Annuler cet envoi ?', confirmLabel: 'Annuler l’envoi', danger: true })) && action.mutate('cancel')}><XCircle size={14} /> Annuler</Button>}
            {b.status === 'pending_review' && <Button variant="primary" onClick={approve} disabled={action.isPending}><ShieldCheck size={14} /> Valider ({stats.included})</Button>}
            {b.status === 'approved' && <Button variant="primary" onClick={push} disabled={action.isPending}><Rocket size={14} /> {b.dryRun ? 'Lancer l’envoi (simulation)' : 'Pousser dans lemlist'}</Button>}
            {b.status === 'partially_failed' && <Button onClick={push} disabled={action.isPending}><Rocket size={14} /> Relancer les reportés</Button>}
            {['pushed', 'partially_failed'].includes(b.status) && <Button onClick={() => navigate({ to: '/envois' })}>Retour aux envois</Button>}
          </div>
        )}
      </div>
      {b.dryRun && <DryRunBanner />}

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          ['Inclus', stats.included, 'var(--brand)'],
          ['Exclus', stats.excluded, undefined],
          ['À revoir', stats.review, 'var(--warm)'],
          ['Erreurs bloquantes', stats.errors, stats.errors ? 'var(--danger)' : undefined],
          ['Emails risqués', stats.risky, undefined],
        ].map(([label, n, color]) => (
          <div key={label as string} className="rounded-lg border border-border bg-panel p-3">
            <p className="text-xs text-muted">{label}</p>
            <p className="tabular text-xl font-semibold" style={color ? { color: color as string } : undefined}>{n as number}</p>
          </div>
        ))}
      </div>

      <Card>
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border p-3">
          {([['all', 'Tous', b.items.length], ['review', 'À revoir', stats.review], ['risky', 'Email risqué', stats.risky], ['excluded', 'Exclus', stats.excluded]] as const).map(([k, label, n]) => (
            <button key={k} onClick={() => setFilter(k)} className={cn('rounded-full border px-3 py-1 text-xs', filter === k ? 'border-brand bg-brand-soft text-brand' : 'border-border text-muted hover:text-text')}>
              {label} <span className="tabular">{n}</span>
            </button>
          ))}
          <span className="ml-auto text-xs text-muted">Cliquez sur une ligne pour revoir et modifier les variables.</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
              <tr>
                <th className="w-10 px-3 py-2 font-medium">Inclus</th>
                <th className="px-3 py-2 font-medium">Contact</th>
                <th className="px-3 py-2 font-medium">Signal</th>
                <th className="px-3 py-2 font-medium">Icebreaker</th>
                <th className="px-3 py-2 font-medium">Contrôles</th>
                {['pushed', 'partially_failed'].includes(b.status) && <th className="px-3 py-2 font-medium">Résultat</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((it) => (
                <tr key={it.id} onClick={() => setSelected(it)} className={cn('cursor-pointer hover:bg-panel-2', it.excluded && 'opacity-55')}>
                  <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={!it.excluded}
                      disabled={!editable}
                      aria-label="Inclure ce contact"
                      onChange={(e) => patch.mutate({ itemId: it.id, body: { excluded: !e.target.checked } })}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <p className="font-medium">{it.variables.firstName} {it.variables.lastName}</p>
                    <p className="text-[11px] text-muted">{it.variables.companyName} · {it.variables.city}</p>
                  </td>
                  <td className="max-w-48 px-3 py-2"><span className="line-clamp-2">{it.variables.signalPrincipal || <span className="text-muted">—</span>}</span></td>
                  <td className="max-w-md px-3 py-2 text-muted">
                    <span className="line-clamp-2">{it.variables.icebreaker}</span>
                    <EnrichCell item={it} editable={editable} />
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {it.excluded && <Badge><Ban size={10} /> {it.exclusionReason}</Badge>}
                      {!it.excluded && it.issues.length === 0 && <Badge tone="brand"><CheckCircle2 size={10} /> OK</Badge>}
                      {!it.excluded && it.issues.map((x, i) => (
                        <Badge key={i} tone={x.severity === 'error' ? 'danger' : 'warm'}>{x.message}</Badge>
                      ))}
                    </div>
                  </td>
                  {['pushed', 'partially_failed'].includes(b.status) && (
                    <td className="px-3 py-2">
                      <Badge tone={it.status === 'pushed' ? 'brand' : it.status === 'deferred' ? 'warm' : 'neutral'}>
                        {{ pending: 'en attente', pushed: 'poussé (simulé)', failed: 'échec', deferred: 'reporté', skipped: 'bloqué' }[it.status]}
                      </Badge>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {items.length === 0 && <EmptyState title="Rien dans ce filtre" />}
        </div>
      </Card>

      <ItemSheet item={selected} editable={editable} onClose={() => setSelected(null)} onSave={(variables, excluded) => {
        if (!selected) return;
        patch.mutate({ itemId: selected.id, body: { variables, excluded } }, { onSuccess: () => { toast('Variables enregistrées.'); setSelected(null); } });
      }} />
    </>
  );
}

const EDITABLE_FIELDS: Array<{ key: keyof LemlistVariables; label: string; multiline?: boolean; max?: number }> = [
  { key: 'firstName', label: 'Prénom' },
  { key: 'lastName', label: 'Nom' },
  { key: 'companyName', label: 'Officine' },
  { key: 'icebreaker', label: 'Icebreaker (1 phrase)', multiline: true, max: 180 },
  { key: 'accroche', label: 'Accroche (2-3 phrases)', multiline: true, max: 450 },
  { key: 'signalPrincipal', label: 'Signal principal' },
  { key: 'signalEvidence', label: 'Preuve du signal', multiline: true },
  { key: 'phraseReseau', label: 'Phrase réseau local ({{phraseReseau}})', multiline: true },
];

function ItemSheet({ item, editable, onClose, onSave }: { item: Item | null; editable: boolean; onClose: () => void; onSave: (v: Partial<LemlistVariables>, excluded: boolean) => void }) {
  const [draft, setDraft] = useState<Partial<LemlistVariables>>({});
  const [excluded, setExcluded] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  if (item && item.id !== lastId) {
    setLastId(item.id);
    setDraft({ ...item.variables });
    setExcluded(item.excluded);
  }
  if (!item) return null;
  const v = { ...item.variables, ...draft } as LemlistVariables;
  return (
    <Sheet
      open={!!item}
      onOpenChange={(o) => !o && onClose()}
      width={720}
      title={`${item.variables.firstName} ${item.variables.lastName} — ${item.variables.companyName}`}
      description={
        <span className="flex items-center gap-2">
          <Mail size={12} /> {item.variables.email || 'pas d’email'} <Badge tone={EMAIL_STATUS[item.emailStatus]?.tone}>{EMAIL_STATUS[item.emailStatus]?.label}</Badge>
          <Link to="/officines/$id" params={{ id: item.organizationId }} className="text-brand hover:underline">Voir la fiche</Link>
        </span>
      }
      footer={
        editable ? (
          <>
            <label className="mr-auto flex items-center gap-2 text-[13px]"><input type="checkbox" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} /> Exclure ce contact</label>
            <Button variant="ghost" onClick={onClose}>Annuler</Button>
            <Button variant="primary" onClick={() => onSave(draft, excluded)}>Enregistrer</Button>
          </>
        ) : (
          <Button onClick={onClose}>Fermer</Button>
        )
      }
    >
      {item.issues.length > 0 && (
        <div className="mb-4 space-y-1 rounded-md border border-warm/40 bg-warm-soft p-3 text-[13px]">
          {item.issues.map((x, i) => (
            <p key={i} className={cn('flex items-center gap-1.5', x.severity === 'error' ? 'text-danger' : 'text-warm')}><AlertTriangle size={13} /> {x.field} : {x.message}</p>
          ))}
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-3">
          {EDITABLE_FIELDS.map((f) => (
            <div key={f.key}>
              <Label className="flex justify-between">
                <span>{f.label}</span>
                {f.max && <span className={cn((v[f.key]?.length ?? 0) > f.max && 'text-danger')}>{v[f.key]?.length ?? 0}/{f.max}</span>}
              </Label>
              {f.multiline ? (
                <textarea
                  disabled={!editable}
                  value={v[f.key] ?? ''}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                  rows={f.key === 'accroche' ? 4 : 2}
                  className="w-full rounded-md border border-border bg-panel px-2.5 py-1.5 text-[13px] focus:border-brand focus:outline-none disabled:opacity-70"
                />
              ) : (
                <Input disabled={!editable} value={v[f.key] ?? ''} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
              )}
            </div>
          ))}
        </div>
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted">Aperçu de l’email (étape 1)</p>
          <div className="rounded-lg border border-border bg-bg p-4 text-[13px] leading-relaxed">
            <p className="mb-3 text-xs text-muted">Objet : <span className="text-text">{v.companyName} — vos invendus ont de la valeur</span></p>
            <p>Bonjour {v.firstName},</p>
            <p className="mt-2">{v.icebreaker}</p>
            <p className="mt-2">{v.accroche}</p>
            <p className="mt-2">Seriez-vous disponible 15 minutes cette semaine pour en parler ?</p>
            <p className="mt-3">Bien à vous,<br />L’équipe Pharmagreen</p>
            <p className="mt-4 border-t border-border pt-2 text-[11px] text-muted">Mention d’information RGPD et lien de désinscription : gérés dans la séquence lemlist.</p>
          </div>
          <Tooltip content="Les variables sont construites uniquement à partir de faits vérifiables (preuve du signal). La génération par LLM arrivera en phase 7.">
            <p className="mt-2 text-[11px] text-muted underline decoration-dotted">D’où viennent ces textes ?</p>
          </Tooltip>
        </div>
      </div>
    </Sheet>
  );
}

/** Per-row enrichment state in the review screen; the worker rewrites the accroche of rows « à valider » when done. */
function EnrichCell({ item, editable }: { item: Item; editable: boolean }) {
  const enrich = useEnrichOrg();
  const e = item.enrichment;
  if (e?.status === 'queued' || e?.status === 'running') return <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-brand"><CircleDot size={10} className="animate-pulse" /> enrichissement en cours…</span>;
  if (e?.status === 'done' && e.hasHook) return <span className="mt-1 inline-flex"><Badge tone="brand"><Sparkles size={10} /> enrichi · {e.factsKept} fait(s) sourcé(s)</Badge></span>;
  if (!editable) return null;
  return (
    <span className="mt-1 flex items-center gap-2" onClick={(ev) => ev.stopPropagation()}>
      {e?.status === 'skipped_budget' && <Badge tone="warm">budget atteint</Badge>}
      {e?.status === 'done' && !e.hasHook && <Badge>aucun fait trouvé</Badge>}
      {e?.status !== 'done' && (
        <button type="button" disabled={enrich.isPending} onClick={() => enrich.mutate({ orgId: item.organizationId })} className="inline-flex items-center gap-1 text-[11px] text-brand hover:underline">
          <Sparkles size={10} /> Enrichir avec Claude
        </button>
      )}
    </span>
  );
}
