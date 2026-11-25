import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, KeyRound, Lock, Plug, UserPlus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ROLE_LABELS, ROLES } from '@pg/shared';
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, Input, Label, PageHeader, Pagination, Select, Skeleton, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { OrgLink } from '@/features/organizations';
import { RulesSection } from '@/features/rules';
import { api } from '@/lib/api';
import type { Connector, Page, Role, SuppressionEntry, SuppressionList, UserRow } from '@/lib/types';
import { cn, fmtDate, fmtDateTime } from '@/lib/utils';

// ─── Blacklists ────────────────────────────────────────────────────────────────
export function SuppressionPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [list, setList] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<SuppressionEntry | null>(null);
  const [reason, setReason] = useState('');
  const lists = useQuery({ queryKey: ['suppression-lists'], queryFn: () => api<SuppressionList[]>('/api/suppression/lists') });
  const entries = useQuery({
    queryKey: ['suppression-entries', list, q, page],
    queryFn: () => api<Page<SuppressionEntry>>('/api/suppression/entries', { query: { list, q, page, pageSize: 50 } }),
    placeholderData: keepPreviousData,
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/suppression/entries/${removing!.id}`, { method: 'DELETE', body: { reason } }),
    onSuccess: () => {
      toast('Entrée retirée (tracée dans le journal).');
      setRemoving(null);
      setReason('');
      qc.invalidateQueries();
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const labels = new Map(lists.data?.map((l) => [l.key, l.label]));

  return (
    <>
      <PageHeader title="Blacklists" subtitle="Les officines blacklistées restent scorées, mais sont exclues des listes et des envois. Rien n’est supprimé : chaque retrait est justifié et tracé." />
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
        {lists.data
          ? lists.data.map((l) => (
              <button
                key={l.key}
                onClick={() => { setList(list === l.key ? '' : l.key); setPage(1); }}
                className={cn('rounded-lg border bg-panel p-3 text-left transition-colors hover:border-brand/40', list === l.key ? 'border-brand' : 'border-border')}
                title={l.description}
              >
                <p className="truncate text-xs text-muted">{l.label}</p>
                <p className="tabular text-lg font-semibold">{l.activeCount}</p>
                <p className="text-[10px] text-muted">{l.isPermanent ? 'permanent' : l.defaultTtlDays ? `${l.defaultTtlDays} j par défaut` : 'dynamique'}</p>
              </button>
            ))
          : Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[74px]" />)}
      </div>
      {lists.data && <RulesSection lists={lists.data} />}
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-border p-3">
          <Input className="w-64" placeholder="Officine, ville, email…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          {list && <Badge tone="brand">{labels.get(list)} <button onClick={() => setList('')} aria-label="Retirer le filtre">×</button></Badge>}
        </div>
        {entries.error ? (
          <ErrorState error={entries.error} />
        ) : !entries.data ? (
          <Skeleton className="m-3 h-40" />
        ) : entries.data.rows.length === 0 ? (
          <EmptyState title="Aucune entrée active" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Officine / email</th>
                  <th className="px-4 py-2 font-medium">Liste</th>
                  <th className="px-4 py-2 font-medium">Raison</th>
                  <th className="px-4 py-2 font-medium">Source</th>
                  <th className="px-4 py-2 font-medium">Ajout</th>
                  <th className="px-4 py-2 font-medium">Expire</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {entries.data.rows.map((e) => (
                  <tr key={e.id} className="hover:bg-panel-2">
                    <td className="px-4 py-2">{e.organizationId ? <OrgLink id={e.organizationId} name={e.organizationName ?? ''} /> : e.email}<span className="block text-[11px] text-muted">{e.city}</span></td>
                    <td className="px-4 py-2"><Badge tone="danger">{labels.get(e.listKey) ?? e.listKey}</Badge></td>
                    <td className="max-w-xs px-4 py-2 text-muted">{e.reason}</td>
                    <td className="px-4 py-2"><Badge>{e.source}</Badge></td>
                    <td className="whitespace-nowrap px-4 py-2">{fmtDate(e.addedAt)}</td>
                    <td className="whitespace-nowrap px-4 py-2">{e.expiresAt ? fmtDate(e.expiresAt) : '—'}</td>
                    <td className="px-4 py-2 text-right">
                      {can('admin', 'growth') && <Button size="sm" variant="ghost" onClick={() => setRemoving(e)}>Retirer</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {entries.data && <Pagination page={page} pageSize={50} total={entries.data.total} onPage={setPage} />}
      </Card>
      <Dialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Retirer de la blacklist"
        description={removing ? `${removing.organizationName ?? removing.email} — ${labels.get(removing.listKey)}` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoving(null)}>Annuler</Button>
            <Button variant="danger" disabled={reason.trim().length < 3 || remove.isPending} onClick={() => remove.mutate()}>Retirer</Button>
          </>
        }
      >
        <Label>Justification (obligatoire, tracée)</Label>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </Dialog>
    </>
  );
}

// ─── Connectors ────────────────────────────────────────────────────────────────
export function ConnectorsPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<Connector | null>(null);
  const [secret, setSecret] = useState('');
  const q = useQuery({ queryKey: ['connectors'], queryFn: () => api<Connector[]>('/api/connectors') });
  const save = useMutation({
    mutationFn: () => api<{ last4: string }>(`/api/connectors/${editing!.key}/secret`, { method: 'PUT', body: { value: secret } }),
    onSuccess: (r) => {
      toast(`Secret enregistré, chiffré (…${r.last4}).`);
      setEditing(null);
      setSecret('');
      qc.invalidateQueries({ queryKey: ['connectors'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <>
      <PageHeader title="Connecteurs" subtitle="Tous les connecteurs sont en mode simulé (mock) pour l’instant : aucune API externe n’est appelée. Les secrets sont chiffrés (AES-256-GCM) et jamais réaffichés." />
      <Card>
        {q.error ? (
          <ErrorState error={q.error} />
        ) : !q.data ? (
          <Skeleton className="m-3 h-60" />
        ) : (
          <ul className="divide-y divide-border">
            {q.data.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                <Plug size={15} className="text-muted" />
                <div className="min-w-48 flex-1">
                  <p className="font-medium">{c.label}</p>
                  <p className="text-[11px] text-muted">{c.scheduleCron ? `cron ${c.scheduleCron} (Europe/Paris)` : 'non planifié'}</p>
                </div>
                <Badge tone={c.mode === 'live' ? 'brand' : 'neutral'}>{c.mode === 'live' ? 'réel' : 'simulé'}</Badge>
                <Badge tone={c.enabled ? 'brand' : 'neutral'}>{c.enabled ? 'actif' : 'inactif'}</Badge>
                <span className="w-40 text-xs text-muted">{c.lastSuccessAt ? `Dernière synchro ${fmtDateTime(c.lastSuccessAt)}` : 'Jamais synchronisé'}</span>
                <span className="flex w-36 items-center gap-1 text-xs">
                  {c.secret.configured ? <><CheckCircle2 size={13} className="text-brand" /> configuré {c.secret.last4 ? `…${c.secret.last4}` : ''}</> : <><CircleDashed size={13} className="text-muted" /> pas de secret</>}
                </span>
                {can('admin') && (
                  <Button size="sm" onClick={() => setEditing(c)}>
                    <KeyRound size={12} /> Secret
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog
        open={!!editing}
        onOpenChange={(o) => { if (!o) { setEditing(null); setSecret(''); } }}
        title={`Secret — ${editing?.label ?? ''}`}
        description="La valeur est chiffrée côté serveur. Elle ne sera plus jamais affichée (seuls les 4 derniers caractères)."
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>Annuler</Button>
            <Button variant="primary" disabled={secret.length < 8 || save.isPending} onClick={() => save.mutate()}>Enregistrer</Button>
          </>
        }
      >
        <Label>Clé API / token</Label>
        <Input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
      </Dialog>
    </>
  );
}

// ─── Administration ────────────────────────────────────────────────────────────
export function AdminPage() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ email: '', name: '', role: 'growth' as Role, password: '' });
  const [auditPage, setAuditPage] = useState(1);
  const usersQ = useQuery({ queryKey: ['users'], queryFn: () => api<UserRow[]>('/api/admin/users') });
  const auditQ = useQuery({
    queryKey: ['audit', auditPage],
    queryFn: () => api<{ rows: Array<{ id: string; action: string; entity: string; entityId: string | null; createdAt: string; actor: string | null; ip: string | null }> }>('/api/admin/audit', { query: { page: auditPage, pageSize: 25 } }),
    placeholderData: keepPreviousData,
  });
  const create = useMutation({
    mutationFn: () => api('/api/admin/users', { method: 'POST', body: form }),
    onSuccess: () => {
      toast('Utilisateur créé.');
      setCreating(false);
      setForm({ email: '', name: '', role: 'growth', password: '' });
      qc.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; role?: Role; isActive?: boolean; unlock?: boolean }) => api(`/api/admin/users/${id}`, { method: 'PATCH', body }),
    onSuccess: () => { toast('Utilisateur mis à jour.'); qc.invalidateQueries({ queryKey: ['users'] }); },
    onError: (e) => toast(e.message, 'error'),
  });

  return (
    <>
      <PageHeader title="Administration" subtitle="Utilisateurs, rôles et journal d’audit." actions={<Button variant="primary" onClick={() => setCreating(true)}><UserPlus size={14} /> Nouvel utilisateur</Button>} />
      <Card title="Utilisateurs" className="mb-4">
        {usersQ.data ? (
          <table className="w-full text-[13px]">
            <tbody className="divide-y divide-border">
              {usersQ.data.map((u) => (
                <tr key={u.id} className={cn(!u.isActive && 'opacity-50')}>
                  <td className="px-4 py-2"><p className="font-medium">{u.name}</p><p className="text-[11px] text-muted">{u.email}</p></td>
                  <td className="px-4 py-2">
                    <Select value={u.role} disabled={u.id === me.id} onChange={(e) => update.mutate({ id: u.id, role: e.target.value as Role })} aria-label="Rôle">
                      {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                    </Select>
                  </td>
                  <td className="px-4 py-2 text-xs text-muted">{u.lastLoginAt ? `Connexion ${fmtDateTime(u.lastLoginAt)}` : 'Jamais connecté'}</td>
                  <td className="px-4 py-2 text-right">
                    {u.lockedUntil && new Date(u.lockedUntil) > new Date() && (
                      <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: u.id, unlock: true })}><Lock size={12} /> Déverrouiller</Button>
                    )}
                    {u.id !== me.id && (
                      <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: u.id, isActive: !u.isActive })}>{u.isActive ? 'Désactiver' : 'Réactiver'}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Skeleton className="m-3 h-24" />
        )}
      </Card>
      <SettingsCard />
      <Card title="Journal d’audit (immuable)">
        <table className="w-full text-[13px]">
          <tbody className="divide-y divide-border">
            {auditQ.data?.rows.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap px-4 py-2 text-muted">{fmtDateTime(a.createdAt)}</td>
                <td className="px-4 py-2"><Badge tone="brand">{a.action}</Badge></td>
                <td className="px-4 py-2">{a.entity}{a.entityId ? <span className="text-muted"> · {a.entityId.slice(0, 8)}</span> : null}</td>
                <td className="px-4 py-2 text-muted">{a.actor ?? 'système'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex justify-end gap-1 border-t border-border p-2">
          <Button size="sm" variant="ghost" disabled={auditPage <= 1} onClick={() => setAuditPage(auditPage - 1)}>Plus récents</Button>
          <Button size="sm" variant="ghost" disabled={(auditQ.data?.rows.length ?? 0) < 25} onClick={() => setAuditPage(auditPage + 1)}>Plus anciens</Button>
        </div>
      </Card>
      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title="Nouvel utilisateur"
        description="Mot de passe : 12 caractères minimum, avec au moins une lettre et un chiffre. Transmettez-le par un canal sûr."
        footer={<><Button variant="ghost" onClick={() => setCreating(false)}>Annuler</Button><Button variant="primary" disabled={create.isPending} onClick={() => create.mutate()}>Créer</Button></>}
      >
        <div className="space-y-3">
          <div><Label>Nom</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><Label>Email</Label><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div>
            <Label>Rôle</Label>
            <Select className="w-full" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </Select>
          </div>
          <div><Label>Mot de passe initial</Label><Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
        </div>
      </Dialog>
    </>
  );
}

// ─── Coming soon ───────────────────────────────────────────────────────────────
export function ComingSoon({ title, phase, children }: { title: string; phase: number; children: ReactNode }) {
  return (
    <>
      <PageHeader title={title} />
      <Card>
        <EmptyState title={`Prévu en phase ${phase}`}>{children}</EmptyState>
      </Card>
    </>
  );
}

export function ForbiddenPage() {
  return <Card><EmptyState title="Accès réservé aux administrateurs" /></Card>;
}
export type { Page };

function SettingsCard() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Record<string, string | number | boolean>>('/api/settings') });
  const rows: Array<[string, string, ReactNode]> = q.data
    ? [
        ['Environnement', 'NODE_ENV', <Badge key="env">{String(q.data.environment)}</Badge>],
        ['Push lemlist', 'LEMLIST_DRY_RUN', q.data.lemlistDryRun ? <Badge key="l" tone="cold">simulation (dry-run)</Badge> : <Badge key="l" tone="hot">réel</Badge>],
        ['Écriture HubSpot', 'HUBSPOT_WRITE_DRY_RUN', q.data.hubspotWriteDryRun ? <Badge key="h" tone="cold">désactivée</Badge> : <Badge key="h" tone="hot">active</Badge>],
        ['Plafond d’envoi', 'par campagne et par jour', <span key="c" className="tabular">{String(q.data.dailyCapPerCampaign)}</span>],
        ['Session', 'inactivité / absolue', `${q.data.sessionIdleHours} h / ${q.data.sessionAbsoluteDays} j`],
        ['Verrouillage', 'après échecs de connexion', String(q.data.lockoutAfterFailures)],
        ['Seuil de revue d’identité', 'confiance minimale', `${Math.round(Number(q.data.identityReviewThreshold) * 100)} %`],
        ['Conservation', 'prospects non convertis', `${q.data.retentionYears} ans`],
      ]
    : [];
  return (
    <Card title="Paramètres et garde-fous" className="mb-4" action={<span className="text-xs text-muted">modifiables par l’admin dans le fichier .env</span>}>
      {!q.data ? (
        <Skeleton className="m-3 h-24" />
      ) : (
        <dl className="grid gap-x-6 gap-y-3 p-4 text-[13px] md:grid-cols-2">
          {rows.map(([label, hint, value]) => (
            <div key={label} className="flex items-center justify-between gap-3">
              <dt>{label}<span className="block text-[11px] text-muted">{hint}</span></dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}
