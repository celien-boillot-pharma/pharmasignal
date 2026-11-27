import { Leaf } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CONNECTOR_CATEGORIES, type ConnectorCategory } from '@pg/shared';
import { cn, fmtAgo } from '@/lib/utils';

export interface ConnectorView {
  key: string;
  label: string;
  kind: 'builtin' | 'mcp';
  category: ConnectorCategory;
  availability: 'available' | 'planned';
  enabled: boolean;
  lastTestOk: boolean | null;
  lastError: string | null;
  lastSuccessAt: string | null;
  lastRun: { status: string; finishedAt: string | null } | null;
}

export type ConnectorState = 'live' | 'ready' | 'error' | 'todo' | 'planned';

export function connectorState(c: ConnectorView): ConnectorState {
  if (c.availability === 'planned') return 'planned';
  if (c.lastTestOk === false || (c.enabled && c.lastRun?.status === 'failed')) return 'error';
  if (c.enabled && c.lastTestOk) return 'live';
  if (c.lastTestOk) return 'ready';
  return 'todo';
}

export const STATE_META: Record<ConnectorState, { label: string; color: string; tone: 'brand' | 'cold' | 'danger' | 'neutral' | 'warm' }> = {
  live: { label: 'Synchronisé', color: 'var(--brand)', tone: 'brand' },
  ready: { label: 'Prêt (inactif)', color: 'var(--cold)', tone: 'cold' },
  error: { label: 'Erreur', color: 'var(--danger)', tone: 'danger' },
  todo: { label: 'À configurer', color: 'var(--warm)', tone: 'warm' },
  planned: { label: 'Bientôt', color: 'var(--muted)', tone: 'neutral' },
};

// Sector (degrees, 0 = right, clockwise) for each family of connectors.
const SECTORS: Record<ConnectorCategory, number> = { crm: -35, outbound: 35, mcp: 100, public: 195, ai: -100 };
const W = 960;
const H = 560;
const CX = W / 2;
const CY = H / 2 + 6;

// Category titles placed in the corners so they never overlap nodes.
const LABEL_POS: Record<ConnectorCategory, [number, number, 'start' | 'middle' | 'end']> = {
  public: [24, 36, 'start'],
  crm: [W - 24, 36, 'end'],
  outbound: [W - 24, H - 14, 'end'],
  mcp: [CX, H - 14, 'middle'],
  ai: [CX, 22, 'middle'],
};

