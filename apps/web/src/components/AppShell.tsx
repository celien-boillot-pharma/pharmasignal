import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Command } from 'cmdk';
import {
  Ban,
  Bell,
  Building2,
  ChartPie,
  CalendarCheck,
  ChevronsLeft,
  ChevronsRight,
  Gauge,
  HeartPulse,
  Keyboard,
  KeyRound,
  LayoutDashboard,
  Leaf,
  ListFilter,
  LogOut,
  Map,
  Menu as MenuIcon,
  Moon,
  Plug,
  Plus,
  Radio,
  Search,
  Send,
  Shield,
  Sparkles,
  Sun,
  UserCheck,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { pageForPath, ROLE_LABELS } from '@pg/shared';
import { useAuth } from '@/features/auth';
import { ChangePasswordDialog } from '@/features/password';
import { api } from '@/lib/api';
import type { OrgRow, Page } from '@/lib/types';
import { cn, fmtAgo } from '@/lib/utils';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Popover, PopoverContent, PopoverTrigger, Sheet } from './primitives';
import { Card, Dialog, EmptyState, TemperatureBadge } from './ui';

type NavItem = { to: string; label: string; icon: LucideIcon; key?: string; admin?: boolean; badge?: 'pushes' | 'identity'; section: string };

export const NAV: NavItem[] = [
  { to: '/', label: 'Tableau de bord', icon: LayoutDashboard, key: 'g d', section: 'Pilotage' },
  { to: '/resultats-growth', label: 'Résultats growth', icon: ChartPie, key: 'g p', section: 'Pilotage' },
  { to: '/officines', label: 'Officines', icon: Building2, key: 'g o', section: 'Pilotage' },
  { to: '/signaux', label: 'Signaux', icon: Radio, key: 'g s', section: 'Pilotage' },
  { to: '/rendez-vous', label: 'Rendez-vous', icon: CalendarCheck, key: 'g v', section: 'Pilotage' },
  { to: '/carte', label: 'Carte', icon: Map, key: 'g m', section: 'Pilotage' },
  { to: '/listes', label: 'Listes', icon: ListFilter, key: 'g l', section: 'Prospection' },
  { to: '/scenarios', label: 'Scénarios', icon: Workflow, key: 'g z', section: 'Prospection' },
  { to: '/envois', label: 'Envois', icon: Send, key: 'g e', badge: 'pushes', section: 'Prospection' },
  { to: '/blacklists', label: 'Blacklists', icon: Ban, key: 'g b', section: 'Prospection' },
  { to: '/cross-sell', label: 'Cross-sell Exp-Easy', icon: Sparkles, key: 'g x', section: 'Nos clients' },
  { to: '/groupements', label: 'Santé des groupements', icon: HeartPulse, key: 'g g', section: 'Nos clients' },
  { to: '/scoring', label: 'Scoring', icon: Gauge, key: 'g c', section: 'Configuration' },
  { to: '/revue', label: 'Revue d’identité', icon: UserCheck, key: 'g r', badge: 'identity', section: 'Configuration' },
  { to: '/connecteurs', label: 'Connecteurs', icon: Plug, key: 'g n', section: 'Configuration' },
  { to: '/admin', label: 'Administration', icon: Shield, key: 'g a', admin: true, section: 'Configuration' },
];

const TITLES: Array<[RegExp, string]> = [
  [/^\/officines\/.+/, 'Fiche officine'],
  [/^\/listes\/.+/, 'Liste'],
  [/^\/envois\/.+/, 'Revue d’envoi'],
  ...NAV.map((n) => [new RegExp(`^${n.to === '/' ? '/$' : n.to}`), n.label] as [RegExp, string]),
];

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

