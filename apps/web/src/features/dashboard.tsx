import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Flame, Radio, Send, Snowflake, SunMedium } from 'lucide-react';
import { CartesianGrid, ReferenceArea, ResponsiveContainer, Scatter, ScatterChart, Tooltip as RTooltip, XAxis, YAxis, ZAxis } from 'recharts';
import { Card, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { MeetingsCard } from '@/features/meetings';
import { api } from '@/lib/api';
import type { Dashboard as DashboardData, Temperature } from '@/lib/types';
import { fmtAgo, pct } from '@/lib/utils';

const TEMP_COLOR: Record<Temperature, string> = { hot: 'var(--hot)', warm: 'var(--warm)', cold: 'var(--cold)' };

function Kpi({ label, value, icon, tone, to, search }: { label: string; value: number | string; icon: React.ReactNode; tone?: string; to?: string; search?: Record<string, string> }) {
  const body = (
    <div className="flex items-start justify-between rounded-lg border border-border bg-panel p-4 transition-colors hover:border-brand/40">
      <div>
        <p className="text-xs text-muted">{label}</p>
        <p className="tabular mt-1 text-2xl font-semibold" style={tone ? { color: tone } : undefined}>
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

export function DashboardPage() {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashboardData>('/api/dashboard') });
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;

  return (
    <>
      <PageHeader title="Tableau de bord" subtitle={d ? `Configuration de scoring v${d.configVersion} · données de démonstration fictives` : 'Chargement…'} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {d ? (
          <>
            <Kpi label="Chaudes" value={d.temperatures.hot ?? 0} icon={<Flame size={18} />} tone="var(--hot)" to="/officines" search={{ temperature: 'hot' }} />
            <Kpi label="Tièdes" value={d.temperatures.warm ?? 0} icon={<SunMedium size={18} />} tone="var(--warm)" to="/officines" search={{ temperature: 'warm' }} />
            <Kpi label="Froides" value={d.temperatures.cold ?? 0} icon={<Snowflake size={18} />} tone="var(--cold)" to="/officines" search={{ temperature: 'cold' }} />
            <Kpi label="Nouveaux signaux 24 h / 7 j" value={`${d.newSignals.d1} / ${d.newSignals.d7}`} icon={<Radio size={18} />} to="/signaux" />
            <Kpi label="Envois à valider" value={d.pendingPushes} icon={<Send size={18} />} />
          </>
        ) : (
          Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[82px]" />)
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Matrice Fit × Intent" action={<span className="text-xs text-muted">clic → fiche</span>}>
          <div className="h-[340px] p-2">
            {d ? (
              <ResponsiveContainer>
                <ScatterChart margin={{ top: 10, right: 16, bottom: 18, left: 0 }}>
                  <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                  <ReferenceArea x1={40} x2={100} y1={50} y2={100} fill="var(--hot)" fillOpacity={0.06} />
                  <ReferenceArea x1={30} x2={100} y1={20} y2={50} fill="var(--warm)" fillOpacity={0.06} />
                  <XAxis type="number" dataKey="fit" domain={[0, 100]} name="Fit" tick={{ fill: 'var(--muted)', fontSize: 11 }} label={{ value: 'Fit', position: 'insideBottom', offset: -8, fill: 'var(--muted)', fontSize: 11 }} />
                  <YAxis type="number" dataKey="intent" domain={[0, 100]} name="Intent" tick={{ fill: 'var(--muted)', fontSize: 11 }} width={34} />
                  <ZAxis range={[28, 28]} />
                  <RTooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ payload }) => {
                      const p = payload?.[0]?.payload as DashboardData['matrix'][number] | undefined;
                      return p ? (
                        <div className="rounded-md border border-border bg-panel px-2.5 py-1.5 text-xs shadow">
                          <p className="font-medium">{p.name}</p>
                          <p className="text-muted">Fit {p.fit} · Intent {p.intent}</p>
                        </div>
                      ) : null;
                    }}
                  />
                  {(['cold', 'warm', 'hot'] as const).map((t) => (
                    <Scatter
                      key={t}
                      data={d.matrix.filter((m) => m.temperature === t)}
                      fill={TEMP_COLOR[t]}
                      fillOpacity={0.75}
                      className="cursor-pointer"
                      onClick={(p: { payload?: { id: string } }) => p.payload && navigate({ to: '/officines/$id', params: { id: p.payload.id } })}
                    />
                  ))}
                </ScatterChart>
              </ResponsiveContainer>
            ) : (
              <Skeleton className="h-full" />
            )}
          </div>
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