const initials = (label: string) =>
  label
    .replace(/[^A-Za-zÀ-ÿ0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

/** "Spider web" map of all connectors flowing into the platform (read-only arrows). */
export function ConnectorWeb({ connectors, onSelect, selected, onAddMcp }: { connectors: ConnectorView[]; onSelect: (key: string) => void; selected?: string | null; onAddMcp?: () => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const nodes = useMemo(() => {
    const byCat = Map.groupBy(connectors, (c) => c.category);
    return [...byCat.entries()].flatMap(([cat, list]) => {
      const sorted = [...list].sort((a, b) => Number(a.availability === 'planned') - Number(b.availability === 'planned') || a.label.localeCompare(b.label));
      const spread = Math.min(26, 120 / Math.max(1, sorted.length));
      return sorted.map((c, i) => {
        const angle = ((SECTORS[cat] + (i - (sorted.length - 1) / 2) * spread) * Math.PI) / 180;
        const r = c.availability === 'planned' ? 238 : 186;
        const rx = r * 1.55;
        return { c, x: CX + Math.cos(angle) * rx, y: CY + Math.sin(angle) * r, state: connectorState(c) };
      });
    });
  }, [connectors]);

  const rings = [90, 150, 210, 255];
  const spokes = Array.from({ length: 16 }, (_, i) => (i * Math.PI * 2) / 16);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label="Carte des connecteurs">
      <defs>
        <radialGradient id="hubGlow">
          <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
        </radialGradient>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="var(--brand)" />
        </marker>
      </defs>

      {/* web */}
      {rings.map((r) => (
        <ellipse key={r} cx={CX} cy={CY} rx={r * 1.55} ry={r} fill="none" stroke="var(--border)" strokeDasharray="2 6" />
      ))}
      {spokes.map((a, i) => (
        <line key={i} x1={CX} y1={CY} x2={CX + Math.cos(a) * 255 * 1.55} y2={CY + Math.sin(a) * 255} stroke="var(--border)" strokeOpacity="0.5" />
      ))}
      {(Object.keys(SECTORS) as ConnectorCategory[]).map((cat) => {
        const [x, y, anchor] = LABEL_POS[cat];
        return (
          <text key={cat} x={x} y={y} textAnchor={anchor} fontSize="11" fontWeight="600" fill="var(--muted)" style={{ letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            {CONNECTOR_CATEGORIES[cat]}
          </text>
        );
      })}

      {/* edges */}
      {nodes.map(({ c, x, y, state }) => {
        const dx = CX - x;
        const dy = CY - y;
        const len = Math.hypot(dx, dy);
        const ex = CX - (dx / len) * 52;
        const ey = CY - (dy / len) * 52;
        const sx = x + (dx / len) * 30;
        const sy = y + (dy / len) * 30;
        const active = hover === c.key || selected === c.key;
        return (
          <g key={`e-${c.key}`}>
            <line
              x1={sx}
              y1={sy}
              x2={ex}
              y2={ey}
              stroke={STATE_META[state].color}
              strokeWidth={active ? 2.6 : state === 'live' ? 2 : 1.4}
              strokeOpacity={state === 'planned' ? 0.35 : 0.9}
              strokeDasharray={state === 'live' ? '6 6' : state === 'todo' || state === 'planned' ? '3 5' : undefined}
              markerEnd={state === 'live' ? 'url(#arrow)' : undefined}
              className={state === 'live' ? 'pg-flow' : undefined}
            />
          </g>
        );
      })}

      {/* empty MCP sector: invitation to add one */}
      {onAddMcp && !connectors.some((c) => c.category === 'mcp') && (() => {
        const a = (SECTORS.mcp * Math.PI) / 180;
        const x = CX + Math.cos(a) * 186 * 1.55;
        const y = CY + Math.sin(a) * 186;
        return (
          <g transform={`translate(${x}, ${y})`} className="cursor-pointer" onClick={onAddMcp} role="button" tabIndex={0} aria-label="Ajouter un serveur MCP" onKeyDown={(e) => e.key === 'Enter' && onAddMcp()}>
            <line x1={0} y1={-30} x2={(CX - x) * 0.55} y2={(CY - y) * 0.55} stroke="var(--border)" strokeDasharray="3 5" />
            <circle r={26} fill="var(--panel)" stroke="var(--muted)" strokeDasharray="4 4" strokeWidth="1.5" />
            <text textAnchor="middle" dy="6" fontSize="20" fill="var(--muted)">+</text>
            <text textAnchor="middle" y={44} fontSize="12" fontWeight="600" fill="var(--muted)">Ajouter un MCP</text>
            <text textAnchor="middle" y={59} fontSize="10.5" fill="var(--muted)">outils internes, signaux</text>
          </g>
        );
      })()}

      {/* hub */}
      <circle cx={CX} cy={CY} r={96} fill="url(#hubGlow)" />
      <circle cx={CX} cy={CY} r={48} fill="var(--panel)" stroke="var(--brand)" strokeWidth="2" />
      <foreignObject x={CX - 14} y={CY - 26} width="28" height="28">
        <div className="grid size-7 place-items-center rounded-md bg-brand text-brand-fg">
          <Leaf size={15} />
        </div>
      </foreignObject>
      <text x={CX} y={CY + 18} textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--text)">
        Signals
      </text>

      {/* nodes */}
      {nodes.map(({ c, x, y, state }) => {
        const active = hover === c.key || selected === c.key;
        return (
          <g
            key={c.key}
            transform={`translate(${x}, ${y})`}
            className="cursor-pointer"
            onMouseEnter={() => setHover(c.key)}
            onMouseLeave={() => setHover(null)}
            onClick={() => onSelect(c.key)}
            role="button"
            tabIndex={0}
            aria-label={`${c.label} — ${STATE_META[state].label}`}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelect(c.key)}
          >
            <circle r={active ? 31 : 28} fill="var(--panel)" stroke={STATE_META[state].color} strokeWidth={active ? 3 : 2} strokeOpacity={state === 'planned' ? 0.5 : 1} />
            <text textAnchor="middle" dy="4.5" fontSize="13" fontWeight="700" fill={state === 'planned' ? 'var(--muted)' : 'var(--text)'}>
              {c.kind === 'mcp' ? 'MCP' : initials(c.label)}
            </text>
            <circle cx={20} cy={-20} r={6} fill={STATE_META[state].color} stroke="var(--panel)" strokeWidth="2" />
            <text textAnchor="middle" y={46} fontSize="12" fontWeight="600" fill="var(--text)" opacity={state === 'planned' ? 0.6 : 1}>
              {c.label}
            </text>
            <text textAnchor="middle" y={61} fontSize="10.5" fill="var(--muted)">
              {state === 'live' && c.lastSuccessAt ? `synchro ${fmtAgo(c.lastSuccessAt)}` : STATE_META[state].label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function StateLegend({ className }: { className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted', className)}>
      {(Object.keys(STATE_META) as ConnectorState[]).map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full" style={{ background: STATE_META[s].color }} /> {STATE_META[s].label}
        </span>
      ))}
      <span className="flex items-center gap-1.5">→ flux en lecture seule vers l’outil</span>
    </div>
  );
}
