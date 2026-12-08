import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { APP_PAGES, PAGE_KEYS, ROLE_LABELS, ROLES, type PageKey } from '@pg/shared';
import { Badge, Button, Card, Dialog, Input, Label, Select, Skeleton, useToast } from '@/components/ui';
import { useConfirm } from '@/components/primitives';
import { api } from '@/lib/api';
import type { AppRole, Role, UserRow } from '@/lib/types';

/** ADR 0019: a role = what you may do (level) + the pages you see. Admins always see every page. */
export const useRoles = () => useQuery({ queryKey: ['roles'], queryFn: () => api<AppRole[]>('/api/admin/roles') });

const LEVEL_HELP: Record<Role, string> = {
  admin: 'Tout, y compris les utilisateurs, les secrets et les connecteurs. Voit toujours toutes les pages.',
  growth: 'Listes, validation des envois, règles de blacklist et réglages du scoring.',
  reader: 'Consultation seulement.',
};

function PageChecklist({ value, onChange, disabled }: { value: PageKey[]; onChange: (v: PageKey[]) => void; disabled?: boolean }) {
  const set = new Set(value);
  const toggle = (k: PageKey) => onChange(PAGE_KEYS.filter((p) => (p === k ? !set.has(k) : set.has(p))));
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {APP_PAGES.map((p) => (
        <label key={p.key} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-[13px] hover:bg-panel-2">
          <input type="checkbox" disabled={disabled} checked={set.has(p.key)} onChange={() => toggle(p.key)} />
          {p.label}
        </label>
      ))}
    </div>
  );
}

type Draft = { id?: string; label: string; description: string; level: Role; pages: PageKey[]; isSystem?: boolean };

