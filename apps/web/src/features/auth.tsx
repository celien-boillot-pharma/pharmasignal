import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Leaf } from 'lucide-react';
import { createContext, useContext, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Input, Label } from '@/components/ui';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import type { PageKey } from '@pg/shared';
import type { Me, Role } from '@/lib/types';

const AuthCtx = createContext<{ me: Me; logout: () => void; can: (...roles: Role[]) => boolean; sees: (page: PageKey | null | undefined) => boolean } | null>(null);

export const useAuth = () => {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('useAuth outside AuthGate');
  return ctx;
};

export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const m = await api<Me>('/api/auth/me');
        setCsrfToken(m.csrfToken);
        return m;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: Infinity,
    // A restarting / unreachable API must not look like a logout: retry with backoff, only 401 means "not signed in".
    retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 8,
    retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
  });

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setCsrfToken('');
    qc.clear();
    qc.setQueryData(['me'], null);
  };

  if (me.isLoading || (me.isError && me.isFetching)) {
    return <div className="grid h-full place-items-center text-muted">{me.failureCount > 0 ? 'Connexion au serveur…' : 'Chargement…'}</div>;
  }
  if (me.isError) {
    return (
      <div className="grid h-full place-items-center px-4 text-center">
        <div>
          <p className="font-medium">Serveur indisponible</p>
          <p className="mt-1 text-[13px] text-muted">L’API ne répond pas. Vérifiez qu’elle est démarrée (pnpm dev:api).</p>
          <Button className="mt-4" onClick={() => me.refetch()}>Réessayer</Button>
        </div>
      </div>
    );
  }
  if (!me.data) return <LoginPage />;
  const m = me.data;
  return <AuthCtx.Provider value={{ me: m, logout, can: (...roles) => roles.includes(m.role), sees: (page) => !page || (m.pages ?? []).includes(page) }}>{children}</AuthCtx.Provider>;
}

function LoginPage() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => api<Me>('/api/auth/login', { method: 'POST', body: { email, password } }),
    onSuccess: (m) => {
      setCsrfToken(m.csrfToken);
      qc.setQueryData(['me'], m);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };
  return (
    <div className="grid h-full place-items-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-border bg-panel p-7 shadow-sm">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="grid size-9 place-items-center rounded-lg bg-brand text-brand-fg">
            <Leaf size={18} />
          </div>
          <div>
            <p className="font-semibold">Pharmagreen Signals</p>
            <p className="text-xs text-muted">Signaux & lead scoring des officines</p>
          </div>
        </div>
        <div className="space-y-3">
          <div>
            <Label>Email</Label>
            <Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </div>
          <div>
            <Label>Mot de passe</Label>
            <Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {login.error && <p className="text-[13px] text-danger">{login.error.message}</p>}
          <Button variant="primary" className="w-full" disabled={login.isPending}>
            {login.isPending ? 'Connexion…' : 'Se connecter'}
          </Button>
        </div>
      </form>
    </div>
  );
}
