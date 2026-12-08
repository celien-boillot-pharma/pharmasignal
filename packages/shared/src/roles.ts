export const ROLES = ['admin', 'growth', 'reader'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  growth: 'Growth',
  reader: 'Lecture',
};

export const TEMPERATURE_LABELS = { hot: 'Chaud', warm: 'Tiède', cold: 'Froid' } as const;

// ─── Pages and custom roles (ADR 0019) ─────────────────────────────────────────
// A role says what someone may DO (its level: admin / growth / reader, checked by every API route) and which
// pages they SEE. A page hidden from someone is removed from the menu AND its own API is refused server-side.

/** Configurable pages. `api` lists the API prefixes only that page uses (refused when the page is hidden). Data shared
 *  by several pages (pharmacies, blacklists, lists…) stays readable: hiding those pages only removes them from the menu. */
export const APP_PAGES = [
  { key: 'growth', label: 'Résultats growth', path: '/resultats-growth', api: ['/api/growth'] },
  { key: 'organizations', label: 'Officines', path: '/officines', api: [] },
  { key: 'signals', label: 'Signaux', path: '/signaux', api: ['/api/signals'] },
  { key: 'meetings', label: 'Rendez-vous', path: '/rendez-vous', api: ['/api/meetings'] },
  { key: 'map', label: 'Carte', path: '/carte', api: ['/api/map'] },
  { key: 'lists', label: 'Listes', path: '/listes', api: [] },
  { key: 'scenarios', label: 'Scénarios', path: '/scenarios', api: ['/api/scenarios', '/api/automation'] },
  { key: 'pushes', label: 'Envois', path: '/envois', api: ['/api/push-batches', '/api/push-items'] },
  { key: 'blacklists', label: 'Blacklists', path: '/blacklists', api: [] },
  { key: 'crosssell', label: 'Cross-sell Exp-Easy', path: '/cross-sell', api: ['/api/crosssell'] },
  { key: 'groupements', label: 'Santé des groupements', path: '/groupements', api: ['/api/groupements'] },
  { key: 'scoring', label: 'Scoring', path: '/scoring', api: ['/api/scoring'] },
  { key: 'identity', label: 'Revue d’identité', path: '/revue', api: ['/api/identity'] },
  { key: 'connectors', label: 'Connecteurs', path: '/connecteurs', api: ['/api/connectors'] },
] as const;
export type PageKey = (typeof APP_PAGES)[number]['key'];
export const PAGE_KEYS = APP_PAGES.map((p) => p.key) as PageKey[];

/** Pages a user sees: everything for an admin; otherwise the role's pages minus the user's own exceptions. */
export function visiblePages(level: Role, rolePages: readonly string[] | null | undefined, hidden: readonly string[] | null | undefined): PageKey[] {
  if (level === 'admin') return [...PAGE_KEYS];
  const allowed = new Set(rolePages ?? PAGE_KEYS);
  const minus = new Set(hidden ?? []);
  return PAGE_KEYS.filter((k) => allowed.has(k) && !minus.has(k));
}

/** The page whose own API serves this URL, or null when the URL is shared (always allowed). */
export function pageForApi(url: string): PageKey | null {
  const path = url.split('?')[0]!;
  for (const p of APP_PAGES) for (const prefix of p.api) if (path === prefix || path.startsWith(`${prefix}/`)) return p.key;
  return null;
}

/** The page shown at this front-end path, or null (dashboard, fiche, admin… are not configurable). */
export function pageForPath(path: string): PageKey | null {
  return APP_PAGES.find((p) => path === p.path || path.startsWith(`${p.path}/`))?.key ?? null;
}
