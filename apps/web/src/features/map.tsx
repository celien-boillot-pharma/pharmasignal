import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import maplibregl, { type GeoJSONSource, type Map as MLMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TEMPERATURE_LABELS } from '@pg/shared';
import { Card, ErrorState, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import type { Temperature } from '@/lib/types';
import { cn } from '@/lib/utils';

interface Point {
  id: string;
  name: string;
  city: string | null;
  department: string | null;
  lat: number;
  lng: number;
  temperature: Temperature | null;
  total: number | null;
  suppressed: boolean;
}

const COLORS: Record<Temperature, string> = { hot: '#dc4a26', warm: '#c98a0b', cold: '#3b74c4' };
// OpenFreeMap: free vector tiles, no API key, no account (https://openfreemap.org).
const STYLE = (dark: boolean) => `https://tiles.openfreemap.org/styles/${dark ? 'dark' : 'positron'}`;

export function MapPage() {
  const navigate = useNavigate();
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const [temps, setTemps] = useState<Temperature[]>(['hot', 'warm', 'cold']);
  const [hideSuppressed, setHideSuppressed] = useState(true);
  const [tileError, setTileError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const q = useQuery({ queryKey: ['map-points'], queryFn: () => api<Point[]>('/api/map/points') });

  const geojson = useMemo(() => {
    const pts = (q.data ?? []).filter((p) => p.temperature && temps.includes(p.temperature) && (!hideSuppressed || !p.suppressed));
    return {
      type: 'FeatureCollection' as const,
      features: pts.map((p) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] },
        properties: { id: p.id, name: p.name, city: p.city, temperature: p.temperature, total: p.total },
      })),
    };
  }, [q.data, temps, hideSuppressed]);

  useEffect(() => {
    if (!container.current || mapRef.current) return;
    const dark = document.documentElement.classList.contains('dark');
    const map = new maplibregl.Map({ container: container.current, style: STYLE(dark), bounds: [[-5.2, 41.3], [9.6, 51.1]], fitBoundsOptions: { padding: 24 }, attributionControl: { compact: true } });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('error', (e) => {
      if (String(e.error?.message ?? '').match(/fetch|tile|style/i)) setTileError(true);
    });
    map.on('load', () => {
      // Clusters carry how many hot / warm accounts they contain, so a hot area stands out before zooming in.
      map.addSource('orgs', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
        cluster: true,
        clusterRadius: 38,
        clusterMaxZoom: 9,
        clusterProperties: {
          hot: ['+', ['case', ['==', ['get', 'temperature'], 'hot'], 1, 0]],
          warm: ['+', ['case', ['==', ['get', 'temperature'], 'warm'], 1, 0]],
        },
      });
      map.addLayer({
        id: 'clusters',
        type: 'circle',
        source: 'orgs',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': ['case', ['>', ['get', 'hot'], 0], COLORS.hot, ['>', ['get', 'warm'], 0], COLORS.warm, COLORS.cold],
          'circle-opacity': 0.85,
          'circle-radius': ['step', ['get', 'point_count'], 14, 20, 18, 60, 24],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#fff',
        },
      });
      map.addLayer({ id: 'cluster-count', type: 'symbol', source: 'orgs', filter: ['has', 'point_count'], layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 12, 'text-font': ['Noto Sans Bold'] }, paint: { 'text-color': '#fff' } });
      map.addLayer({
        id: 'points',
        type: 'circle',
        source: 'orgs',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': ['match', ['get', 'temperature'], 'hot', COLORS.hot, 'warm', COLORS.warm, COLORS.cold],
          'circle-radius': ['interpolate', ['linear'], ['get', 'total'], 0, 4, 100, 9],
          'circle-stroke-width': 1.5,
          'circle-stroke-color': '#fff',
        },
      });
      const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
      map.on('mouseenter', 'points', (e) => {
        map.getCanvas().style.cursor = 'pointer';
        const f = e.features?.[0];
        if (!f) return;
        const p = f.properties as { name: string; city: string; temperature: Temperature; total: number };
        const el = document.createElement('div');
        el.className = 'text-xs';
        const title = document.createElement('strong');
        title.textContent = p.name; // textContent: no HTML injection from data
        const sub = document.createElement('div');
        sub.textContent = `${p.city} · score ${p.total} · ${TEMPERATURE_LABELS[p.temperature]}`;
        el.append(title, sub);
        popup.setLngLat((f.geometry as unknown as { coordinates: [number, number] }).coordinates).setDOMContent(el).addTo(map);
      });
      map.on('mouseleave', 'points', () => {
        map.getCanvas().style.cursor = '';
        popup.remove();
      });
      map.on('click', 'points', (e) => {
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) navigate({ to: '/officines/$id', params: { id } });
      });
      map.on('click', 'clusters', async (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const src = map.getSource('orgs') as GeoJSONSource;
        const zoom = await src.getClusterExpansionZoom(f.properties?.cluster_id as number);
        map.easeTo({ center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates, zoom });
      });
      map.on('mouseenter', 'clusters', () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', 'clusters', () => (map.getCanvas().style.cursor = ''));
      setLoaded(true);
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [navigate]);

  useEffect(() => {
    const src = mapRef.current?.getSource('orgs') as GeoJSONSource | undefined;
    if (loaded && src) src.setData(geojson);
  }, [geojson, loaded]);

  const toggleTemp = (t: Temperature) => setTemps((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  return (
    <>
      <PageHeader title="Carte" subtitle={`${geojson.features.length.toLocaleString('fr-FR')} officines affichées · clic sur un point → fiche`} />
      {q.error && <ErrorState error={q.error} />}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          {(['hot', 'warm', 'cold'] as const).map((t) => (
            <button key={t} onClick={() => toggleTemp(t)} aria-pressed={temps.includes(t)} className={cn('flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs', temps.includes(t) ? 'border-border bg-panel-2 text-text' : 'border-border text-muted line-through')}>
              <span className="size-2.5 rounded-full" style={{ background: COLORS[t] }} /> {TEMPERATURE_LABELS[t]}
            </button>
          ))}
          <label className="ml-2 flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={hideSuppressed} onChange={(e) => setHideSuppressed(e.target.checked)} /> Masquer les blacklistées
          </label>
          <span className="ml-auto text-[11px] text-muted">Couleur d’un groupe = sa meilleure température · taille du point = score · fond OpenFreeMap</span>
        </div>
        <div className="relative h-[calc(100vh-220px)] min-h-96">
          <div ref={container} className="h-full w-full" />
          {tileError && (
            <div className="absolute inset-x-3 bottom-3 rounded-md border border-border bg-panel px-3 py-2 text-xs text-muted shadow">
              Le fond de carte n’a pas pu être chargé (réseau). Les points restent cliquables.
            </div>
          )}
        </div>
      </Card>
    </>
  );
}
