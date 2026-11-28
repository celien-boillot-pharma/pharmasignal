import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Ban, Copy, ExternalLink, Handshake, Linkedin, Mail, MapPin, Phone, Wand2, Zap } from 'lucide-react';
import { useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from 'recharts';
import { formatContribution, TEMPERATURE_LABELS } from '@pg/shared';
import { Badge, Button, Card, EMAIL_STATUS, EmptyState, ErrorState, Skeleton, TemperatureBadge, Tooltip, useToast } from '@/components/ui';
import { useAuth } from '@/features/auth';
import { EnrichmentCard, useEnrichOrg } from '@/features/enrichment';
import { BulkBlacklistDialog } from '@/features/organizations';
import { api } from '@/lib/api';
import type { Contribution, OrgDetail, Temperature } from '@/lib/types';
import { cn, fmtAgo, fmtDate, fmtDateTime, fmtEur, fmtSigned } from '@/lib/utils';

const REASON_LABEL: Record<NonNullable<Contribution['reason']>, string> = {
  family: 'même événement déjà compté',
  max_occurrences: 'plafond d’occurrences atteint',
  bucket_cap: 'plafond de catégorie',
  negligible: 'devenu négligeable',
  outside_window: 'hors fenêtre',
  future: 'date future',
  disabled: 'type désactivé',
};
const TEMP_COLOR: Record<Temperature, string> = { hot: 'var(--hot)', warm: 'var(--warm)', cold: 'var(--cold)' };

function ScoreGauge({ total, temperature }: { total: number; temperature: Temperature }) {
  const r = 52;
  const c = Math.PI * r;
  return (
    <svg viewBox="0 0 128 76" className="w-40" role="img" aria-label={`Score ${total} sur 100, ${TEMPERATURE_LABELS[temperature]}`}>
      <path d="M12 68 A52 52 0 0 1 116 68" fill="none" stroke="var(--panel-2)" strokeWidth="10" strokeLinecap="round" />
      <path d="M12 68 A52 52 0 0 1 116 68" fill="none" stroke={TEMP_COLOR[temperature]} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(total / 100) * c} ${c}`} />
      <text x="64" y="62" textAnchor="middle" fontSize="26" fontWeight="600" fill="var(--text)" className="tabular">
        {total}
      </text>
    </svg>
  );
}

function ContributionList({ items, axis }: { items: Contribution[]; axis: 'fit' | 'intent' }) {
  const list = items.filter((c) => c.axis === axis && (axis === 'intent' || c.points !== 0 || c.counted));
  if (list.length === 0) return <p className="px-4 py-3 text-[13px] text-muted">Aucun signal.</p>;
  return (
    <ul className="divide-y divide-border">
      {list.map((c, i) => (
        <li key={`${c.key}-${c.signalId ?? i}`} className={cn('flex items-center gap-3 px-4 py-2 text-[13px]', !c.counted && 'opacity-55')}>
          <span className={cn('tabular w-12 shrink-0 text-right font-semibold', c.value > 0 ? 'text-brand' : c.value < 0 ? 'text-danger' : 'text-muted')}>
            {fmtSigned(c.value)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 block" title={axis === 'fit' ? c.label : formatContribution(c)}>{axis === 'fit' ? c.label : formatContribution(c)}</span>
            {!c.counted && c.reason && <span className="text-[11px] text-muted">non compté : {REASON_LABEL[c.reason]}</span>}
            {c.counted && c.reason === 'bucket_cap' && <span className="text-[11px] text-muted">{c.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className="text-[11px] text-muted">{label}</dt>
    <dd className="mt-0.5 truncate">{children ?? '—'}</dd>
  </div>
);

const EMAIL_RANK: Record<string, number> = { valid: 0, risky: 1, unknown: 2, invalid: 3 };

/** The contact a growth would reach first: decision maker, best email, then anyone with a phone. */
function targetContact(contacts: OrgDetail['contacts']) {
  return [...contacts].sort(
    (a, b) => Number(b.isDecisionMaker) - Number(a.isDecisionMaker) || (EMAIL_RANK[a.emailStatus] ?? 9) - (EMAIL_RANK[b.emailStatus] ?? 9) || Number(!!b.phone) - Number(!!a.phone),
  )[0];
}

function QuickActions({ orgId, orgPhone, contacts, editor, onBlacklist }: { orgId: string; orgPhone: string | null; contacts: OrgDetail['contacts']; editor: boolean; onBlacklist: () => void }) {
  const toast = useToast();
  const enrich = useEnrichOrg();
  const c = targetContact(contacts);
  const phone = c?.phone ?? orgPhone;
  const email = c?.email && c.emailStatus !== 'invalid' ? c.email : null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(email!);
      toast(`Email de ${c!.firstName} ${c!.lastName} copié.`);
    } catch {
      toast('Copie impossible dans ce navigateur.', 'error');
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Actions rapides">
      {phone && (
        <Tooltip content={c?.phone ? `Appeler ${c.firstName} ${c.lastName}` : 'Appeler l’officine'}>
          <a href={`tel:${phone.replace(/\s/g, '')}`} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] hover:bg-panel-2">
            <Phone size={13} /> Appeler
          </a>
        </Tooltip>
      )}
      {email && (
        <Button size="sm" onClick={copy}>
          <Copy size={13} /> Copier l’email
        </Button>
      )}
      {c?.linkedinUrl && (
        <a href={c.linkedinUrl} target="_blank" rel="noreferrer noopener" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-[13px] hover:bg-panel-2">
          <Linkedin size={13} /> LinkedIn
        </a>
      )}
      {editor && (
        <>
          <Button size="sm" disabled={enrich.isPending} onClick={() => enrich.mutate({ orgId })}>
            <Wand2 size={13} /> Enrichir
          </Button>
          <Button size="sm" onClick={onBlacklist}>
            <Ban size={13} /> Blacklister
          </Button>
        </>
      )}
    </div>
  );
}

/** Pharmagreen clients around this pharmacy (ADR 0012). Names are internal: emails only get counts and cities. */
function NetworkCard({ network, department }: { network: OrgDetail['nearbyPartners']; department: string | null }) {
  const n = network.count ?? 0;
  return (
    <Card title={<span className="flex items-center gap-2"><Handshake size={14} className="text-brand" /> Réseau local</span>}>
      <div className="space-y-2 p-4 text-[13px]">
        {network.count === null ? (
          <p className="text-muted">Pas de coordonnées pour cette officine : seul le département est pris en compte.</p>
        ) : (
          <p>
            <span className="tabular text-lg font-semibold">{n}</span> partenaire{n > 1 ? 's' : ''} Pharmagreen à moins de {network.radiusKm} km
          </p>
        )}
        <p className="text-muted">
          {network.departmentCount ?? 0} partenaire{(network.departmentCount ?? 0) > 1 ? 's' : ''} dans le département{department ? ` (${department})` : ''}.
        </p>
        {network.items.length > 0 && (
          <ul className="divide-y divide-border rounded-md border border-border">
            {network.items.map((p) => (
              <li key={p.id}>
                <Link to="/officines/$id" params={{ id: p.id }} className="flex items-center justify-between gap-2 px-3 py-1.5 hover:bg-panel-2">
                  <span className="min-w-0 truncate">{p.name}<span className="text-muted"> · {p.city}</span></span>
                  <span className="tabular shrink-0 text-[12px] text-muted">{p.km.toLocaleString('fr-FR')} km</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] text-muted">Les noms restent internes : dans les emails, seuls le nombre et la ville du plus proche sont utilisés ({'{{phraseReseau}}'}).</p>
      </div>
    </Card>
  );
}

export function OrganizationDetailPage({ id }: { id: string }) {
  const { can } = useAuth();
  const [blOpen, setBlOpen] = useState(false);
  const q = useQuery({ queryKey: ['organization', id], queryFn: () => api<OrgDetail>(`/api/organizations/${id}`) });
  if (q.error) return <ErrorState error={q.error} />;
  if (!q.data) return <div className="space-y-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-64" /></div>;
  const { organization: o, score: s, contacts, signals, suppressions, history } = q.data;
  const activeSupp = suppressions.filter((x) => x.active);
  const mapsUrl = o.lat && o.lng ? `https://www.google.com/maps/search/?api=1&query=${o.lat},${o.lng}` : null;

  return (
    <>
      <Link to="/officines" className="mb-3 inline-flex items-center gap-1 text-xs text-muted hover:text-text">
        <ArrowLeft size={13} /> Officines
      </Link>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{o.name}</h1>
            {s && <TemperatureBadge value={s.temperature} />}
            {o.status === 'closed' && <Badge tone="danger">Fermée</Badge>}
            {o.isDemo && <Badge tone="warm">Donnée de démo (fictive)</Badge>}
            {o.customerStatus === 'client' && <Badge tone="brand">Client</Badge>}
            {o.customerStatus === 'ex_client' && <Badge>Ex-client</Badge>}
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
            <span className="inline-flex items-center gap-1"><MapPin size={13} /> {o.addressLine}, {o.postalCode} {o.city}</span>
            <span>FINESS {o.finessEt ?? '—'}</span>
            <span>SIRET {o.siret ?? '—'}</span>
            {mapsUrl && (
              <a href={mapsUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-brand hover:underline">
                Google Maps <ExternalLink size={11} />
              </a>
            )}
          </p>
        </div>
        <QuickActions orgId={o.id} orgPhone={o.phone} contacts={contacts} editor={can('admin', 'growth')} onBlacklist={() => setBlOpen(true)} />
      </div>

      {activeSupp.length > 0 && (
        <div className="mb-4 rounded-lg border border-danger/30 bg-hot-soft px-4 py-2.5 text-[13px]">
          <strong className="text-danger">Exclue des listes et des envois</strong> — {activeSupp.map((x) => `${x.listKey} (${x.reason}${x.expiresAt ? `, jusqu’au ${fmtDate(x.expiresAt)}` : ''})`).join(' · ')}.
          <span className="text-muted"> Son score reste calculé.</span>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {s ? (
            <Card title="Score et explication" action={<span className="text-xs text-muted">config v{s.configVersion} · {fmtDateTime(s.computedAt)}</span>}>
              <div className="flex flex-wrap items-center gap-6 border-b border-border px-4 py-4">
                <ScoreGauge total={s.total} temperature={s.temperature} />
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-muted">Fit — bonne officine ?</p>
                    <p className="tabular text-2xl font-semibold">{s.fit}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted">Intent — bon moment ?</p>
                    <p className="tabular text-2xl font-semibold">
                      {s.intent}
                      {s.intentRaw < 0 && <span className="ml-1 text-sm font-normal text-danger">(brut {fmtSigned(s.intentRaw)})</span>}
                    </p>
                  </div>
                  {s.hardTriggers.length > 0 && (
                    <div className="col-span-2 flex flex-wrap gap-2">
                      {s.hardTriggers.map((h) => (
                        <Tooltip key={h.typeKey} content={h.applied ? 'Ce signal rend l’officine chaude, quel que soit le score.' : 'Fit insuffisant : déclencheur non appliqué.'}>
                          <Badge tone={h.applied ? 'hot' : 'neutral'} className="h-auto whitespace-normal py-0.5">
                            <Zap size={11} /> {h.label} · jusqu’au {fmtDate(h.expiresAt)}
                          </Badge>
                        </Tooltip>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="grid md:grid-cols-2 md:divide-x divide-border">
                <div>
                  <p className="px-4 pt-3 text-xs font-medium text-muted">Contributions Intent</p>
                  <ContributionList items={s.explanation} axis="intent" />
                </div>
                <div>
                  <p className="px-4 pt-3 text-xs font-medium text-muted">Contributions Fit</p>
                  <ContributionList items={s.explanation} axis="fit" />
                </div>
              </div>
            </Card>
          ) : (
            <Card><EmptyState title="Pas encore de score" /></Card>
          )}

          <EnrichmentCard orgId={id} />

          <Card title={`Timeline (${signals.length} signaux)`}>
            {signals.length === 0 ? (
              <EmptyState title="Aucun signal pour l’instant" />
            ) : (
              <ol className="relative px-4 py-3">
                {signals.map((sig) => (
                  <li key={sig.id} className="relative border-l border-border pb-4 pl-5 last:pb-0">
                    <span className="absolute top-1 -left-[5px] size-2.5 rounded-full border-2 border-panel bg-brand" />
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">{sig.label}</span>
                      <span className="text-xs text-muted">{fmtDate(sig.occurredAt)} · {fmtAgo(sig.occurredAt)}</span>
                      <Badge>{sig.source}</Badge>
                      {sig.confidence < 1 && <Badge tone="warm">confiance {Math.round(sig.confidence * 100)} %</Badge>}
                    </div>
                    {sig.evidence.excerpt && <p className="mt-0.5 text-[13px] text-muted">« {sig.evidence.excerpt} »</p>}
                    {sig.evidence.url && (
                      <a href={sig.evidence.url} target="_blank" rel="noreferrer noopener" className="mt-0.5 inline-flex items-center gap-1 text-xs text-brand hover:underline">
                        Preuve <ExternalLink size={10} />
                      </a>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Contacts">
            <ul className="divide-y divide-border">
              {contacts.map((c) => (
                <li key={c.id} className="px-4 py-3 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{c.firstName} {c.lastName}</span>
                    <Badge tone={c.isDecisionMaker ? 'brand' : 'neutral'}>{c.role.replace('_', '-')}</Badge>
                  </div>
                  <div className="mt-1.5 space-y-1 text-muted">
                    {c.email && (
                      <p className="flex items-center gap-1.5 truncate">
                        <Mail size={12} /> <span className="truncate">{c.email}</span>
                        <Badge tone={EMAIL_STATUS[c.emailStatus]?.tone}>{EMAIL_STATUS[c.emailStatus]?.label}</Badge>
                      </p>
                    )}
                    {c.phone && <p className="flex items-center gap-1.5"><Phone size={12} /> {c.phone}</p>}
                    {c.linkedinUrl && (
                      <a href={c.linkedinUrl} target="_blank" rel="noreferrer noopener" className="flex items-center gap-1.5 text-brand hover:underline">
                        <Linkedin size={12} /> Profil LinkedIn
                      </a>
                    )}
                    {c.rpps && <p className="text-[11px]">RPPS {c.rpps}{c.startedRoleAt ? ` · en poste depuis ${fmtDate(c.startedRoleAt)}` : ''}</p>}
                  </div>
                </li>
              ))}
              {contacts.length === 0 && <li className="px-4 py-3 text-[13px] text-muted">Aucun contact identifié.</li>}
            </ul>
          </Card>

          <NetworkCard network={q.data.nearbyPartners} department={o.department} />

          <Card title="Données">
            <dl className="grid grid-cols-2 gap-3 p-4 text-[13px]">
              <Field label="Raison sociale">{o.legalName}</Field>
              <Field label="Groupement">{o.groupement}</Field>
              <Field label="CA connu">{o.lastRevenue ? `${fmtEur(o.lastRevenue)} (${o.revenueYear})` : 'inconnu'}</Field>
              <Field label="Pharmaciens">{o.pharmacistCount}</Field>
              <Field label="Clôture d’exercice">{o.fiscalYearEnd ? o.fiscalYearEnd.split('-').reverse().join('/') : null}</Field>
              <Field label="Qualité des données">{o.dataQualityScore !== null ? `${o.dataQualityScore} %` : null}</Field>
              <Field label="NAF">{o.nafCode}</Field>
              <Field label="Région">{o.region}</Field>
            </dl>
            <p className="border-t border-border px-4 py-2 text-[11px] text-muted">Provenance de chaque champ : disponible dès le branchement des connecteurs (phase 2).</p>
          </Card>

          <Card title="Historique du score (90 j)">
            <div className="h-40 p-2">
              {history.length > 1 ? (
                <ResponsiveContainer>
                  <AreaChart data={history} margin={{ top: 6, right: 8, left: -20, bottom: 0 }}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                    <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(5).split('-').reverse().join('/')} tick={{ fill: 'var(--muted)', fontSize: 10 }} />
                    <YAxis domain={[0, 100]} tick={{ fill: 'var(--muted)', fontSize: 10 }} />
                    <RTooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)', fontSize: 12 }} />
                    <Area type="monotone" dataKey="total" name="Score" stroke="var(--brand)" fill="var(--brand)" fillOpacity={0.15} />
                    <Area type="monotone" dataKey="intent" name="Intent" stroke="var(--hot)" fill="none" />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <p className="p-2 text-[13px] text-muted">Pas encore d’historique.</p>
              )}
            </div>
          </Card>

          {suppressions.length > 0 && (
            <Card title="Historique des blacklists">
              <ul className="divide-y divide-border text-[13px]">
                {suppressions.map((x) => (
                  <li key={x.id} className={cn('px-4 py-2', !x.active && 'opacity-55')}>
                    <div className="flex justify-between gap-2">
                      <span className="font-medium">{x.listKey}</span>
                      <span className="text-xs text-muted">{fmtDate(x.addedAt)}</span>
                    </div>
                    <p className="text-muted">{x.reason}</p>
                    {!x.active && <p className="text-[11px] text-muted">{x.removedAt ? `Retirée : ${x.removedReason}` : 'Expirée'}</p>}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      <BulkBlacklistDialog open={blOpen} onOpenChange={setBlOpen} ids={[o.id]} />
    </>
  );
}