export function RolesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const roles = useRoles();
  const [draft, setDraft] = useState<Draft | null>(null);
  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = { label: d.label, description: d.description || null, level: d.level, pages: d.pages };
      return d.id ? api(`/api/admin/roles/${d.id}`, { method: 'PATCH', body }) : api('/api/admin/roles', { method: 'POST', body });
    },
    onSuccess: () => { toast('Rôle enregistré.'); setDraft(null); qc.invalidateQueries({ queryKey: ['roles'] }); qc.invalidateQueries({ queryKey: ['users'] }); },
    onError: (e) => toast(e.message, 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/admin/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast('Rôle supprimé.'); qc.invalidateQueries({ queryKey: ['roles'] }); },
    onError: (e) => toast(e.message, 'error'),
  });

  return (
    <Card
      title="Rôles"
      className="mb-4"
      action={<Button size="sm" variant="ghost" onClick={() => setDraft({ label: '', description: '', level: 'growth', pages: [...PAGE_KEYS] })}><Plus size={12} /> Nouveau rôle</Button>}
    >
      {!roles.data ? (
        <Skeleton className="m-3 h-20" />
      ) : (
        <table className="w-full text-[13px]">
          <tbody className="divide-y divide-border">
            {roles.data.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-2">
                  <p className="font-medium">{r.label} {r.isSystem && <Badge className="ml-1">de base</Badge>}</p>
                  {r.description && <p className="text-[11px] text-muted">{r.description}</p>}
                </td>
                <td className="px-4 py-2"><Badge tone={r.level === 'admin' ? 'danger' : r.level === 'growth' ? 'brand' : 'neutral'}>{ROLE_LABELS[r.level]}</Badge></td>
                <td className="px-4 py-2 text-xs text-muted">
                  {r.level === 'admin' ? 'Toutes les pages' : r.pages.length === PAGE_KEYS.length ? 'Toutes les pages' : `${r.pages.length} page${r.pages.length > 1 ? 's' : ''} sur ${PAGE_KEYS.length}`}
                </td>
                <td className="px-4 py-2 text-xs text-muted">{r.userCount} actif{r.userCount > 1 ? 's' : ''}</td>
                <td className="whitespace-nowrap px-4 py-2 text-right">
                  <Button size="sm" variant="ghost" onClick={() => setDraft({ id: r.id, label: r.label, description: r.description ?? '', level: r.level, pages: r.pages as PageKey[], isSystem: r.isSystem })}><Pencil size={12} /> Modifier</Button>
                  <Button size="sm" variant="ghost" aria-label={`Dupliquer ${r.label}`} onClick={() => setDraft({ label: `${r.label} (copie)`, description: r.description ?? '', level: r.level, pages: r.pages as PageKey[] })}><Copy size={12} /></Button>
                  {!r.isSystem && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Supprimer ${r.label}`}
                      onClick={async () => { if (await confirm({ title: `Supprimer le rôle « ${r.label} » ?`, confirmLabel: 'Supprimer', danger: true })) remove.mutate(r.id); }}
                    >
                      <Trash2 size={12} />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        open={!!draft}
        onOpenChange={(o) => !o && setDraft(null)}
        title={draft?.id ? `Modifier le rôle « ${draft.label} »` : 'Nouveau rôle'}
        description="Le niveau dit ce que la personne peut faire ; les cases, les pages qu’elle voit. Une page décochée disparaît du menu et son contenu est refusé par le serveur."
        footer={<><Button variant="ghost" onClick={() => setDraft(null)}>Annuler</Button><Button variant="primary" disabled={!draft?.label.trim() || save.isPending} onClick={() => draft && save.mutate(draft)}>Enregistrer</Button></>}
      >
        {draft && (
          <div className="space-y-3">
            <div><Label>Nom</Label><Input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="Ex. Commercial, Direction…" autoFocus /></div>
            <div><Label>Description</Label><Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></div>
            <div>
              <Label>Niveau</Label>
              <Select className="w-full" value={draft.level} disabled={draft.isSystem} onChange={(e) => setDraft({ ...draft, level: e.target.value as Role })}>
                {ROLES.map((l) => <option key={l} value={l}>{ROLE_LABELS[l]}</option>)}
              </Select>
              <p className="mt-1 text-[11px] text-muted">{LEVEL_HELP[draft.level]}{draft.isSystem ? ' Le niveau d’un rôle de base ne change pas.' : ''}</p>
            </div>
            <div>
              <Label>Pages visibles</Label>
              {draft.level === 'admin' ? (
                <p className="text-[12px] text-muted">Un administrateur voit toujours toutes les pages.</p>
              ) : (
                <PageChecklist value={draft.pages} onChange={(pages) => setDraft({ ...draft, pages })} />
              )}
              <p className="mt-1 text-[11px] text-muted">Le tableau de bord et les fiches officines restent toujours accessibles.</p>
            </div>
          </div>
        )}
      </Dialog>
    </Card>
  );
}

/** Role + per-person exceptions for one user. */
export function UserAccessDialog({ user, selfId, onClose }: { user: UserRow | null; selfId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const roles = useRoles();
  const [roleId, setRoleId] = useState('');
  const [hidden, setHidden] = useState<PageKey[]>([]);
  useEffect(() => {
    if (user) { setRoleId(user.roleId ?? roles.data?.find((r) => r.isSystem && r.level === user.role)?.id ?? ''); setHidden(user.hiddenPages as PageKey[]); }
  }, [user, roles.data]);
  const role = roles.data?.find((r) => r.id === roleId);
  const rolePages = new Set(role?.level === 'admin' ? PAGE_KEYS : (role?.pages ?? PAGE_KEYS));
  const save = useMutation({
    mutationFn: () => api(`/api/admin/users/${user!.id}`, { method: 'PATCH', body: { roleId, hiddenPages: hidden.filter((k) => rolePages.has(k)) } }),
    onSuccess: () => { toast('Accès mis à jour : effectif immédiatement.'); qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['roles'] }); onClose(); },
    onError: (e) => toast(e.message, 'error'),
  });
  const isSelf = user?.id === selfId;

  return (
    <Dialog
      open={!!user}
      onOpenChange={(o) => !o && onClose()}
      title={user ? `Accès de ${user.name}` : ''}
      description="Choisissez son rôle, puis décochez si besoin des pages à masquer pour cette personne seulement."
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!roleId || save.isPending} onClick={() => save.mutate()}>Enregistrer</Button></>}
    >
      {user && (
        <div className="space-y-3">
          <div>
            <Label>Rôle</Label>
            <Select className="w-full" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
              {roles.data?.filter((r) => !isSelf || r.level === 'admin').map((r) => <option key={r.id} value={r.id}>{r.label} · {ROLE_LABELS[r.level]}</option>)}
            </Select>
            {isSelf && <p className="mt-1 text-[11px] text-muted">Vous ne pouvez pas retirer vos propres droits admin.</p>}
          </div>
          <div>
            <Label>Pages visibles pour {user.name}</Label>
            {role?.level === 'admin' ? (
              <p className="text-[12px] text-muted">Un administrateur voit toujours toutes les pages.</p>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {APP_PAGES.map((p) => {
                  const inRole = rolePages.has(p.key);
                  return (
                    <label key={p.key} className={`flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-[13px] ${inRole ? 'cursor-pointer hover:bg-panel-2' : 'opacity-40'}`} title={inRole ? undefined : 'Masquée par le rôle'}>
                      <input
                        type="checkbox"
                        disabled={!inRole}
                        checked={inRole && !hidden.includes(p.key)}
                        onChange={(e) => setHidden(e.target.checked ? hidden.filter((k) => k !== p.key) : [...hidden, p.key])}
                      />
                      {p.label}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
