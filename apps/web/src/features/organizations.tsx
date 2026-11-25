import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type RowSelectionState } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Ban, Building2, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { Badge, Button, Card, Dialog, EMAIL_STATUS, EmptyState, ErrorState, Input, Label, Meter, PageHeader, Pagination, Select, Skeleton, TemperatureBadge, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { api } from '@/lib/api';
import type { OrgRow, Page, SuppressionList } from '@/lib/types';
import { cn, fmtAgo } from '@/lib/utils';

export const orgSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  temperature: z.enum(['hot', 'warm', 'cold']).optional().catch(undefined),
  department: z.string().optional().catch(undefined),
  suppression: z.enum(['any', 'none', 'only']).optional().catch(undefined),
  sort: z.enum(['total', 'fit', 'intent', 'name', 'city', 'department', 'signal_at']).optional().catch(undefined),
  order: z.enum(['asc', 'desc']).optional().catch(undefined),
  page: z.number().int().min(1).optional().catch(undefined),
});
export type OrgSearch = z.infer<typeof orgSearchSchema>;

const SUPPRESSION_SHORT: Record<string, string> = {
  clients_actifs: 'Client',
  ex_clients: 'Ex-client',
  optout: 'Désinscrit',
  pas_interesse: 'Pas intéressé',
  en_sequence: 'En séquence',
  rdv_planifie: 'RDV',
  en_cours_commercial: 'En cours',
  inbound_actif: 'Inbound',
  bounce: 'Bounce',
  procedure_collective: 'Procédure',
  pharmacall: 'Pharmacall',
  manuel: 'Manuel',
};

