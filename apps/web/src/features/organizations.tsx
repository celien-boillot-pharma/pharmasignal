import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef, type RowSelectionState, type VisibilityState } from '@tanstack/react-table';
import { Menu, MenuCheckbox, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/components/primitives';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowUp, Ban, Bookmark, Building2, Columns3, Download, Handshake, Trash2, Zap } from 'lucide-react';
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
  customer: z.enum(['prospect', 'client', 'ex_client']).optional().catch(undefined),
  data: z.enum(['real', 'demo']).optional().catch(undefined),
  hardTrigger: z.boolean().optional().catch(undefined),
  nearby: z.number().int().min(1).max(50).optional().catch(undefined),
  sort: z.enum(['total', 'fit', 'intent', 'name', 'city', 'department', 'signal_at', 'nearby_partners']).optional().catch(undefined),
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
  sequence_simulateur: 'Relance simu',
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
  const [visibility, setVisibility] = useState<VisibilityState>(() => readJson('pg-org-columns', {}));
  const [views, setViews] = useState<SavedView[]>(() => readJson('pg-org-views', []));
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const updateVisibility = (v: VisibilityState) => {
    setVisibility(v);
    writeJson('pg-org-columns', v);
  };
  const saveViews = (v: SavedView[]) => {
    setViews(v);
    writeJson('pg-org-views', v);
  };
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
        query: { q: search.q, temperature: search.temperature, department: search.department, suppression: search.suppression, customer: search.customer, data: search.data, hardTrigger: search.hardTrigger, nearby: search.nearby, sort, order, page, pageSize },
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
            <p className="flex items-center gap-1.5 truncate font-medium">{o.name}{o.isDemo && <Badge className="shrink-0 px-1 py-0 text-[10px]">démo</Badge>}</p>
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
        id: 'partners',
        size: 120,
        header: () => <SortHead k="nearby_partners">Partenaires proches</SortHead>,
        cell: ({ row: { original: o } }) =>
          o.nearbyPartners ? (
            <span className="inline-flex items-center gap-1.5">
              <Handshake size={13} className="text-brand" />
              <span className="tabular font-medium">{o.nearbyPartners}</span>
              {o.nearestPartnerKm !== null && <span className="text-[11px] text-muted">· {Math.max(1, Math.round(o.nearestPartnerKm))} km</span>}
            </span>
          ) : (
            <span className="text-muted">—</span>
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
    state: { rowSelection: selection, columnVisibility: visibility },
    onRowSelectionChange: setSelection,
    onColumnVisibilityChange: (u) => updateVisibility(typeof u === 'function' ? u(visibility) : u),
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
          <Input className="w-full sm:w-64" placeholder="Nom, ville, FINESS, SIRET…" value={qInput} onChange={(e) => setQInput(e.target.value)} aria-label="Rechercher" />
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
          <Select value={search.customer ?? ''} onChange={(e) => setSearch({ customer: (e.target.value || undefined) as OrgSearch['customer'] })} aria-label="Statut client">
            <option value="">Tous statuts</option>
            <option value="prospect">Prospects</option>
            <option value="client">Clients</option>
            <option value="ex_client">Ex-clients</option>
          </Select>
          <Select value={search.data ?? ''} onChange={(e) => setSearch({ data: (e.target.value || undefined) as OrgSearch['data'] })} aria-label="Origine des données">
            <option value="">Réelles + démo</option>
            <option value="real">Données réelles</option>
            <option value="demo">Démo uniquement</option>
          </Select>
          <button
            onClick={() => setSearch({ hardTrigger: search.hardTrigger ? undefined : true })}
            aria-pressed={!!search.hardTrigger}
            className={cn('flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px]', search.hardTrigger ? 'border-hot bg-hot-soft text-hot' : 'border-border text-muted hover:text-text')}
          >
            <Zap size={13} /> Déclencheur actif
          </button>
          <button
            onClick={() => setSearch({ nearby: search.nearby ? undefined : 1 })}
            aria-pressed={!!search.nearby}
            className={cn('flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px]', search.nearby ? 'border-brand bg-brand-soft text-brand' : 'border-border text-muted hover:text-text')}
          >
            <Handshake size={13} /> Partenaire à proximité
          </button>
          {(search.q || search.temperature || search.department || search.suppression || search.customer || search.data || search.hardTrigger || search.nearby) && (
            <Button variant="ghost" size="sm" onClick={() => { setQInput(''); navigate({ to: '/officines', search: {} }); }}>
              Réinitialiser
            </Button>
          )}
          <div className="ml-auto flex items-center gap-1">
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" variant="ghost"><Bookmark size={13} /> Vues</Button>
              </MenuTrigger>
              <MenuContent className="w-64">
                <MenuLabel>Vues enregistrées</MenuLabel>
                {views.length === 0 && <p className="px-2 py-1.5 text-xs text-muted">Aucune vue. Enregistrez les filtres actuels.</p>}
                {views.map((v) => (
                  <div key={v.name} className="flex items-center">
                    <div className="flex-1"><MenuItem onSelect={() => { setQInput(v.search.q ?? ''); navigate({ to: '/officines', search: v.search }); }}>{v.name}</MenuItem></div>
                    <button onClick={() => saveViews(views.filter((x) => x.name !== v.name))} className="mr-1 grid size-6 place-items-center rounded text-muted hover:text-danger" aria-label={`Supprimer la vue ${v.name}`}><Trash2 size={12} /></button>
                  </div>
                ))}
                <MenuSeparator />
                <MenuItem onSelect={() => setSaveViewOpen(true)}><Bookmark size={13} /> Enregistrer la vue actuelle…</MenuItem>
              </MenuContent>
            </Menu>
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" variant="ghost"><Columns3 size={13} /> Colonnes</Button>
              </MenuTrigger>
              <MenuContent>
                <MenuLabel>Colonnes affichées</MenuLabel>
                {table.getAllLeafColumns().filter((c) => !['select', 'name'].includes(c.id)).map((c) => (
                  <MenuCheckbox key={c.id} checked={c.getIsVisible()} onChange={(v) => c.toggleVisibility(v)}>{COLUMN_LABELS[c.id] ?? c.id}</MenuCheckbox>
                ))}
              </MenuContent>
            </Menu>
            {can('admin', 'growth') && (
              <Button size="sm" variant="ghost" onClick={() => exportCsv(search, sort, order)}><Download size={13} /> Export CSV</Button>
            )}
          </div>
        </div>

        {!query.error && (
          <div className="flex items-center gap-2 border-b border-border px-3 py-2 md:hidden">
            <Select
              className="flex-1"
              value={`${sort}:${order}`}
              aria-label="Trier par"
              onChange={(e) => {
                const [s, o] = e.target.value.split(':') as [NonNullable<OrgSearch['sort']>, 'asc' | 'desc'];
                setSearch({ sort: s, order: o });
              }}
            >
              <option value="total:desc">Score le plus haut</option>
              <option value="intent:desc">Intent le plus haut</option>
              <option value="fit:desc">Fit le plus haut</option>
              <option value="signal_at:desc">Signal le plus récent</option>
              <option value="name:asc">Nom (A → Z)</option>
              <option value="city:asc">Ville (A → Z)</option>
              <option value="nearby_partners:desc">Partenaires proches</option>
            </Select>
          </div>
        )}
        {query.error ? (
          <ErrorState error={query.error} />
        ) : (
          <>
          <MobileOrgList rows={query.data?.rows} loading={query.isLoading} />
          <div ref={scrollRef} className="relative hidden max-h-[calc(100vh-250px)] overflow-auto md:block">
            <div style={{ minWidth: table.getTotalSize() }}>
              <div className="sticky top-0 z-10 grid border-b border-border bg-panel-2 text-[12px] font-medium text-muted" style={{ gridTemplateColumns: gridTemplate }}>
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
          </>
        )}
        {query.data && <Pagination page={page} pageSize={pageSize} total={query.data.total} onPage={(p) => setSearch({ page: p })} />}
      </Card>

      <BulkBlacklistDialog open={blacklistOpen} onOpenChange={setBlacklistOpen} ids={selectedIds} onDone={() => setSelection({})} />
      <Dialog
        open={saveViewOpen}
        onOpenChange={setSaveViewOpen}
        title="Enregistrer la vue"
        description="Les filtres et le tri actuels seront mémorisés dans ce navigateur."
        footer={
          <>
            <Button variant="ghost" onClick={() => setSaveViewOpen(false)}>Annuler</Button>
            <Button variant="primary" disabled={!viewName.trim()} onClick={() => { saveViews([...views.filter((v) => v.name !== viewName.trim()), { name: viewName.trim(), search: { ...search, page: undefined } }]); setViewName(''); setSaveViewOpen(false); }}>Enregistrer</Button>
          </>
        }
      >
        <Label>Nom de la vue</Label>
        <Input value={viewName} onChange={(e) => setViewName(e.target.value)} placeholder="Ex. Chaudes Rhône hors clients" autoFocus />
      </Dialog>
    </>
  );
}

