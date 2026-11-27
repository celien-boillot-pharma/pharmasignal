import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarCheck, CalendarClock, Mail, Phone, RefreshCw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Tabs } from '@/components/primitives';
import { Badge, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Tooltip } from '@/components/ui';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import { fmtAgo, fmtDateTime } from '@/lib/utils';

export interface MeetingRow {
  id: string;
  eventName: string;
  hostName: string | null;
  startTime: string;
  endTime: string | null;
  status: 'active' | 'canceled';
  noShow: boolean;
  rescheduled: boolean;
  inviteeName: string | null;
  inviteeEmail: string | null;
  inviteePhone: string | null;
  pharmacyName: string | null;
  bookedAt: string;
  canceledAt: string | null;
  canceledBy: string | null;
  organization: { id: string; name: string | null; city: string | null; finess: string | null } | null;
  channel: 'inbound_simulateur' | 'inbound_site' | 'outbound' | 'groupement' | 'direct';
  channelLabel: string;
  duringSequence: boolean;
  utm: Record<string, string | null>;
}
interface ConnectorState {
  enabled: boolean;
  lastSuccessAt: string | null;
  lastError?: string | null;
  lastTestOk?: boolean | null;
}

const CHANNEL_TONE: Record<MeetingRow['channel'], 'brand' | 'warm' | 'cold' | 'neutral'> = {
  inbound_simulateur: 'brand',
  inbound_site: 'brand',
  outbound: 'cold',
  groupement: 'warm',
  direct: 'neutral',
};

export function MeetingStatus({ m }: { m: MeetingRow }) {
  if (m.status === 'canceled') return <Badge tone="danger">{m.rescheduled ? 'Reprogrammé' : m.canceledBy === 'host' ? 'Annulé (nous)' : 'Annulé'}</Badge>;
  if (m.noShow) return <Badge tone="warm">Absent</Badge>;
  if (new Date(m.startTime).getTime() > Date.now()) return <Badge tone="brand">À venir</Badge>;
  return <Badge>Passé</Badge>;
}

export function ChannelBadge({ m }: { m: MeetingRow }) {
  const utm = Object.entries(m.utm).map(([k, v]) => `${k}=${v}`).join(' · ');
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Tooltip content={utm || 'Canal déduit des signaux (règles CRM : simulateur ou site = inbound)'}>
        <span>
          <Badge tone={CHANNEL_TONE[m.channel]}>{m.channelLabel}</Badge>
        </span>
      </Tooltip>
      {m.duringSequence && (
        <Tooltip content="RDV pris pendant la séquence de relance Brevo du simulateur">
          <span>
            <Badge tone="warm">pendant la relance</Badge>
          </span>
        </Tooltip>
      )}
    </span>
  );
}

function Who({ m }: { m: MeetingRow }) {
  return (
    <div className="min-w-0">
      {m.organization ? (
        <OrgLink id={m.organization.id} name={m.organization.name ?? m.pharmacyName ?? 'Officine'} />
      ) : (
        <span className="font-medium">{m.pharmacyName ?? '—'}</span>
      )}
      <span className="block truncate text-[11px] text-muted">
        {m.organization?.city ?? (m.organization ? '' : 'Non rattaché — ')}
        {!m.organization && (
          <Link to="/revue" className="text-brand hover:underline">
            revue d’identité
          </Link>
        )}
      </span>
    </div>
  );
}

type View = 'recent' | 'upcoming' | 'past';