export function OrganizationsPage({ search }: { search: OrgSearch }) {
  const navigate = useNavigate();
  const { can } = useAuth();
  const [qInput, setQInput] = useState(search.q ?? '');
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [blacklistOpen, setBlacklistOpen] = useState(false);
  const page = search.page ?? 1;
  const sort = search.sort ?? 'total';
  const order = search.order ?? 'desc';
  const pageSize = 100;

  const setSearch = (patch: Partial<OrgSearch>) =>
    navigate({ to: '/officines', search: (prev: OrgSearch) => ({ ...prev, page: undefined, ...patch }) as never, replace: true });

  useEffect(() => {
    const t = setTimeout(() => {
      if ((search.q ?? '') !== qInput) setSearch({ q: qInput || undefined });
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput]);

  const query = useQuery({
    queryKey: ['organizations', { ...search, page, sort, order }],
    queryFn: () =>
      api<Page<OrgRow>>('/api/organizations', {
        query: { q: search.q, temperature: search.temperature, department: search.department, suppression: search.suppression, sort, order, page, pageSize },
      }),
    placeholderData: keepPreviousData,
  });

  const toggleSort = (key: NonNullable<OrgSearch['sort']>) =>
    setSearch({ sort: key, order: sort === key && order === 'desc' ? 'asc' : 'desc' });

  const SortHead = ({ k, children, className }: { k: NonNullable<OrgSearch['sort']>; children: React.ReactNode; className?: string }) => (
    <button onClick={() => toggleSort(k)} className={cn('inline-flex items-center gap-1 hover:text-text', sort === k && 'text-text', className)}>
      {children}
      {sort === k && (order === 'desc' ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
    </button>
  );

  const columns = useMemo<ColumnDef<OrgRow>[]>(
    () => [
      {
        id: 'select',
        size: 32,
        header: ({ table }) => (
          <input type="checkbox" aria-label="Tout sélectionner" checked={table.getIsAllRowsSelected()} onChange={table.getToggleAllRowsSelectedHandler()} />
        ),
        cell: ({ row }) => <input type="checkbox" aria-label="Sélectionner" checked={row.getIsSelected()} onClick={(e) => e.stopPropagation()} onChange={row.getToggleSelectedHandler()} />,
      },
      {
        id: 'name',
        size: 260,
        header: () => <SortHead k="name">Officine</SortHead>,
        cell: ({ row: { original: o } }) => (
          <div className="min-w-0">
            <p className="truncate font-medium">{o.name}</p>
            <p className="truncate text-[11px] text-muted">FINESS {o.finessEt ?? '—'}{o.groupement ? ` · ${o.groupement}` : ''}</p>
          </div>
        ),
      },
      {
        id: 'temperature',
        size: 96,
        header: () => <SortHead k="total">Score</SortHead>,
        cell: ({ row: { original: o } }) => (
          <div className="flex items-center gap-2">
            <span className="tabular w-6 text-right font-semibold">{o.total ?? '—'}</span>
            <TemperatureBadge value={o.temperature} />
          </div>
        ),
      },
      { id: 'fit', size: 100, header: () => <SortHead k="fit">Fit</SortHead>, cell: ({ row }) => <Meter value={row.original.fit} /> },
      { id: 'intent', size: 100, header: () => <SortHead k="intent">Intent</SortHead>, cell: ({ row }) => <Meter value={row.original.intent} color="var(--hot)" /> },
      {
        id: 'signal',
        size: 230,
        header: () => <SortHead k="signal_at">Signal principal</SortHead>,
        cell: ({ row: { original: o } }) =>
          o.topSignalLabel ? (
            <div className="flex min-w-0 items-center gap-1.5">
              {o.hardTriggerCount > 0 && (
                <Tooltip content="Déclencheur prioritaire actif">
                  <Zap size={12} className="shrink-0 text-hot" />
                </Tooltip>
              )}
              <span className="truncate">{o.topSignalLabel}</span>
              <span className="shrink-0 text-[11px] text-muted">{fmtAgo(o.topSignalAt)}</span>
            </div>
          ) : (
            <span className="text-muted">—</span>
          ),
      },
      {
        id: 'city',
        size: 150,
        header: () => <SortHead k="city">Ville</SortHead>,
        cell: ({ row: { original: o } }) => (
          <span className="truncate">
            {o.city} <span className="text-muted">({o.department})</span>
          </span>
        ),
      },
      {
        id: 'titulaire',
        size: 170,
        header: 'Titulaire',
        cell: ({ row: { original: o } }) =>
          o.titulaire ? (
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{o.titulaire.name}</span>
              <Badge tone={EMAIL_STATUS[o.titulaire.emailStatus]?.tone}>{EMAIL_STATUS[o.titulaire.emailStatus]?.label}</Badge>
            </div>
          ) : (
            <span className="text-muted">—</span>
          ),
      },
      {
        id: 'suppressions',
        size: 150,
        header: 'Blacklists',
        cell: ({ row: { original: o } }) => (
          <div className="flex flex-wrap gap-1">
            {o.suppressions.map((s) => (
              <Badge key={s} tone="danger">
                {SUPPRESSION_SHORT[s] ?? s}
              </Badge>
            ))}
          </div>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sort, order],
  );

  const table = useReactTable({
    data: query.data?.rows ?? [],
    columns,
    getRowId: (r) => r.id,
    state: { rowSelection: selection },
    onRowSelectionChange: setSelection,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = table.getRowModel().rows;
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scrollRef.current, estimateSize: () => 44, overscan: 12 });
  const selectedIds = Object.keys(selection).filter((k) => selection[k]);
  const gridTemplate = table.getVisibleLeafColumns().map((c) => `${c.getSize()}px`).join(' ');

  return (
    <>
      <PageHeader
        title="Officines"
        subtitle={query.data ? `${query.data.total.toLocaleString('fr-FR')} officines correspondent aux filtres` : 'Chargement…'}
        actions={
          selectedIds.length > 0 &&
          can('admin', 'growth') && (
            <Button onClick={() => setBlacklistOpen(true)}>
              <Ban size={14} /> Blacklister ({selectedIds.length})
            </Button>
          )
        }
      />

      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <Input className="w-64" placeholder="Nom, ville, FINESS, SIRET…" value={qInput} onChange={(e) => setQInput(e.target.value)} aria-label="Rechercher" />
          <Select value={search.temperature ?? ''} onChange={(e) => setSearch({ temperature: (e.target.value || undefined) as OrgSearch['temperature'] })} aria-label="Température">
            <option value="">Toutes températures</option>
            <option value="hot">🔥 Chaudes</option>
            <option value="warm">🌤 Tièdes</option>
            <option value="cold">❄️ Froides</option>
          </Select>
          <Input className="w-24" placeholder="Dépt." value={search.department ?? ''} maxLength={3} onChange={(e) => setSearch({ department: e.target.value.toUpperCase() || undefined })} aria-label="Département" />
          <Select value={search.suppression ?? 'any'} onChange={(e) => setSearch({ suppression: e.target.value as OrgSearch['suppression'] })} aria-label="Blacklists">
            <option value="any">Blacklistées ou non</option>
            <option value="none">Contactables (hors blacklist)</option>
            <option value="only">Blacklistées uniquement</option>
          </Select>
          {(search.q || search.temperature || search.department || search.suppression) && (
            <Button variant="ghost" size="sm" onClick={() => { setQInput(''); navigate({ to: '/officines', search: {} }); }}>
              Réinitialiser
            </Button>
          )}
        </div>

        {query.error ? (
          <ErrorState error={query.error} />
        ) : (
          <div ref={scrollRef} className="relative max-h-[calc(100vh-250px)] overflow-auto">
            <div style={{ minWidth: table.getTotalSize() }}>
              <div className="sticky top-0 z-10 grid border-b border-border bg-panel-2 text-[11px] font-medium uppercase tracking-wide text-muted" style={{ gridTemplateColumns: gridTemplate }}>
                {table.getHeaderGroups()[0]?.headers.map((h) => (
                  <div key={h.id} className="flex h-9 items-center px-3">
                    {flexRender(h.column.columnDef.header, h.getContext())}
                  </div>
                ))}
              </div>
              {query.isLoading ? (
                <div className="space-y-2 p-3">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-8" />)}</div>
              ) : rows.length === 0 ? (
                <EmptyState title="Aucune officine" icon={<Building2 size={20} />}>
                  Aucune officine ne correspond à ces filtres.
                </EmptyState>
              ) : (
                <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
                  {virtualizer.getVirtualItems().map((vi) => {
                    const row = rows[vi.index];
                    if (!row) return null;
                    return (
                      <div
                        key={row.id}
                        role="link"
                        tabIndex={0}
                        onClick={() => navigate({ to: '/officines/$id', params: { id: row.original.id } })}
                        onKeyDown={(e) => e.key === 'Enter' && navigate({ to: '/officines/$id', params: { id: row.original.id } })}
                        className={cn('absolute inset-x-0 grid cursor-pointer items-center border-b border-border text-[13px] hover:bg-panel-2', row.getIsSelected() && 'bg-brand-soft/50', row.original.status === 'closed' && 'opacity-50')}
                        style={{ top: vi.start, height: vi.size, gridTemplateColumns: gridTemplate }}
                      >
                        {row.getVisibleCells().map((cell) => (
                          <div key={cell.id} className="min-w-0 overflow-hidden px-3">
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
        {query.data && <Pagination page={page} pageSize={pageSize} total={query.data.total} onPage={(p) => setSearch({ page: p })} />}
      </Card>

      <BulkBlacklistDialog open={blacklistOpen} onOpenChange={setBlacklistOpen} ids={selectedIds} onDone={() => setSelection({})} />
    </>
  );
}

export function BulkBlacklistDialog({ open, onOpenChange, ids, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; ids: string[]; onDone?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const lists = useQuery({ queryKey: ['suppression-lists'], queryFn: () => api<SuppressionList[]>('/api/suppression/lists'), enabled: open });
  const [listKey, setListKey] = useState('manuel');
  const [reason, setReason] = useState('');
  const [ttl, setTtl] = useState('');
  const m = useMutation({
    mutationFn: async () => {
      for (const organizationId of ids) {
        await api('/api/suppression/entries', { method: 'POST', body: { organizationId, listKey, reason, ttlDays: ttl ? Number(ttl) : null } });
      }
    },
    onSuccess: () => {
      toast(`${ids.length} officine(s) ajoutée(s) à la blacklist.`);
      qc.invalidateQueries();
      onOpenChange(false);
      setReason('');
      onDone?.();
    },
    onError: (e) => toast(e.message, 'error'),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Ajouter à une blacklist"
      description={`${ids.length} officine(s). Elles restent scorées mais sont exclues des listes et des envois.`}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Annuler</Button>
          <Button variant="primary" disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>
            Confirmer
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <Label>Blacklist</Label>
          <Select className="w-full" value={listKey} onChange={(e) => setListKey(e.target.value)}>
            {lists.data?.filter((l) => l.scope === 'org').map((l) => (
              <option key={l.key} value={l.key}>{l.label}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label>Raison (obligatoire)</Label>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. demandé par le commercial suite à un appel" />
        </div>
        <div>
          <Label>Durée en jours (vide = durée par défaut de la liste)</Label>
          <Input type="number" min={1} value={ttl} onChange={(e) => setTtl(e.target.value)} />
        </div>
      </div>
    </Dialog>
  );
}

export const OrgLink = ({ id, name }: { id: string; name: string }) => (
  <Link to="/officines/$id" params={{ id }} className="font-medium hover:text-brand hover:underline">
    {name}
  </Link>
);
