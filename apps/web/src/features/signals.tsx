import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ExternalLink, Radio } from 'lucide-react';
import { useState } from 'react';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, Select, Skeleton } from '@/components/ui';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import type { Page, SignalRow } from '@/lib/types';
import { fmtAgo, fmtDate } from '@/lib/utils';

type SignalsResponse = Page<SignalRow> & { sources: string[]; types: Array<{ key: string; label: string }> };

export function SignalsPage() {
  // Deep links from the dashboard (e.g. ?type=simulator_sequence_ended).
  const [type, setType] = useState(() => new URLSearchParams(window.location.search).get('type') ?? '');
  const [source, setSource] = useState('');
  const [review, setReview] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const q = useQuery({
    queryKey: ['signals', type, source, review, page],
    queryFn: () => api<SignalsResponse>('/api/signals', { query: { type, source, review, page, pageSize } }),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader title="Signaux" subtitle="Flux de tous les signaux détectés, avec leur preuve. Les signaux à faible confiance passent en revue avant de compter dans le score." />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-border p-3">
          <Select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} aria-label="Type de signal">
            <option value="">Tous les types</option>
            {q.data?.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </Select>
          <Select value={source} onChange={(e) => { setSource(e.target.value); setPage(1); }} aria-label="Source">
            <option value="">Toutes les sources</option>
            {q.data?.sources.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Select value={review} onChange={(e) => { setReview(e.target.value); setPage(1); }} aria-label="Revue">
            <option value="">Tous statuts</option>
            <option value="pending">En attente de revue</option>
            <option value="auto">Validés automatiquement</option>
            <option value="accepted">Acceptés</option>
            <option value="rejected">Rejetés</option>
          </Select>
        </div>
        {q.error ? (
          <ErrorState error={q.error} />
        ) : !q.data ? (
          <div className="space-y-2 p-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : q.data.rows.length === 0 ? (
          <EmptyState title="Aucun signal" icon={<Radio size={20} />}>Aucun signal ne correspond à ces filtres.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">Signal</th>
                  <th className="px-4 py-2 font-medium">Officine</th>
                  <th className="px-4 py-2 font-medium">Preuve</th>
                  <th className="px-4 py-2 font-medium">Source</th>
                  <th className="px-4 py-2 font-medium">Confiance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {q.data.rows.map((s) => (
                  <tr key={s.id} className="hover:bg-panel-2">
                    <td className="whitespace-nowrap px-4 py-2">
                      {fmtDate(s.occurredAt)}
                      <span className="block text-[11px] text-muted">{fmtAgo(s.occurredAt)}</span>
                    </td>
                    <td className="px-4 py-2 font-medium">{s.label}</td>
                    <td className="px-4 py-2">
                      {s.organizationId && <OrgLink id={s.organizationId} name={s.organizationName ?? ''} />}
                      <span className="block text-[11px] text-muted">{s.city} ({s.department})</span>
                    </td>
                    <td className="max-w-sm px-4 py-2 text-muted">
                      <span className="line-clamp-2">{s.evidence.excerpt}</span>
                      {s.evidence.url && (
                        <a href={s.evidence.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-brand hover:underline">
                          lien <ExternalLink size={10} />
                        </a>
                      )}
                    </td>
                    <td className="px-4 py-2"><Badge>{s.source}</Badge></td>
                    <td className="px-4 py-2">
                      <Badge tone={s.confidence >= 0.9 ? 'brand' : 'warm'}>{Math.round(s.confidence * 100)} %</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.data && <Pagination page={page} pageSize={pageSize} total={q.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