export function MeetingsPage() {
  const [view, setView] = useState<View>('recent');
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const res = useQuery({
    queryKey: ['meetings', view, status, debounced],
    queryFn: () => api<{ items: MeetingRow[]; connector: ConnectorState | null; refreshedAt: string }>('/api/meetings', { query: { view, status, q: debounced || undefined } }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const conn = res.data?.connector;

  return (
    <>
      <PageHeader
        title="Rendez-vous"
        subtitle="Qui a pris quel RDV, en quasi temps réel (Calendly relu toutes les 5 minutes, en quelques secondes avec le webhook en production). Lecture seule."
        actions={
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <RefreshCw size={12} className={res.isFetching ? 'animate-spin' : ''} />
            {conn?.enabled ? `Calendly synchronisé ${fmtAgo(conn.lastSuccessAt)}` : 'Calendly pas encore activé'}
          </span>
        }
      />
      {conn && !conn.enabled && (
        <Card className="mb-4">
          <div className="flex items-start gap-3 p-4 text-[13px]">
            <CalendarClock size={18} className="mt-0.5 text-brand" />
            <div>
              <p className="font-medium">Calendly n’est pas encore branché.</p>
              <p className="text-muted">
                Collez un Personal Access Token (lecture seule) dans{' '}
                <Link to="/connecteurs" className="text-brand hover:underline">
                  Connecteurs → Calendly
                </Link>
                , testez la connexion, puis activez la synchronisation toutes les 5 minutes.
              </p>
            </div>
          </div>
        </Card>
      )}
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 pt-2">
          <Tabs<View>
            value={view}
            onChange={setView}
            className="border-b-0"
            tabs={[
              { value: 'recent', label: 'Derniers pris' },
              { value: 'upcoming', label: 'À venir' },
              { value: 'past', label: 'Passés' },
            ]}
          />
          <div className="ml-auto flex flex-wrap gap-2 pb-2">
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Officine, personne, email, ville…" className="w-64 pl-7" aria-label="Rechercher" />
            </div>
            <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Statut">
              <option value="all">Tous statuts</option>
              <option value="active">Confirmés</option>
              <option value="canceled">Annulés</option>
              <option value="no_show">Absents</option>
            </Select>
          </div>
        </div>
        {res.error ? (
          <ErrorState error={res.error} />
        ) : !res.data ? (
          <div className="space-y-2 p-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : res.data.items.length === 0 ? (
          <EmptyState title="Aucun rendez-vous" icon={<CalendarCheck size={20} />}>
            {conn?.enabled ? 'Aucun RDV ne correspond à ces filtres.' : 'Les RDV apparaîtront ici dès que Calendly sera synchronisé.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Pris</th>
                  <th className="px-4 py-2 font-medium">Officine</th>
                  <th className="px-4 py-2 font-medium">Personne</th>
                  <th className="px-4 py-2 font-medium">RDV</th>
                  <th className="px-4 py-2 font-medium">Canal</th>
                  <th className="px-4 py-2 font-medium">Statut</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {res.data.items.map((m) => (
                  <tr key={m.id} className="align-top hover:bg-panel-2">
                    <td className="whitespace-nowrap px-4 py-2">
                      {fmtAgo(m.bookedAt)}
                      <span className="block text-[11px] text-muted">{fmtDateTime(m.bookedAt)}</span>
                    </td>
                    <td className="max-w-[16rem] px-4 py-2">
                      <Who m={m} />
                    </td>
                    <td className="px-4 py-2">
                      <span className="font-medium">{m.inviteeName ?? '—'}</span>
                      <span className="mt-0.5 flex flex-col gap-0.5 text-[11px] text-muted">
                        {m.inviteeEmail && (
                          <span className="inline-flex items-center gap-1">
                            <Mail size={10} /> {m.inviteeEmail}
                          </span>
                        )}
                        {m.inviteePhone && (
                          <span className="inline-flex items-center gap-1">
                            <Phone size={10} /> {m.inviteePhone}
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <span className="font-medium">{fmtDateTime(m.startTime)}</span>
                      <span className="block text-[11px] text-muted">
                        {m.eventName}
                        {m.hostName ? ` · ${m.hostName}` : ''}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <ChannelBadge m={m} />
                    </td>
                    <td className="px-4 py-2">
                      <MeetingStatus m={m} />
                      {m.canceledAt && <span className="block text-[11px] text-muted">{fmtAgo(m.canceledAt)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

/** Dashboard card: latest bookings + counters, refreshed every 30 s. */
export function MeetingsCard() {
  const q = useQuery({
    queryKey: ['meetings-summary'],
    queryFn: () =>
      api<{ counts: { booked24h: number; booked7d: number; upcoming7d: number; canceled7d: number; noShow30d: number; unmatched: number }; latest: MeetingRow[]; connector: ConnectorState | null }>('/api/meetings/summary'),
    refetchInterval: 30_000,
  });
  const c = q.data?.counts;
  return (
    <Card
      title="Derniers rendez-vous"
      action={
        <Link to="/rendez-vous" className="text-xs text-brand hover:underline">
          Tout voir
        </Link>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} />
      ) : !q.data ? (
        <div className="space-y-2 p-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-8" />)}</div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-px border-b border-border bg-border text-center">
            {[
              ['Pris 24 h', c?.booked24h],
              ['Pris 7 j', c?.booked7d],
              ['À venir 7 j', c?.upcoming7d],
            ].map(([label, v]) => (
              <div key={label as string} className="bg-panel px-2 py-2">
                <div className="text-lg font-semibold tabular-nums">{v ?? 0}</div>
                <div className="text-[11px] text-muted">{label}</div>
              </div>
            ))}
          </div>
          {q.data.latest.length === 0 ? (
            <p className="p-4 text-[13px] text-muted">{q.data.connector?.enabled ? 'Aucun RDV récent.' : 'Branchez Calendly dans Connecteurs pour voir les RDV ici.'}</p>
          ) : (
            <ul className="divide-y divide-border text-[13px]">
              {q.data.latest.map((m) => (
                <li key={m.id} className="flex items-start justify-between gap-3 px-4 py-2">
                  <div className="min-w-0">
                    <Who m={m} />
                    <span className="text-[11px] text-muted">
                      {m.inviteeName ?? m.inviteeEmail} · RDV le {fmtDateTime(m.startTime)}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="text-[11px] text-muted">{fmtAgo(m.bookedAt)}</span>
                    <ChannelBadge m={m} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {(c?.canceled7d || c?.noShow30d || c?.unmatched) ? (
            <p className="border-t border-border px-4 py-2 text-[11px] text-muted">
              {c.canceled7d} annulé(s) sur 7 j · {c.noShow30d} absent(s) sur 30 j{c.unmatched ? ` · ${c.unmatched} non rattaché(s)` : ''}
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}
