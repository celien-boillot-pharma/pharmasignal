import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Dialog, Input, Label, useToast } from '@/components/ui';
import { api } from '@/lib/api';

/** Same rule as the server (passwordSchema): checked here only to guide, the server decides. */
const RULE = '12 caractères minimum, avec au moins une lettre et un chiffre.';
const valid = (p: string) => p.length >= 12 && /[a-z]/i.test(p) && /\d/.test(p);

function NewPasswordFields({ next, setNext, confirm, setConfirm }: { next: string; setNext: (v: string) => void; confirm: string; setConfirm: (v: string) => void }) {
  return (
    <>
      <div>
        <Label>Nouveau mot de passe</Label>
        <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <p className={`mt-1 text-[11px] ${next && !valid(next) ? 'text-danger' : 'text-muted'}`}>{RULE}</p>
      </div>
      <div>
        <Label>Confirmer</Label>
        <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        {confirm && confirm !== next && <p className="mt-1 text-[11px] text-danger">Les deux saisies ne correspondent pas.</p>}
      </div>
    </>
  );
}

/** « Changer mon mot de passe » (any role). */
export function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const reset = () => [setCurrent, setNext, setConfirm].forEach((f) => f(''));
  const save = useMutation({
    mutationFn: () => api('/api/auth/password', { method: 'POST', body: { current, next } }),
    onSuccess: () => {
      toast('Mot de passe changé. Vos autres sessions ont été déconnectées.');
      reset();
      onOpenChange(false);
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}
      title="Changer mon mot de passe"
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Annuler</Button><Button variant="primary" disabled={!current || !valid(next) || next !== confirm || save.isPending} onClick={() => save.mutate()}>Enregistrer</Button></>}
    >
      <div className="space-y-3">
        <div><Label>Mot de passe actuel</Label><Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></div>
        <NewPasswordFields next={next} setNext={setNext} confirm={confirm} setConfirm={setConfirm} />
      </div>
    </Dialog>
  );
}

/** Admin: set a new password for another user (their sessions are closed). */
export function ResetPasswordDialog({ user, onClose }: { user: { id: string; name: string; email: string } | null; onClose: () => void }) {
  const toast = useToast();
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const save = useMutation({
    mutationFn: () => api(`/api/admin/users/${user!.id}`, { method: 'PATCH', body: { password: next } }),
    onSuccess: () => {
      toast(`Mot de passe de ${user!.name} réinitialisé. Transmettez-le par un canal sûr.`);
      setNext('');
      setConfirm('');
      onClose();
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Dialog
      open={!!user}
      onOpenChange={(o) => { if (!o) { setNext(''); setConfirm(''); onClose(); } }}
      title={user ? `Nouveau mot de passe pour ${user.name}` : ''}
      description={user ? `${user.email} : ses sessions ouvertes seront fermées, et son compte déverrouillé s'il l'était.` : undefined}
      footer={<><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="primary" disabled={!valid(next) || next !== confirm || save.isPending} onClick={() => save.mutate()}>Réinitialiser</Button></>}
    >
      <div className="space-y-3">
        <NewPasswordFields next={next} setNext={setNext} confirm={confirm} setConfirm={setConfirm} />
      </div>
    </Dialog>
  );
}
