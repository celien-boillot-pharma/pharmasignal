import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Command } from 'cmdk';
import {
  Ban,
  Building2,
  Gauge,
  KeyRound,
  LayoutDashboard,
  Leaf,
  ListFilter,
  LogOut,
  Map,
  Moon,
  Plug,
  Radio,
  Search,
  Send,
  Shield,
  Sun,
  UserCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { ROLE_LABELS } from '@pg/shared';
import { useAuth } from '@/features/auth';
import { api } from '@/lib/api';
import type { OrgRow, Page } from '@/lib/types';
import { cn } from '@/lib/utils';
import { TemperatureBadge } from './ui';

const NAV = [
  { to: '/', label: 'Tableau de bord', icon: LayoutDashboard, key: 'g d' },
  { to: '/officines', label: 'Officines', icon: Building2, key: 'g o' },
  { to: '/signaux', label: 'Signaux', icon: Radio, key: 'g s' },
  { to: '/listes', label: 'Listes', icon: ListFilter, soon: true },
  { to: '/envois', label: 'Envois', icon: Send, soon: true },
  { to: '/blacklists', label: 'Blacklists', icon: Ban, key: 'g b' },
  { to: '/scoring', label: 'Scoring', icon: Gauge, key: 'g c' },
  { to: '/carte', label: 'Carte', icon: Map, soon: true },
  { to: '/revue', label: 'Revue d’identité', icon: UserCheck, soon: true },
  { to: '/connecteurs', label: 'Connecteurs', icon: Plug },
  { to: '/admin', label: 'Administration', icon: Shield, admin: true },
] as const;

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('pg-theme', next ? 'dark' : 'light');
    } catch {
      /* storage unavailable */
    }
    setDark(next);
  };
  return { dark, toggle };
}

export function AppShell() {
  const { me, logout, can } = useAuth();
  const { dark, toggle } = useTheme();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();

  useEffect(() => {
    let prefix = '';
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      const target = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || e.metaKey || e.ctrlKey) return;
      // Linear-style "g then x" navigation shortcuts.
      const combo = prefix ? `${prefix} ${e.key}` : e.key;
      const hit = NAV.find((n) => 'key' in n && n.key === combo);
      if (hit) {
        navigate({ to: hit.to });
        prefix = '';
      } else prefix = e.key === 'g' ? 'g' : '';
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  return (
    <div className="flex h-full">
      <aside className="hidden w-56 shrink-0 flex-col border-r border-border bg-panel md:flex">
        <div className="flex h-12 items-center gap-2 border-b border-border px-4">
          <div className="grid size-6 place-items-center rounded-md bg-brand text-brand-fg">
            <Leaf size={13} />
          </div>
          <span className="font-semibold tracking-tight">Pharmagreen Signals</span>
        </div>
        <button
          onClick={() => setPaletteOpen(true)}
          className="mx-3 mt-3 flex h-8 items-center gap-2 rounded-md border border-border px-2.5 text-[13px] text-muted hover:bg-panel-2"
        >
          <Search size={14} /> Rechercher…
          <kbd className="ml-auto rounded border border-border px-1 text-[10px]">⌘K</kbd>
        </button>
        <nav className="mt-3 flex-1 space-y-0.5 overflow-y-auto px-2" aria-label="Navigation principale">
          {NAV.filter((n) => !('admin' in n) || can('admin')).map((n) => {
            const active = n.to === '/' ? path === '/' : path.startsWith(n.to);
            return (
              <Link
                key={n.to}
                to={n.to}
                className={cn(
                  'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px]',
                  active ? 'bg-brand-soft font-medium text-brand' : 'text-muted hover:bg-panel-2 hover:text-text',
                )}
              >
                <n.icon size={15} />
                {n.label}
                {'soon' in n && <span className="ml-auto text-[10px] uppercase tracking-wide opacity-60">bientôt</span>}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-border p-3">
          <div className="mb-2 flex items-center gap-2">
            <div className="grid size-7 place-items-center rounded-full bg-panel-2 text-xs font-semibold">{me.name.slice(0, 1).toUpperCase()}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{me.name}</p>
              <p className="truncate text-[11px] text-muted">{ROLE_LABELS[me.role]}</p>
            </div>
          </div>
          <div className="flex gap-1">
            <button onClick={toggle} className="grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2" aria-label="Changer de thème">
              {dark ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            <button onClick={logout} className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md text-xs text-muted hover:bg-panel-2">
              <LogOut size={13} /> Déconnexion
            </button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1400px] px-4 py-5 md:px-6">
          <Outlet />
        </div>
      </main>
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}

function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const { can, logout } = useAuth();
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: ['palette', q],
    queryFn: () => api<Page<OrgRow>>('/api/organizations', { query: { q, pageSize: 10, sort: 'total' } }),
    enabled: open && q.trim().length >= 2,
  });
  const go = (to: string, params?: Record<string, string>) => {
    onOpenChange(false);
    setQ('');
    navigate({ to, params } as never);
  };
  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Palette de commandes"
      shouldFilter={false}
      className="fixed top-[15%] left-1/2 z-50 w-[min(600px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
      overlayClassName="fixed inset-0 z-40 bg-black/40"
    >
      <div className="flex items-center gap-2 border-b border-border px-3">
        <Search size={15} className="text-muted" />
        <Command.Input value={q} onValueChange={setQ} placeholder="Officine, ville, FINESS… ou une page" className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted" />
      </div>
      <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
        <Command.Empty className="px-3 py-6 text-center text-[13px] text-muted">Aucun résultat.</Command.Empty>
        {(results.data?.rows.length ?? 0) > 0 && (
          <Command.Group heading="Officines" className="text-[11px] text-muted [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
            {results.data?.rows.map((o) => (
              <Command.Item key={o.id} value={o.id} onSelect={() => go('/officines/$id', { id: o.id })} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-text data-[selected=true]:bg-panel-2">
                <Building2 size={14} className="text-muted" />
                <span className="flex-1 truncate">{o.name}</span>
                <span className="text-xs text-muted">{o.city}</span>
                <TemperatureBadge value={o.temperature} />
              </Command.Item>
            ))}
          </Command.Group>
        )}
        <Command.Group heading="Navigation" className="text-[11px] text-muted [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
          {NAV.filter((n) => (!('admin' in n) || can('admin')) && n.label.toLowerCase().includes(q.toLowerCase())).map((n) => (
            <Command.Item key={n.to} value={n.to} onSelect={() => go(n.to)} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-text data-[selected=true]:bg-panel-2">
              <n.icon size={14} className="text-muted" />
              {n.label}
              {'key' in n && <kbd className="ml-auto text-[10px] text-muted">{n.key}</kbd>}
            </Command.Item>
          ))}
          {'déconnexion'.includes(q.toLowerCase()) && (
            <Command.Item value="logout" onSelect={() => { onOpenChange(false); logout(); }} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-text data-[selected=true]:bg-panel-2">
              <KeyRound size={14} className="text-muted" /> Se déconnecter
            </Command.Item>
          )}
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
