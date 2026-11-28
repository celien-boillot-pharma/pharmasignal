import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, History, RotateCcw, Sparkles, Zap } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { TEMPERATURE_LABELS, type SignalTypeConfig } from '@pg/shared';
import { Badge, Button, Card, Dialog, ErrorState, Input, Label, PageHeader, Skeleton, TemperatureBadge, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { OrgLink } from '@/features/organizations';
import { api } from '@/lib/api';
import type { ImpactPreview, ScoringConfig, Temperature } from '@/lib/types';
import { cn, fmtDateTime } from '@/lib/utils';

type ConfigResponse = {
  config: ScoringConfig;
  versions: Array<{ version: number; active: boolean; note: string | null; createdAt: string; activatedAt: string | null }>;
};

const NumCell = ({ value, onChange, disabled, step = 1, min, className }: { value: number | null; onChange: (v: number | null) => void; disabled?: boolean; step?: number; min?: number; className?: string }) => (
  <input
    type="number"
    step={step}
    min={min}
    disabled={disabled}
    value={value ?? ''}
    placeholder="—"
    onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
    className={cn('tabular h-7 w-16 rounded border border-transparent bg-transparent px-1.5 text-right hover:border-border focus:border-brand focus:bg-panel focus:outline-none disabled:hover:border-transparent', className)}
  />
);

export function ScoringPage() {
  const { can } = useAuth();
  const editable = can('admin', 'growth');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['scoring-config'], queryFn: () => api<ConfigResponse>('/api/scoring/config') });
  const [draft, setDraft] = useState<ScoringConfig | null>(null);
  const [preview, setPreview] = useState<ImpactPreview | null>(null);
  const [activateOpen, setActivateOpen] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (q.data && !draft) setDraft(structuredClone(q.data.config));
  }, [q.data, draft]);

  const dirty = useMemo(() => !!draft && !!q.data && JSON.stringify(draft) !== JSON.stringify(q.data.config), [draft, q.data]);

  const previewM = useMutation({
    mutationFn: () => api<ImpactPreview>('/api/scoring/preview', { method: 'POST', body: { config: stripVersion(draft!) } }),
    onSuccess: setPreview,
    onError: (e) => toast(e.message, 'error'),
  });
  const activateM = useMutation({
    mutationFn: () => api<{ version: number; scored: number }>('/api/scoring/configs', { method: 'POST', body: { config: stripVersion(draft!), note } }),
    onSuccess: (r) => {
      toast(`Version ${r.version} activée : ${r.scored} officines recalculées.`);
      setActivateOpen(false);
      setNote('');
      setPreview(null);
      setDraft(null);
      qc.invalidateQueries();
    },
    onError: (e) => toast(e.message, 'error'),
  });
  const rollbackM = useMutation({
    mutationFn: (v: number) => api<{ version: number }>(`/api/scoring/configs/${v}/activate`, { method: 'POST' }),
    onSuccess: (r) => {
      toast(`Version ${r.version} réactivée.`);
      setDraft(null);
      setPreview(null);
      qc.invalidateQueries();
    },
    onError: (e) => toast(e.message, 'error'),
  });

  if (q.error) return <ErrorState error={q.error} />;
  if (!q.data || !draft) return <Skeleton className="h-96" />;

  const setType = (key: string, patch: Partial<SignalTypeConfig>) => {
    setDraft({ ...draft, signalTypes: draft.signalTypes.map((t) => (t.key === key ? { ...t, ...patch } : t)) });
    setPreview(null);
  };
  const setFit = (patch: Partial<ScoringConfig['fit']>) => {
    setDraft({ ...draft, fit: { ...draft.fit, ...patch } });
    setPreview(null);
  };

  return (
    <>
      <PageHeader
        title="Scoring"
        subtitle={`Version active : v${q.data.config.version}. Toute modification crée une nouvelle version, après un aperçu de son impact.`}
        actions={
          editable && (
            <>
              {dirty && (
                <Button variant="ghost" onClick={() => { setDraft(structuredClone(q.data.config)); setPreview(null); }}>
                  <RotateCcw size={14} /> Annuler
                </Button>
              )}
              <Button disabled={!dirty || previewM.isPending} onClick={() => previewM.mutate()}>
                <Sparkles size={14} /> {previewM.isPending ? 'Calcul…' : 'Aperçu de l’impact'}
              </Button>
              <Button variant="primary" disabled={!dirty || !preview} onClick={() => setActivateOpen(true)}>
                Activer une nouvelle version
              </Button>
            </>
          )
        }
      />

      {preview && (
        <Card className="mb-4 border-brand/40" title="Impact de la configuration en cours d’édition">
          <div className="grid gap-4 p-4 md:grid-cols-3">
            <div>
              <p className="text-2xl font-semibold tabular">{preview.changed}</p>
              <p className="text-[13px] text-muted">officines changeraient de température (sur {preview.scored})</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {(['hot', 'warm', 'cold'] as Temperature[]).map((t) => (
                  <Badge key={t} tone={t}>{TEMPERATURE_LABELS[t]} : {preview.after[t]}</Badge>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted">Transitions</p>
              <ul className="space-y-1 text-[13px]">
                {Object.entries(preview.transitions).map(([k, n]) => {
                  const [from, to] = k.split('->') as [Temperature, Temperature];
                  return (
                    <li key={k} className="flex items-center gap-2">
                      <TemperatureBadge value={from} /> <ArrowRight size={12} className="text-muted" /> <TemperatureBadge value={to} />
                      <span className="tabular ml-auto">{n}</span>
                    </li>
                  );
                })}
                {preview.changed === 0 && <li className="text-muted">Aucun changement de température.</li>}
              </ul>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-medium text-muted">Exemples</p>
              <ul className="space-y-1 text-[13px]">
                {preview.samples.slice(0, 6).map((s) => (
                  <li key={s.id} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate"><OrgLink id={s.id} name={s.name} /></span>
                    <span className="tabular text-xs text-muted">{s.totalFrom} → {s.totalTo}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Catalogue des signaux (Intent)">
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-panel-2 text-left text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Actif</th>
                  <th className="px-3 py-2 font-medium">Signal</th>
                  <th className="px-3 py-2 text-right font-medium">Points</th>
                  <th className="px-3 py-2 text-right font-medium">Demi-vie (j)</th>
                  <th className="px-3 py-2 text-right font-medium">Max occ.</th>
                  <th className="px-3 py-2 font-medium">Déclencheur (j)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {draft.signalTypes.map((t) => (
                  <tr key={t.key} className={cn(!t.enabled && 'opacity-50')}>
                    <td className="px-3 py-1.5">
                      <input type="checkbox" disabled={!editable} checked={t.enabled} onChange={(e) => setType(t.key, { enabled: e.target.checked })} aria-label={`Activer ${t.label}`} />
                    </td>
                    <td className="px-3 py-1.5">
                      <span className="font-medium">{t.label}</span>
                      <span className="ml-2 inline-flex gap-1">
                        {t.category === 'negative' && <Badge tone="danger">négatif</Badge>}
                        {t.window && <Badge tone="cold">fenêtre J-{t.window.startDaysBefore}→J-{t.window.endDaysBefore}</Badge>}
                        {t.family && <Tooltip content="Signaux du même événement : seul le plus fort compte."><Badge>famille {t.family}</Badge></Tooltip>}
                        {t.bucket && <Tooltip content={`Plafond de catégorie : ${draft.bucketCaps[t.bucket] ?? '∞'} pts`}><Badge>{t.bucket}</Badge></Tooltip>}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <NumCell value={t.points} disabled={!editable} onChange={(v) => setType(t.key, { points: v ?? 0 })} className={t.points < 0 ? 'text-danger' : ''} />
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      {t.window ? <span className="text-muted">fenêtre</span> : <NumCell value={t.halfLifeDays} min={1} disabled={!editable} onChange={(v) => setType(t.key, { halfLifeDays: v && v > 0 ? v : null })} />}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <NumCell value={t.maxOccurrences} min={1} disabled={!editable} onChange={(v) => setType(t.key, { maxOccurrences: v && v > 0 ? v : null })} />
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={!editable || t.category === 'negative'}
                          checked={t.isHardTrigger}
                          onChange={(e) => setType(t.key, { isHardTrigger: e.target.checked, hardTriggerTtlDays: e.target.checked ? (t.hardTriggerTtlDays ?? 14) : t.hardTriggerTtlDays })}
                          aria-label={`Déclencheur prioritaire ${t.label}`}
                        />
                        {t.isHardTrigger && (
                          <>
                            <Zap size={12} className="text-hot" />
                            <NumCell value={t.hardTriggerTtlDays} min={1} disabled={!editable} onChange={(v) => setType(t.key, { hardTriggerTtlDays: v && v > 0 ? v : 1 })} className="w-12" />
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-4">
          <Card title="Température">
            <div className="space-y-2 p-4 text-[13px]">
              <p><Badge tone="hot">Chaud</Badge> déclencheur actif <strong>ou</strong> Intent ≥ <NumCell value={draft.temperature.hotIntentMin} disabled={!editable} onChange={(v) => setDraft({ ...draft, temperature: { ...draft.temperature, hotIntentMin: v ?? 0 } })} className="w-12" /> et Fit ≥ <NumCell value={draft.temperature.hotFitMin} disabled={!editable} onChange={(v) => setDraft({ ...draft, temperature: { ...draft.temperature, hotFitMin: v ?? 0 } })} className="w-12" /></p>
              <p><Badge tone="warm">Tiède</Badge> Intent ≥ <NumCell value={draft.temperature.warmIntentMin} disabled={!editable} onChange={(v) => setDraft({ ...draft, temperature: { ...draft.temperature, warmIntentMin: v ?? 0 } })} className="w-12" /> et Fit ≥ <NumCell value={draft.temperature.warmFitMin} disabled={!editable} onChange={(v) => setDraft({ ...draft, temperature: { ...draft.temperature, warmFitMin: v ?? 0 } })} className="w-12" />, ou Intent élevé avec Fit faible</p>
              <p><Badge tone="cold">Froid</Badge> tout le reste</p>
              <div className="border-t border-border pt-2">
                <Tooltip content="Proposition Phase 0 : évite les « chauds » impossibles à contacter.">
                  <span>Fit minimum pour un déclencheur : </span>
                </Tooltip>
                <NumCell value={draft.hardTriggerMinFit} disabled={!editable} onChange={(v) => setDraft({ ...draft, hardTriggerMinFit: Math.max(0, Math.min(100, v ?? 0)) })} className="w-12" />
              </div>
              <div>
                Poids du score global : Fit <NumCell value={draft.totalWeights.fit} step={0.1} disabled={!editable} onChange={(v) => setDraft({ ...draft, totalWeights: { ...draft.totalWeights, fit: v ?? 0 } })} className="w-14" /> Intent <NumCell value={draft.totalWeights.intent} step={0.1} disabled={!editable} onChange={(v) => setDraft({ ...draft, totalWeights: { ...draft.totalWeights, intent: v ?? 0 } })} className="w-14" />
              </div>
            </div>
          </Card>

          <Card title="Fit (critères)">
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 p-4 text-[13px]">
              {([
                ['CA > 2 M€', 'revenue.above2M'], ['CA 1-2 M€', 'revenue.between1And2M'], ['CA < 1 M€', 'revenue.below1M'], ['CA inconnu', 'revenue.unknown'],
                ['≥ 3 pharmaciens', 'pharmacists.threeOrMore'], ['2 pharmaciens', 'pharmacists.two'], ['1 pharmacien', 'pharmacists.one'],
                ['Groupement partenaire', 'partnerGroupement'], ['Département couvert', 'coveredDepartment'], ['Email valide', 'validEmail'],
                ['LinkedIn', 'linkedin'], ['Téléphone direct', 'directPhone'], ['Qualité ≥ seuil', 'dataQuality.points'],
                ['Bonus ≥ 1 partenaire proche', 'nearbyPartners.one'], ['Bonus ≥ 3 partenaires proches', 'nearbyPartners.three'], ['Rayon « proche » (km)', 'nearbyPartners.radiusKm'],
              ] as const).map(([label, path]) => (
                <div key={path} className="flex items-center justify-between">
                  <span className="text-muted">{label}</span>
                  <NumCell value={getPath(draft.fit, path)} disabled={!editable} onChange={(v) => setFit(setPath(draft.fit, path, v ?? 0))} className="w-12" />
                </div>
              ))}
            </div>
            <div className="space-y-2 border-t border-border p-4">
              <div>
                <Label>Départements couverts (séparés par des virgules)</Label>
                <Input disabled={!editable} value={draft.fit.coveredDepartments.join(', ')} onChange={(e) => setFit({ coveredDepartments: e.target.value.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean) })} />
              </div>
              <div>
                <Label>Groupements partenaires</Label>
                <Input disabled={!editable} value={draft.fit.partnerGroupements.join(', ')} onChange={(e) => setFit({ partnerGroupements: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
              </div>
            </div>
          </Card>

          <Card title="Versions" action={<History size={14} className="text-muted" />}>
            <ul className="divide-y divide-border text-[13px]">
              {q.data.versions.map((v) => (
                <li key={v.version} className="flex items-center gap-2 px-4 py-2">
                  <span className="font-medium">v{v.version}</span>
                  {v.active && <Badge tone="brand">active</Badge>}
                  <span className="min-w-0 flex-1 truncate text-muted" title={v.note ?? ''}>{v.note}</span>
                  <span className="text-[11px] text-muted">{fmtDateTime(v.createdAt)}</span>
                  {!v.active && editable && (
                    <Button size="sm" variant="ghost" disabled={rollbackM.isPending} onClick={() => rollbackM.mutate(v.version)}>
                      Réactiver
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      <Dialog
        open={activateOpen}
        onOpenChange={setActivateOpen}
        title="Activer une nouvelle version du scoring"
        description={preview ? `${preview.changed} officines changeront de température. Toutes les officines seront recalculées. L’action est tracée dans le journal d’audit.` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setActivateOpen(false)}>Annuler</Button>
            <Button variant="primary" disabled={note.trim().length < 3 || activateM.isPending} onClick={() => activateM.mutate()}>
              {activateM.isPending ? 'Activation…' : 'Activer'}
            </Button>
          </>
        }
      >
        <Label>Note de version (obligatoire)</Label>
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. Hausse du poids des ouvertures d’officine" autoFocus />
      </Dialog>
    </>
  );
}

function stripVersion(c: ScoringConfig): Omit<ScoringConfig, 'version'> {
  const { version: _v, ...rest } = c;
  return rest;
}

type FitNumPath = 'revenue.above2M' | 'revenue.between1And2M' | 'revenue.below1M' | 'revenue.unknown' | 'pharmacists.threeOrMore' | 'pharmacists.two' | 'pharmacists.one' | 'partnerGroupement' | 'coveredDepartment' | 'validEmail' | 'linkedin' | 'directPhone' | 'dataQuality.points' | 'nearbyPartners.one' | 'nearbyPartners.three' | 'nearbyPartners.radiusKm';

function getPath(fit: ScoringConfig['fit'], path: FitNumPath): number {
  const [a, b] = path.split('.') as [keyof ScoringConfig['fit'], string | undefined];
  const v = fit[a] as unknown;
  return b ? (v as Record<string, number>)[b] ?? 0 : (v as number);
}
function setPath(fit: ScoringConfig['fit'], path: FitNumPath, value: number): Partial<ScoringConfig['fit']> {
  const [a, b] = path.split('.') as [keyof ScoringConfig['fit'], string | undefined];
  return b ? { [a]: { ...(fit[a] as object), [b]: value } } : { [a]: value };
}