/** Phone layout: one card per pharmacy instead of a 1 500 px wide table (no horizontal scroll). */
function MobileOrgList({ rows, loading }: { rows: OrgRow[] | undefined; loading: boolean }) {
  if (loading) return <div className="space-y-2 p-3 md:hidden">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>;
  if (!rows?.length)
    return (
      <div className="md:hidden">
        <EmptyState title="Aucune officine" icon={<Building2 size={20} />}>Aucune officine ne correspond à ces filtres.</EmptyState>
      </div>
    );
  return (
    <ul className="divide-y divide-border md:hidden">
      {rows.map((o) => (
        <li key={o.id} className={cn(o.status === 'closed' && 'opacity-50')}>
          <Link to="/officines/$id" params={{ id: o.id }} className="block space-y-1.5 px-3 py-3 active:bg-panel-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-medium">{o.name}</p>
                <p className="truncate text-[12px] text-muted">
                  {o.city} ({o.department}){o.groupement ? ` · ${o.groupement}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="tabular font-semibold">{o.total ?? '—'}</span>
                <TemperatureBadge value={o.temperature} />
              </div>
            </div>
            {o.topSignalLabel && (
              <p className="flex min-w-0 items-center gap-1.5 text-[12px]">
                {o.hardTriggerCount > 0 && <Zap size={12} className="shrink-0 text-hot" aria-label="Déclencheur prioritaire actif" />}
                <span className="truncate">{o.topSignalLabel}</span>
                <span className="shrink-0 text-muted">{fmtAgo(o.topSignalAt)}</span>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1 text-[12px] text-muted">
              {o.titulaire ? (
                <>
                  <span className="truncate">{o.titulaire.name}</span>
                  <Badge tone={EMAIL_STATUS[o.titulaire.emailStatus]?.tone}>{EMAIL_STATUS[o.titulaire.emailStatus]?.label}</Badge>
                </>
              ) : (
                <span>Titulaire non identifié</span>
              )}
              {o.suppressions.map((s) => (
                <Badge key={s} tone="danger">{SUPPRESSION_SHORT[s] ?? s}</Badge>
              ))}
              {!!o.nearbyPartners && (
                <Badge tone="brand">
                  <Handshake size={11} /> {o.nearbyPartners} partenaire{o.nearbyPartners > 1 ? 's' : ''} proche{o.nearbyPartners > 1 ? 's' : ''}
                </Badge>
              )}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

interface SavedView {
  name: string;
  search: OrgSearch;
}
const COLUMN_LABELS: Record<string, string> = {
  temperature: 'Score',
  fit: 'Fit',
  intent: 'Intent',
  signal: 'Signal principal',
  city: 'Ville',
  partners: 'Partenaires proches',
  titulaire: 'Titulaire',
  suppressions: 'Blacklists',
};
function readJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}
function exportCsv(search: OrgSearch, sort: string, order: string): void {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...search, sort, order, page: undefined })) if (v !== undefined && v !== '') params.set(k, String(v));
  const a = document.createElement('a');
  a.href = `/api/organizations/export.csv?${params.toString()}`;
  a.click();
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
