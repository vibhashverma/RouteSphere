'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { Empty, ErrorBox, Loading, PageHeader, fmt, fmtTime } from '@/components/ui';
import { api, describeError } from '@/lib/api';

const MapView = dynamic(() => import('@/components/MapView'), { ssr: false, loading: () => <Loading label="Loading map…" /> });

export default function RoutesPage() {
  const qc = useQueryClient();
  const [wh, setWh] = useState(''); const [veh, setVeh] = useState(''); const [drv, setDrv] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [result, setResult] = useState<any>(null); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');

  const whs = useQuery({ queryKey: ['warehouses'], queryFn: async () => (await api('/warehouses')).data as any[] });
  const vehicles = useQuery({ queryKey: ['vehicles'], queryFn: async () => (await api('/fleet/vehicles?limit=100')).data as any[] });
  const drivers = useQuery({ queryKey: ['drivers'], queryFn: async () => (await api('/fleet/drivers?limit=100')).data as any[] });
  const ready = useQuery({ queryKey: ['ready'], queryFn: async () => (await api('/shipments?status=ready_for_dispatch&limit=100')).data as any[] });
  const plans = useQuery({ queryKey: ['plans'], queryFn: async () => (await api('/routes/plans')).data as any[] });

  const optimize = useMutation({
    mutationFn: (save: boolean) => api('/routes/plans', { method: 'POST', body: { warehouseId: wh, vehicleId: veh, shipmentIds: picked, save } }),
    onSuccess: (r, save) => { setResult(r.data); setErr(''); setMsg(save ? 'Route plan saved.' : 'Preview only — not saved.'); if (save) qc.invalidateQueries({ queryKey: ['plans'] }); },
    onError: (e) => { setErr(describeError(e).message); setMsg(''); },
  });
  const assign = useMutation({
    mutationFn: () => api(`/routes/plans/${result.planId}/assign`, { method: 'POST', body: { driverId: drv } }),
    onSuccess: (r) => { setMsg(`Assigned ${r.data.assigned} shipment(s) to the driver.`); setErr(''); qc.invalidateQueries({ queryKey: ['ready'] }); setPicked([]); setResult(null); },
    onError: (e) => setErr(describeError(e).message),
  });

  const depot = whs.data?.find((w) => w.id === wh);
  const byId = new Map((ready.data ?? []).map((s) => [s.id, s]));
  const markers = [
    ...(depot ? [{ id: 'depot', lat: depot.lat, lng: depot.lng, label: `Depot ${depot.code}`, kind: 'warehouse' as const }] : []),
    ...(result?.sequence ?? []).map((s: any, i: number) => ({ id: s.id, lat: s.lat, lng: s.lng, label: `#${i + 1} ${byId.get(s.id)?.trackingNumber ?? ''}`, kind: 'stop' as const })),
  ];
  const lines = result && depot ? [{ points: [[depot.lat, depot.lng], ...result.sequence.map((s: any) => [s.lat, s.lng]), [depot.lat, depot.lng]] as [number, number][] }] : [];
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);

  return (
    <>
      <PageHeader title="Route planning" subtitle="Sequence stops with capacity and delivery-window constraints (Python optimisation service)" />
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="card space-y-3" aria-label="Plan inputs">
          <div><label htmlFor="wh" className="mb-1 block text-sm font-medium">Depot (warehouse)</label><select id="wh" className="input" value={wh} onChange={(e) => setWh(e.target.value)}><option value="">Select…</option>{whs.data?.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</select></div>
          <div><label htmlFor="vh" className="mb-1 block text-sm font-medium">Vehicle</label><select id="vh" className="input" value={veh} onChange={(e) => setVeh(e.target.value)}><option value="">Select…</option>{vehicles.data?.filter((v) => ['available', 'in_service'].includes(v.status)).map((v) => <option key={v.id} value={v.id}>{v.plate} · cap {v.capacityKg} kg</option>)}</select></div>
          <fieldset><legend className="mb-1 text-sm font-medium">Ready-for-dispatch shipments ({picked.length} selected, {picked.reduce((a, id) => a + (byId.get(id)?.weightKg ?? 0), 0)} kg)</legend>
            {ready.isLoading ? <Loading /> : !ready.data?.length ? <Empty>Nothing is ready for dispatch.</Empty> : (
              <ul className="max-h-64 space-y-1 overflow-y-auto">{ready.data.map((s) => <li key={s.id}><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} />{s.trackingNumber} · {s.recipientName} · {s.weightKg} kg</label></li>)}</ul>)}
          </fieldset>
          <div className="flex gap-2"><button className="btn btn-secondary" disabled={!wh || !veh || !picked.length || optimize.isPending} onClick={() => optimize.mutate(false)}>Preview</button><button className="btn btn-primary" disabled={!wh || !veh || !picked.length || optimize.isPending} onClick={() => optimize.mutate(true)}>{optimize.isPending ? 'Optimising…' : 'Optimise & save'}</button></div>
          {err && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{err}</div>}
          {msg && <div role="status" className="rounded bg-green-50 p-2 text-sm text-green-800">{msg}</div>}
        </section>
        <section className="card lg:col-span-2" aria-label="Result">
          <MapView markers={markers} lines={lines} height={300} />
          {result ? (
            <div className="mt-3 text-sm">
              <div className="flex flex-wrap gap-4"><span><b>{result.total_distance_km} km</b> road estimate</span><span><b>{Math.round(result.total_duration_min)} min</b> incl. service</span><span><b>{result.total_load_kg} kg</b> load</span></div>
              <table className="mt-2 w-full"><caption className="sr-only">Stop order</caption><thead><tr><th className="th">#</th><th className="th">Shipment</th><th className="th">Arrive</th><th className="th">Wait</th><th className="th">Leg</th></tr></thead>
                <tbody className="divide-y">{result.sequence.map((s: any, i: number) => <tr key={s.id}><td className="td">{i + 1}</td><td className="td">{byId.get(s.id)?.trackingNumber ?? s.id.slice(0, 8)}</td><td className="td">{fmtTime(s.arrival)}</td><td className="td">{s.wait_min} min</td><td className="td">{s.distance_from_prev_km} km</td></tr>)}</tbody></table>
              {result.unserved.length > 0 && <div role="alert" className="mt-2 rounded bg-amber-50 p-2 text-amber-900">Could not be served: {result.unserved.map((u: any) => `${byId.get(u.id)?.trackingNumber ?? u.id.slice(0, 8)} (${u.reason.replaceAll('_', ' ')})`).join(', ')}</div>}
              <p className="mt-2 text-xs text-slate-500"><b>Method:</b> {result.algorithm}. Distances are straight-line × {result.assumptions.road_factor} at {result.assumptions.avg_speed_kph} km/h; <b>no live traffic</b>. Heuristic — not guaranteed optimal.</p>
              {result.planId && (
                <div className="mt-3 flex items-end gap-2"><div><label htmlFor="drv" className="block text-xs text-slate-600">Assign whole route to driver</label><select id="drv" className="input" value={drv} onChange={(e) => setDrv(e.target.value)}><option value="">Select…</option>{drivers.data?.filter((d) => d.status !== 'off_duty').map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div><button className="btn btn-primary" disabled={!drv || assign.isPending} onClick={() => assign.mutate()}>Assign route</button></div>)}
            </div>
          ) : <p className="mt-3 text-sm text-slate-500">Choose a depot, vehicle and shipments, then preview the optimised order.</p>}
        </section>
      </div>
      <section className="card mt-4" aria-label="Saved plans"><h2 className="mb-2 font-medium">Recent plans</h2>
        {plans.isLoading ? <Loading /> : plans.error ? <ErrorBox error={plans.error} /> : !plans.data?.length ? <Empty>No plans yet.</Empty> : (
          <table className="w-full"><thead><tr><th className="th">Created</th><th className="th">Vehicle</th><th className="th">Stops</th><th className="th">Distance</th><th className="th">Status</th></tr></thead>
            <tbody className="divide-y">{plans.data.map((p) => <tr key={p.id}><td className="td">{fmt(p.created_at)}</td><td className="td">{p.plate}</td><td className="td">{p.stops}</td><td className="td">{p.total_distance_km} km</td><td className="td capitalize">{p.status}</td></tr>)}</tbody></table>)}
      </section>
    </>
  );
}
