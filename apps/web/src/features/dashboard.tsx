import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, CalendarCheck, CheckCircle2, ChevronRight, Flame, PhoneCall, Radio, Send, Snowflake, SunMedium, UserCheck, Zap } from 'lucide-react';
import { useState } from 'react';
import { Card, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { MeetingsCard } from '@/features/meetings';
import { api } from '@/lib/api';
import type { Dashboard as DashboardData, Temperature } from '@/lib/types';
import { cn, fmtAgo, pct } from '@/lib/utils';

const TEMP_COLOR: Record<Temperature, string> = { hot: 'var(--hot)', warm: 'var(--warm)', cold: 'var(--cold)' };

/** Same zones as the default temperature matrix (CLAUDE.md §7.4), for the background of the density grid. */
const zoneOf = (fitBin: number, intentBin: number): Temperature => {
  const fit = fitBin * 10 + 5;
  const intent = intentBin * 10 + 5;
  if (intent >= 50 && fit >= 40) return 'hot';
  if ((intent >= 20 && fit >= 30) || intent >= 50) return 'warm';
  return 'cold';
};

function Kpi({ label, value, icon, tone, to, search }: { label: string; value: number | string; icon: React.ReactNode; tone?: string; to?: string; search?: Record<string, string> }) {
  const body = (
    <div className="flex items-center justify-between rounded-lg border border-border bg-panel px-4 py-3 transition-colors hover:border-brand/40">
      <div>
        <p className="text-xs text-muted">{label}</p>
        <p className="tabular mt-0.5 text-xl font-semibold" style={tone ? { color: tone } : undefined}>
          {typeof value === 'number' ? value.toLocaleString('fr-FR') : value}
        </p>
      </div>
      <div className="text-muted">{icon}</div>
    </div>
  );
  return to ? (
    <Link to={to} search={search as never}>
      {body}
    </Link>
  ) : (
    body
  );
}

/** « Aujourd'hui » — what needs a human now, each tile opens the right screen. */
function TodayTile({ n, label, hint, icon, to, search, tone }: { n: number; label: string; hint: string; icon: React.ReactNode; to: string; search?: Record<string, string>; tone: string }) {
  const active = n > 0;
  return (
    <Link
      to={to}
      search={search as never}
      className={cn(
        'group flex flex-col justify-between gap-2 rounded-lg border p-3 transition-all hover:-translate-y-px hover:shadow-sm',
        active ? 'border-border bg-panel' : 'border-dashed border-border bg-transparent opacity-70',
      )}
    >
      <div className="flex items-center justify-between">
        <span className="grid size-7 place-items-center rounded-md" style={{ background: active ? `color-mix(in srgb, ${tone} 14%, transparent)` : 'var(--panel-2)', color: active ? tone : 'var(--muted)' }}>
          {icon}
        </span>
        <ArrowUpRight size={14} className="text-muted opacity-0 transition-opacity group-hover:opacity-100" />
      </div>
      <div>
        <p className="tabular text-2xl font-semibold leading-none" style={{ color: active ? tone : undefined }}>{n}</p>
        <p className="mt-1 text-[13px] font-medium">{label}</p>
        <p className="text-[11px] text-muted">{hint}</p>
      </div>
    </Link>
  );
}

function DensityMatrix({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  const [hover, setHover] = useState<{ name: string; fit: number; intent: number } | null>(null);
  const W = 520;
  const H = 300;
  const L = 34;
  const B = 26;
  const pw = W - L - 8;
  const ph = H - B - 8;
  const max = Math.max(1, ...d.matrix.bins.map((b) => b.n));
  const byCell = new Map(d.matrix.bins.map((b) => [`${b.f}:${b.i}`, b.n]));
  const x = (fit: number) => L + (fit / 100) * pw;
  const y = (intent: number) => 8 + ph - (Math.max(0, intent) / 100) * ph;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Matrice Fit × Intent : densité des officines et comptes chauds ou tièdes">
        {Array.from({ length: 10 }, (_, f) =>
          Array.from({ length: 10 }, (_, i) => {
            const n = byCell.get(`${f}:${i}`) ?? 0;
            const zone = zoneOf(f, i);
            const op = n ? 0.1 + 0.7 * (Math.log(n + 1) / Math.log(max + 1)) : 0.035;
            return (
              <g key={`${f}-${i}`}>
                <rect x={x(f * 10) + 1} y={y((i + 1) * 10) + 1} width={pw / 10 - 2} height={ph / 10 - 2} rx={3} fill={TEMP_COLOR[zone]} fillOpacity={op}>
                  <title>{`Fit ${f * 10}–${f * 10 + 9} · Intent ${i * 10}–${i * 10 + 9} : ${n} officine(s)`}</title>
                </rect>
                {n > 0 && op > 0.45 && (
                  <text x={x(f * 10 + 5)} y={y(i * 10 + 5) + 3.5} textAnchor="middle" fontSize={9.5} fill="var(--text)" fillOpacity={0.7} pointerEvents="none">
                    {n > 999 ? `${Math.round(n / 100) / 10}k` : n}
                  </text>
                )}
              </g>
            );
          }),
        )}
        {d.matrix.points.map((p) => (
          <circle
            key={p.id}
            cx={x(p.fit)}
            cy={y(p.intent)}
            r={p.temperature === 'hot' ? 3.6 : 2.6}
            fill={TEMP_COLOR[p.temperature]}
            stroke="var(--panel)"
            strokeWidth={1}
            className="cursor-pointer transition-[r] hover:[r:6]"
            onMouseEnter={() => setHover(p)}
            onMouseLeave={() => setHover(null)}
            onClick={() => navigate({ to: '/officines/$id', params: { id: p.id } })}
          >
            <title>{`${p.name} · Fit ${p.fit} · Intent ${p.intent}`}</title>
          </circle>
        ))}
        {[0, 25, 50, 75, 100].map((t) => (
          <g key={t}>
            <text x={x(t)} y={H - 10} textAnchor="middle" fontSize={10} fill="var(--muted)">{t}</text>
            <text x={L - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="var(--muted)">{t}</text>
          </g>
        ))}
        <text x={L + pw / 2} y={H} textAnchor="middle" fontSize={10} fill="var(--muted)">Fit</text>
        <text x={10} y={8 + ph / 2} textAnchor="middle" fontSize={10} fill="var(--muted)" transform={`rotate(-90 10 ${8 + ph / 2})`}>Intent</text>
      </svg>
      <div className="pointer-events-none absolute right-2 top-1 rounded-md bg-panel/90 px-2 py-1 text-[11px] text-muted">
        {hover ? <span className="text-text">{hover.name} · Fit {hover.fit} · Intent {hover.intent}</span> : 'Densité de toutes les officines · points = chauds et tièdes (clic → fiche)'}
      </div>
    </div>
  );
}

export function DashboardPage() {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashboardData>('/api/dashboard'), refetchInterval: 60_000 });
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const firstName = me.name.split(' ')[0];
  const today = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const allClear = d && Object.values(d.today).every((n) => n === 0);

  return (
    <>
      <PageHeader title={`Bonjour ${firstName}`} subtitle={<span className="first-letter:uppercase">{today}{d ? ` · scoring v${d.configVersion}` : ''}</span>} />

      <section aria-label="Aujourd’hui" className="mb-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold">Aujourd’hui</h2>
          {allClear && <span className="flex items-center gap-1 text-xs text-brand"><CheckCircle2 size={13} /> Tout est à jour</span>}
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          {d ? (
            <>
              <TodayTile n={d.today.hotToHandle} label="Leads chauds à traiter" hint="Ni blacklistés, ni déjà dans un envoi" icon={<Flame size={15} />} to="/officines" search={{ temperature: 'hot', suppression: 'none' }} tone="var(--hot)" />
              <TodayTile n={d.today.pendingPushes} label="Envois à valider" hint="Relire, puis valider" icon={<Send size={15} />} to="/envois" tone="var(--brand)" />
              <TodayTile n={d.today.sequenceEnded} label="Fins de relance à rappeler" hint="Simulateur, 14 derniers jours" icon={<PhoneCall size={15} />} to="/signaux" search={{ type: 'simulator_sequence_ended' }} tone="var(--warm)" />
              <TodayTile n={d.today.meetingsToday} label="RDV aujourd’hui" hint="Calendly" icon={<CalendarCheck size={15} />} to="/rendez-vous" tone="var(--cold)" />
              <TodayTile n={d.today.identityPending} label="Rapprochements à revoir" hint="Les signaux attendent" icon={<UserCheck size={15} />} to="/revue" tone="var(--warm)" />
            </>
          ) : (
            Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[112px]" />)
          )}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card
          className="lg:col-span-2"
          title={<span className="flex items-center gap-2"><Flame size={14} className="text-hot" /> Leads chauds à traiter</span>}
          action={<Link to="/officines" search={{ temperature: 'hot', suppression: 'none' } as never} className="text-xs text-brand hover:underline">Tout voir</Link>}
        >
          {!d ? (
            <div className="space-y-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
          ) : d.hotList.length === 0 ? (
            <p className="p-6 text-center text-[13px] text-muted">Aucun lead chaud en attente : ils sont tous traités, blacklistés ou déjà dans un envoi.</p>
          ) : (
            <ul className="divide-y divide-border">
              {d.hotList.map((h) => (
                <li key={h.id}>
                  <Link to="/officines/$id" params={{ id: h.id }} className="flex items-center gap-3 px-4 py-2.5 hover:bg-panel-2">
                    <span className="tabular grid size-9 shrink-0 place-items-center rounded-md bg-hot-soft text-[13px] font-semibold text-hot">{h.total}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{h.name}</span>
                      <span className="block truncate text-[11px] text-muted">{h.city}{h.department ? ` (${h.department})` : ''} · Fit {h.fit} · Intent {h.intent}</span>
                    </span>
                    <span className="hidden min-w-0 max-w-[45%] text-right sm:block">
                      <span className="flex items-center justify-end gap-1 truncate text-[12px]">
                        {h.hardTrigger && <Zap size={12} className="shrink-0 text-hot" aria-label="Déclencheur prioritaire" />}
                        <span className="truncate">{h.topSignalLabel ?? '—'}</span>
                      </span>
                      <span className="block text-[11px] text-muted">{h.topSignalAt ? fmtAgo(h.topSignalAt) : ''}</span>
                    </span>
                    <ChevronRight size={14} className="shrink-0 text-muted" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="grid content-start gap-3">
          {d ? (
            <>
              <Kpi label="Chaudes" value={d.temperatures.hot ?? 0} icon={<Flame size={18} />} tone="var(--hot)" to="/officines" search={{ temperature: 'hot' }} />
              <Kpi label="Tièdes" value={d.temperatures.warm ?? 0} icon={<SunMedium size={18} />} tone="var(--warm)" to="/officines" search={{ temperature: 'warm' }} />
              <Kpi label="Froides" value={d.temperatures.cold ?? 0} icon={<Snowflake size={18} />} tone="var(--cold)" to="/officines" search={{ temperature: 'cold' }} />
              <Kpi label="Nouveaux signaux 24 h / 7 j" value={`${d.newSignals.d1} / ${d.newSignals.d7}`} icon={<Radio size={18} />} to="/signaux" />
            </>
          ) : (
            Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[66px]" />)
          )}
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Matrice Fit × Intent">
          <div className="p-3">{d ? <DensityMatrix d={d} /> : <Skeleton className="h-[300px]" />}</div>
        </Card>

        <Card title="Couverture des données">
          <div className="space-y-3 p-4">
            {d ? (
              [
                ['Titulaire identifié', d.coverage.withTitulaire],
                ['Email valide du titulaire', d.coverage.withValidEmail],
                ['LinkedIn du titulaire', d.coverage.withLinkedin],
              ].map(([label, n]) => (
                <div key={label as string}>
                  <div className="mb-1 flex justify-between text-[13px]">
                    <span>{label}</span>
                    <span className="tabular text-muted">{pct(n as number, d.coverage.orgs)}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-panel-2">
                    <div className="h-full rounded-full bg-brand" style={{ width: pct(n as number, d.coverage.orgs).replace(' ', '') }} />
                  </div>
                </div>
              ))
            ) : (
              <Skeleton className="h-24" />
            )}
            {d && <p className="pt-2 text-xs text-muted">{d.coverage.orgs.toLocaleString('fr-FR')} officines dans le référentiel.</p>}
          </div>
          <div className="border-t border-border p-4">
            <p className="mb-2 text-xs font-medium text-muted">Signaux des 30 derniers jours</p>
            <ul className="space-y-1.5">
              {d?.signalsByType.slice(0, 7).map((s) => {
                const max = d.signalsByType[0]?.n ?? 1;
                return (
                  <li key={s.typeKey} className="text-[12px]">
                    <div className="flex justify-between">
                      <span className="truncate pr-2">{s.label}</span>
                      <span className="tabular text-muted">{s.n}</span>
                    </div>
                    <div className="mt-0.5 h-1 rounded-full bg-panel-2">
                      <div className="h-full rounded-full bg-brand/60" style={{ width: `${(s.n / max) * 100}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2" title="Derniers signaux" action={<Link to="/signaux" className="text-xs text-brand hover:underline">Tout voir</Link>}>
        <ul className="divide-y divide-border">
          {d
            ? d.feed.slice(0, 12).map((f) => (
                <li key={f.id}>
                  <Link to="/officines/$id" params={{ id: f.organizationId }} className="flex items-center gap-3 px-4 py-2 hover:bg-panel-2">
                    <span className="size-1.5 rounded-full bg-brand" />
                    <span className="w-48 truncate font-medium">{f.organizationName}</span>
                    <span className="flex-1 truncate text-muted">{f.label}</span>
                    <span className="hidden text-xs text-muted sm:inline">{f.source}</span>
                    <span className="w-24 text-right text-xs text-muted">{fmtAgo(f.occurredAt)}</span>
                  </Link>
                </li>
              ))
            : Array.from({ length: 6 }, (_, i) => (
                <li key={i} className="px-4 py-2.5">
                  <Skeleton />
                </li>
              ))}
        </ul>
      </Card>
      <MeetingsCard />
      </div>
    </>
  );
}
