'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Timeline } from '@/components/shipment';
import { Empty, ErrorBox, Loading, PageHeader, StatusBadge, fmt } from '@/components/ui';
import { api, describeError } from '@/lib/api';
import { STATUS_LABEL } from '@/lib/roles';

const MapView = dynamic(() => import('@/components/MapView'), { ssr: false, loading: () => <Loading label="Loading map…" /> });
const ACTIVE = ['ready_for_dispatch', 'assigned', 'dispatched', 'in_transit', 'arrived_at_stop', 'out_for_delivery', 'delayed', 'delivery_failed'];

export default function DispatchPage() {
  const qc = useQueryClient();
  const [sel, setSel] = useState<string | null>(null);
  const [filter, setFilter] = useState(''); const [q, setQ] = useState('');
  const [driverId, setDriverId] = useState(''); const [vehicleId, setVehicleId] = useState(''); const [msg, setMsg] = useState('');

  const ships = useQuery({ queryKey: ['dispatch-ships', filter, q], refetchInterval: 5_000, queryFn: async () => (await api(`/shipments?limit=100${filter ? `&status=${filter}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`)).data as any[] });
  const veh = useQuery({ queryKey: ['latest'], refetchInterval: 4_000, retry: false, queryFn: async () => (await api('/tracking/vehicles/latest')).data as any[] });
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: async () => (await api('/fleet/drivers?limit=100')).data as any[] });
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: async () => (await api('/fleet/vehicles?limit=100')).data as any[] });
  const detail = useQuery({ queryKey: ['shipment', sel], enabled: !!sel, refetchInterval: 5_000, queryFn: async () => (await api(`/shipments/${sel}`)).data });
  const eta = useQuery({ queryKey: ['eta', sel], enabled: !!sel, refetchInterval: 10_000, retry: false, queryFn: async () => (await api(`/tracking/shipments/${sel}/eta`)).data });

  const refresh = () => { qc.invalidateQueries({ queryKey: ['dispatch-ships'] }); qc.invalidateQueries({ queryKey: ['shipment', sel] }); qc.invalidateQueries({ queryKey: ['history', sel] }); qc.invalidateQueries({ queryKey: ['vehicles'] }); qc.invalidateQueries({ queryKey: ['drivers'] }); };
  const act = useMutation({
    mutationFn: async (a: 'assign' | 'dispatch' | 'unassign') => a === 'assign' ? api('/dispatch/assign', { method: 'POST', body: { shipmentId: sel, driverId, vehicleId } }) : api(`/dispatch/${a}`, { method: 'POST', body: { shipmentId: sel } }),
    onSuccess: () => { setMsg(''); refresh(); }, onError: (e) => setMsg(describeError(e).message),
  });

  const list = useMemo(() => (ships.data ?? []).filter((s) => filter || ACTIVE.includes(s.status)), [ships.data, filter]);
  const s = detail.data;
  const markers = [
    ...(veh.data ?? []).map((v: any) => ({ id: v.vehicle_id, lat: v.lat, lng: v.lng, label: `${v.vehicle?.plate ?? 'vehicle'} · ${Math.round(v.speed_kph ?? 0)} km/h${v.stale ? ' (stale)' : ''}`, kind: 'vehicle' as const, stale: v.stale })),
    ...(s ? [{ id: 'dest', lat: s.deliveryLat, lng: s.deliveryLng, label: `Selected: ${s.trackingNumber}`, kind: 'selected' as const }] : []),
  ];

  return (
    <>
      <PageHeader title="Dispatch console" subtitle="Live map, shipment queue and assignment" />
      <div className="grid gap-4 xl:grid-cols-5">
        <section className="card xl:col-span-3" aria-label="Map">
          <MapView markers={markers} height={460} />
          <p className="mt-2 text-xs text-slate-500">{veh.error ? 'Live positions unavailable (tracking service).' : `${veh.data?.length ?? 0} vehicle(s) reporting · grey = stale fix (>10 min)`}</p>
        </section>
        <section className="card xl:col-span-2" aria-label="Shipment queue">
          <div className="mb-2 flex gap-2">
            <label className="sr-only" htmlFor="dq">Search</label><input id="dq" className="input" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="sr-only" htmlFor="df">Status</label><select id="df" className="input w-40" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">Active</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </div>
          {ships.isLoading ? <Loading /> : ships.error ? <ErrorBox error={ships.error} /> : !list.length ? <Empty>No shipments in this view.</Empty> : (
            <ul className="max-h-[400px] space-y-1 overflow-y-auto">{list.map((x) => (
              <li key={x.id}><button onClick={() => setSel(x.id)} aria-pressed={sel === x.id} className={`flex w-full items-center justify-between rounded-md border p-2 text-left text-sm ${sel === x.id ? 'border-blue-500 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                <span><b>{x.trackingNumber}</b><br /><span className="text-xs text-slate-500">{x.recipientName} · {x.priority}</span></span><StatusBadge status={x.status} /></button></li>
            ))}</ul>
          )}
        </section>
      </div>
      {s && (
        <section className="card mt-4" aria-label="Selected shipment">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="text-lg font-semibold"><Link className="underline" href={`/shipments/${s.id}`}>{s.trackingNumber}</Link> <StatusBadge status={s.status} /></h2><p className="text-sm text-slate-500">{s.recipientName} · {s.deliveryAddress} · due {fmt(s.windowEnd)} · {s.weightKg} kg</p>
              {eta.data && <p className="text-sm">ETA <b>{fmt(eta.data.eta)}</b> <span className={eta.data.late ? 'text-orange-600' : 'text-slate-500'}>({eta.data.confidence}{eta.data.late ? ', will miss window' : ''})</span></p>}</div>
            <div className="flex flex-wrap items-end gap-2">
              {s.status === 'ready_for_dispatch' && <>
                <div><label htmlFor="drv" className="block text-xs text-slate-600">Driver</label><select id="drv" className="input" value={driverId} onChange={(e) => setDriverId(e.target.value)}><option value="">Select driver…</option>{drivers.data?.filter((d) => d.status !== 'off_duty').map((d) => <option key={d.id} value={d.id}>{d.name} ({d.status})</option>)}</select></div>
                <div><label htmlFor="vh" className="block text-xs text-slate-600">Vehicle</label><select id="vh" className="input" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}><option value="">Select vehicle…</option>{vehicles.data?.filter((v) => ['available', 'in_service'].includes(v.status)).map((v) => <option key={v.id} value={v.id}>{v.plate} · {v.capacityKg - v.loadKg} kg free</option>)}</select></div>
                <button className="btn btn-primary" disabled={!driverId || !vehicleId || act.isPending} onClick={() => act.mutate('assign')}>Assign</button></>}
              {s.status === 'assigned' && <><button className="btn btn-primary" disabled={act.isPending} onClick={() => act.mutate('dispatch')}>Dispatch</button><button className="btn btn-secondary" disabled={act.isPending} onClick={() => act.mutate('unassign')}>Unassign</button></>}
            </div>
          </div>
          {msg && <div role="alert" className="mt-2 rounded bg-red-50 p-2 text-sm text-red-700">{msg}</div>}
          <div className="mt-4"><h3 className="mb-2 text-sm font-medium">Timeline</h3><Timeline shipmentId={s.id} /></div>
        </section>
      )}
    </>
  );
}