function usePersistentBool(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => {
    try {
      const s = localStorage.getItem(key);
      return s === null ? initial : s === '1';
    } catch {
      return initial;
    }
  });
  const set = (nv: boolean) => {
    setV(nv);
    try {
      localStorage.setItem(key, nv ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  return [v, set];
}

const useNavCounts = () => useQuery({ queryKey: ['nav-counts'], queryFn: () => api<{ pushes: number; identity: number }>('/api/nav-counts'), refetchInterval: 60_000 });

function NavLinks({ collapsed, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const { can, sees } = useAuth();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const counts = useNavCounts();
  const items = NAV.filter((n) => (!n.admin || can('admin')) && sees(pageForPath(n.to)));
  const sections = [...new Set(items.map((n) => n.section))];
  return (
    <nav className="space-y-3" aria-label="Navigation principale">
      {sections.map((section) => (
        <div key={section}>
          {!collapsed && <p className="mb-1 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-muted/80">{section}</p>}
          <div className="space-y-0.5">
            {items.filter((n) => n.section === section).map((n) => {
              const active = n.to === '/' ? path === '/' : path.startsWith(n.to);
              const count = n.badge ? counts.data?.[n.badge] : undefined;
              return (
                <Link
                  key={n.to}
                  to={n.to}
                  onClick={onNavigate}
                  title={collapsed ? n.label : undefined}
                  className={cn(
                    'relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px]',
                    collapsed && 'justify-center px-0',
                    active ? 'bg-brand-soft font-medium text-brand' : 'text-muted hover:bg-panel-2 hover:text-text',
                  )}
                >
                  <n.icon size={15} />
                  {!collapsed && n.label}
                  {!!count && (
                    <span className={cn('tabular rounded-full bg-warm px-1.5 text-[10px] font-semibold text-white', collapsed ? 'absolute top-0.5 right-0.5' : 'ml-auto')}>{count}</span>
                  )}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

function Notifications() {
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<Array<{ id: string; label: string; at: string; orgId: string; orgName: string; city: string | null }>>('/api/notifications'),
    refetchInterval: 120_000,
  });
  const [seen, setSeen] = useState(() => {
    try {
      return Number(localStorage.getItem('pg-notif-seen') ?? 0);
    } catch {
      return 0;
    }
  });
  const unread = (q.data ?? []).filter((n) => new Date(n.at).getTime() > seen).length;
  const markSeen = () => {
    const now = Date.now();
    setSeen(now);
    try {
      localStorage.setItem('pg-notif-seen', String(now));
    } catch {
      /* ignore */
    }
  };
  return (
    <Popover onOpenChange={(o) => !o && markSeen()}>
      <PopoverTrigger asChild>
        <button className="relative grid size-8 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-text" aria-label={`Notifications (${unread} non lues)`}>
          <Bell size={16} />
          {unread > 0 && <span className="tabular absolute top-0.5 right-0.5 grid min-w-4 place-items-center rounded-full bg-hot px-1 text-[9px] font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <p className="text-[13px] font-semibold">Déclencheurs prioritaires (14 j)</p>
          <button onClick={markSeen} className="text-xs text-muted hover:text-text">Tout marquer comme lu</button>
        </div>
        <ul className="max-h-96 divide-y divide-border overflow-y-auto">
          {(q.data ?? []).map((n) => (
            <li key={n.id}>
              <Link to="/officines/$id" params={{ id: n.orgId }} className={cn('flex gap-2.5 px-3 py-2.5 hover:bg-panel-2', new Date(n.at).getTime() > seen && 'bg-hot-soft/40')}>
                <Zap size={14} className="mt-0.5 shrink-0 text-hot" />
                <span className="min-w-0 flex-1 text-[13px]">
                  <span className="block truncate font-medium">{n.orgName}</span>
                  <span className="block truncate text-muted">{n.label} · {n.city}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted">{fmtAgo(n.at)}</span>
              </Link>
            </li>
          ))}
          {q.data?.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-muted">Aucune notification.</li>}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

const SHORTCUTS: Array<[string, string]> = [
  ['⌘ K', 'Palette de commandes et recherche'],
  ['/', 'Rechercher une officine'],
  ['?', 'Afficher cette aide'],
  ...NAV.filter((n) => n.key).map((n) => [n.key!.replace(' ', ' puis '), `Aller à « ${n.label} »`] as [string, string]),
];

export function AppShell() {
  const { me, logout, can, sees } = useAuth();
  const currentPath = useRouterState({ select: (s) => s.location.pathname });
  const { dark, toggle } = useTheme();
  const [collapsed, setCollapsed] = usePersistentBool('pg-sidebar-collapsed', false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const path = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();

  useEffect(() => {
    const t = TITLES.find(([re]) => re.test(path))?.[1];
    document.title = t ? `${t} · Pharmagreen Signals` : 'Pharmagreen Signals';
  }, [path]);

  useEffect(() => {
    let prefix = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      const target = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key === '/') {
        e.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (e.key === '?') {
        setHelpOpen(true);
        return;
      }
      const combo = prefix ? `${prefix} ${e.key}` : e.key;
      const hit = NAV.find((n) => n.key === combo && (!n.admin || can('admin')) && sees(pageForPath(n.to)));
      clearTimeout(timer);
      if (hit) {
        navigate({ to: hit.to });
        prefix = '';
      } else {
        prefix = e.key === 'g' ? 'g' : '';
        timer = setTimeout(() => (prefix = ''), 1200);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, can, sees]);

  const userMenu = (
    <Menu>
      <MenuTrigger asChild>
        <button className={cn('flex w-full items-center gap-2 rounded-md p-1.5 text-left hover:bg-panel-2', collapsed && 'justify-center')} aria-label="Menu utilisateur">
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft text-xs font-semibold text-brand">{me.name.slice(0, 1).toUpperCase()}</span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{me.name}</span>
              <span className="block truncate text-[11px] text-muted">{me.roleLabel ?? ROLE_LABELS[me.role]}</span>
            </span>
          )}
        </button>
      </MenuTrigger>
      <MenuContent align="start" className="w-60">
        <MenuLabel>{me.email}</MenuLabel>
        <MenuItem onSelect={toggle}>{dark ? <Sun size={14} /> : <Moon size={14} />} Thème {dark ? 'clair' : 'sombre'}</MenuItem>
        <MenuItem onSelect={() => setHelpOpen(true)} shortcut="?"><Keyboard size={14} /> Raccourcis clavier</MenuItem>
        <MenuItem onSelect={() => setPwdOpen(true)}><KeyRound size={14} /> Changer mon mot de passe</MenuItem>
        {can('admin') && <MenuItem onSelect={() => navigate({ to: '/admin' })}><Shield size={14} /> Administration</MenuItem>}
        <MenuSeparator />
        <MenuItem onSelect={logout}><LogOut size={14} /> Se déconnecter</MenuItem>
      </MenuContent>
    </Menu>
  );

  return (
    <div className="flex h-full">
      {/* Desktop sidebar */}
      <aside className={cn('hidden shrink-0 flex-col border-r border-border bg-panel transition-[width] duration-150 md:flex', collapsed ? 'w-14' : 'w-60')}>
        <div className={cn('flex h-12 items-center gap-2 border-b border-border', collapsed ? 'justify-center' : 'px-4')}>
          <div className="grid size-6 shrink-0 place-items-center rounded-md bg-brand text-brand-fg"><Leaf size={13} /></div>
          {!collapsed && <span className="truncate font-semibold tracking-tight">Pharmagreen Signals</span>}
        </div>
        <div className={cn('mt-3 flex gap-1', collapsed ? 'flex-col items-center' : 'px-3')}>
          <button
            onClick={() => setPaletteOpen(true)}
            className={cn('flex h-8 items-center gap-2 rounded-md border border-border text-[13px] text-muted hover:bg-panel-2', collapsed ? 'w-8 justify-center' : 'flex-1 px-2.5')}
            aria-label="Rechercher"
          >
            <Search size={14} /> {!collapsed && <>Rechercher… <kbd className="ml-auto rounded border border-border px-1 text-[10px]">⌘K</kbd></>}
          </button>
        </div>
        <div className={cn('mt-4 flex-1 overflow-y-auto', collapsed ? 'px-2' : 'px-2')}>
          <NavLinks collapsed={collapsed} />
        </div>
        <div className="space-y-1 border-t border-border p-2">
          {userMenu}
          <button onClick={() => setCollapsed(!collapsed)} className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md text-xs text-muted hover:bg-panel-2" aria-label={collapsed ? 'Déplier le menu' : 'Replier le menu'}>
            {collapsed ? <ChevronsRight size={14} /> : <><ChevronsLeft size={14} /> Replier</>}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-panel/80 px-3 backdrop-blur md:px-5">
          <button className="grid size-8 place-items-center rounded-md text-muted hover:bg-panel-2 md:hidden" onClick={() => setMobileOpen(true)} aria-label="Ouvrir le menu">
            <MenuIcon size={18} />
          </button>
          <div className="flex items-center gap-2 md:hidden">
            <div className="grid size-6 place-items-center rounded-md bg-brand text-brand-fg"><Leaf size={13} /></div>
            <span className="font-semibold">Signals</span>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <button onClick={() => setPaletteOpen(true)} className="grid size-8 place-items-center rounded-md text-muted hover:bg-panel-2 md:hidden" aria-label="Rechercher"><Search size={16} /></button>
            {can('admin', 'growth') && (
              <Menu>
                <MenuTrigger asChild>
                  <button className="hidden h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-[13px] font-medium text-brand-fg hover:brightness-110 sm:flex"><Plus size={14} /> Créer</button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => navigate({ to: '/listes', search: { new: 1 } as never })}><ListFilter size={14} /> Nouvelle liste</MenuItem>
                  <MenuItem onSelect={() => navigate({ to: '/listes', search: { tab: 'playbooks' } as never })}><ListFilter size={14} /> Liste depuis un playbook</MenuItem>
                  <MenuItem onSelect={() => navigate({ to: '/blacklists' })}><Ban size={14} /> Règle de blacklist</MenuItem>
                  <MenuItem onSelect={() => navigate({ to: '/scoring' })}><Gauge size={14} /> Version du scoring</MenuItem>
                </MenuContent>
              </Menu>
            )}
            <Notifications />
            <button onClick={toggle} className="grid size-8 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-text" aria-label="Changer de thème">
              {dark ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>
        <main className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1440px] px-4 py-5 md:px-6">
            {/* ADR 0019: a page hidden by the role is refused here too (and its API by the server). */}
            {sees(pageForPath(currentPath)) ? <Outlet /> : <Card><EmptyState title="Cette page n’est pas accessible avec votre rôle">Demandez à un administrateur si vous en avez besoin.</EmptyState></Card>}
          </div>
        </main>
      </div>

      {/* Mobile drawer */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen} side="left" width={280} title={<span className="flex items-center gap-2"><span className="grid size-6 place-items-center rounded-md bg-brand text-brand-fg"><Leaf size={13} /></span> Pharmagreen Signals</span>}>
        <NavLinks onNavigate={() => setMobileOpen(false)} />
        <div className="mt-6 border-t border-border pt-3">{userMenu}</div>
      </Sheet>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onHelp={() => setHelpOpen(true)} onTheme={toggle} />

      <ChangePasswordDialog open={pwdOpen} onOpenChange={setPwdOpen} />
      <Dialog open={helpOpen} onOpenChange={setHelpOpen} title="Raccourcis clavier">
        <ul className="divide-y divide-border text-[13px]">
          {SHORTCUTS.map(([k, label]) => (
            <li key={k} className="flex items-center justify-between py-1.5">
              <span>{label}</span>
              <kbd className="rounded border border-border bg-panel-2 px-1.5 py-0.5 text-[11px]">{k}</kbd>
            </li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}

const itemCls = 'flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-text data-[selected=true]:bg-panel-2';
const groupCls = 'text-[11px] text-muted [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5';

function CommandPalette({ open, onOpenChange, onHelp, onTheme }: { open: boolean; onOpenChange: (o: boolean) => void; onHelp: () => void; onTheme: () => void }) {
  const navigate = useNavigate();
  const { can, sees, logout } = useAuth();
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: ['palette', q],
    queryFn: () => api<Page<OrgRow>>('/api/organizations', { query: { q, pageSize: 10, sort: 'total' } }),
    enabled: open && q.trim().length >= 2,
  });
  const close = () => {
    onOpenChange(false);
    setQ('');
  };
  const go = (to: string, params?: Record<string, string>, search?: Record<string, unknown>) => {
    close();
    navigate({ to, params, search } as never);
  };
  const match = (label: string) => label.toLowerCase().includes(q.toLowerCase());
  const actions = [
    { id: 'hot', label: 'Voir les officines chaudes', icon: Zap, run: () => go('/officines', undefined, { temperature: 'hot' }) },
    { id: 'new-list', label: 'Créer une liste', icon: Plus, run: () => go('/listes', undefined, { new: 1 }), edit: true },
    { id: 'playbooks', label: 'Parcourir les playbooks', icon: ListFilter, run: () => go('/listes', undefined, { tab: 'playbooks' }) },
    { id: 'review', label: 'Envois à valider', icon: Send, run: () => go('/envois') },
    { id: 'theme', label: 'Changer de thème', icon: Moon, run: () => { close(); onTheme(); } },
    { id: 'help', label: 'Raccourcis clavier', icon: Keyboard, run: () => { close(); onHelp(); } },
    { id: 'logout', label: 'Se déconnecter', icon: LogOut, run: () => { close(); logout(); } },
  ].filter((a) => (!a.edit || can('admin', 'growth')) && match(a.label));

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      label="Palette de commandes"
      shouldFilter={false}
      className="fixed top-[12%] left-1/2 z-50 w-[min(640px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
      overlayClassName="fixed inset-0 z-40 bg-black/40"
    >
      <div className="flex items-center gap-2 border-b border-border px-3">
        <Search size={15} className="text-muted" />
        <Command.Input value={q} onValueChange={setQ} placeholder="Officine, ville, FINESS… ou une action" className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted" />
        <kbd className="rounded border border-border px-1.5 text-[10px] text-muted">Échap</kbd>
      </div>
      <Command.List className="max-h-[420px] overflow-y-auto p-1.5">
        <Command.Empty className="px-3 py-6 text-center text-[13px] text-muted">{results.isFetching ? 'Recherche…' : 'Aucun résultat.'}</Command.Empty>
        {(results.data?.rows.length ?? 0) > 0 && (
          <Command.Group heading="Officines" className={groupCls}>
            {results.data?.rows.map((o) => (
              <Command.Item key={o.id} value={`org-${o.id}`} onSelect={() => go('/officines/$id', { id: o.id })} className={itemCls}>
                <Building2 size={14} className="text-muted" />
                <span className="flex-1 truncate">{o.name}</span>
                <span className="text-xs text-muted">{o.city}</span>
                <TemperatureBadge value={o.temperature} />
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {actions.length > 0 && (
          <Command.Group heading="Actions" className={groupCls}>
            {actions.map((a) => (
              <Command.Item key={a.id} value={`action-${a.id}`} onSelect={a.run} className={itemCls}>
                <a.icon size={14} className="text-muted" /> {a.label}
              </Command.Item>
            ))}
          </Command.Group>
        )}
        <Command.Group heading="Navigation" className={groupCls}>
          {NAV.filter((n) => (!n.admin || can('admin')) && sees(pageForPath(n.to)) && match(n.label)).map((n) => (
            <Command.Item key={n.to} value={`nav-${n.to}`} onSelect={() => go(n.to)} className={itemCls}>
              <n.icon size={14} />
              {n.label}
              {n.key && <kbd className="ml-auto text-[10px] text-muted">{n.key}</kbd>}
            </Command.Item>
          ))}
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
