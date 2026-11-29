'use client';
import { useEffect, useRef } from 'react';
import type * as L from 'leaflet';

export interface MapMarker { id: string; lat: number; lng: number; label: string; kind: 'vehicle' | 'stop' | 'warehouse' | 'selected'; stale?: boolean }
export interface MapLine { points: [number, number][]; dashed?: boolean }

const COLORS = { vehicle: '#2563eb', stop: '#f97316', warehouse: '#16a34a', selected: '#dc2626' } as const;

/** Leaflet map (client-only). Tiles come from OpenStreetMap; markers/lines are drawn from our own data. */
export default function MapView({ markers, lines = [], onSelect, height = 420 }: { markers: MapMarker[]; lines?: MapLine[]; onSelect?: (id: string) => void; height?: number }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    let dead = false;
    (async () => {
      const Lf = (await import('leaflet')).default;
      if (dead || !el.current || map.current) return;
      map.current = Lf.map(el.current, { zoomControl: true }).setView([12.97, 77.6], 11);
      Lf.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap contributors' }).addTo(map.current);
      layer.current = Lf.layerGroup().addTo(map.current);
      draw(Lf);
    })();
    return () => { dead = true; map.current?.remove(); map.current = null; fitted.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function draw(Lf: typeof L) {
    if (!map.current || !layer.current) return;
    layer.current.clearLayers();
    for (const l of lines) Lf.polyline(l.points, { color: '#64748b', weight: 3, dashArray: l.dashed ? '6 6' : undefined }).addTo(layer.current);
    for (const m of markers) {
      const c = m.stale ? '#94a3b8' : COLORS[m.kind];
      const mk = Lf.circleMarker([m.lat, m.lng], { radius: m.kind === 'vehicle' ? 9 : 7, color: '#fff', weight: 2, fillColor: c, fillOpacity: 1 }).addTo(layer.current);
      mk.bindTooltip(m.label, { direction: 'top' });
      if (onSelect) mk.on('click', () => onSelect(m.id));
    }
    if (!fitted.current && markers.length) { map.current.fitBounds(Lf.latLngBounds(markers.map((m) => [m.lat, m.lng] as [number, number])).pad(0.2), { maxZoom: 14 }); fitted.current = true; }
  }

  useEffect(() => { import('leaflet').then((m) => draw(m.default)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [markers, lines]);

  return <div ref={el} style={{ height }} role="application" aria-label="Map of vehicles and stops" data-testid="map" />;
}
