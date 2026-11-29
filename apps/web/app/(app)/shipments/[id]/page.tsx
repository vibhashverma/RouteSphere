'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Timeline } from '@/components/shipment';
import { ErrorBox, Loading, PageHeader, StatusBadge, fmt } from '@/components/ui';
import { API_URL, api, describeError, session } from '@/lib/api';
import { STATUS_LABEL } from '@/lib/roles';

const MapView = dynamic(() => import('@/components/MapView'), { ssr: false, loading: () => <Loading label="Loading map…" /> });

export default function ShipmentDetail() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const role = session.user!.role;
  const [err, setErr] = useState('');
  const q = useQuery({ queryKey: ['shipment', id], refetchInterval: 8_000, queryFn: async () => (await api(`/shipments/${id}`)).data });
  const loc = useQuery({ queryKey: ['loc', id], refetchInterval: 5_000, retry: false, queryFn: async () => (await api(`/tracking/shipments/${id}/location`)).data });
  const eta = useQuery({ queryKey: ['eta', id], refetchInterval: 15_000, retry: false, queryFn: async () => (await api(`/tracking/shipments/${id}/eta`)).data });
  const pod = useQuery({ queryKey: ['pod', id], enabled: q.data?.status === 'delivered' && role !== 'warehouse_operator', retry: false, queryFn: async () => (await api(`/shipments/${id}/pod`)).data });
  const move = useMutation({
    mutationFn: (to: string) => api(`/shipments/${id}/status`, { method: 'POST', body: { to, reason: to === 'cancelled' ? 'Cancelled by dispatcher' : undefined } }),
    onSuccess: () => { setErr(''); qc.invalidateQueries({ queryKey: ['shipment', id] }); qc.invalidateQueries({ queryKey: ['history', id] }); },
    onError: (e) => setErr(describeError(e).message),
  });
  const label = useMutation({ mutationFn: () => api(`/shipments/${id}/label`, { method: 'POST' }), onSuccess: (r) => setErr(`Label created (MOCK carrier): ${r.data.carrier_ref}`), onError: (e) => setErr(describeError(e).message) });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const s = q.data;
  const showLoc = loc.data && !loc.error;
  const markers = [
    { id: 'dest', lat: s.deliveryLat, lng: s.deliveryLng, label: `Delivery: ${s.deliveryAddress}`, kind: 'stop' as const },
    ...(showLoc ? [{ id: 'veh', lat: loc.data.lat, lng: loc.data.lng, label: 'Vehicle (latest fix)', kind: 'vehicle' as const }] : []),
  ];

  return (
    <>
      <PageHeader title={s.trackingNumber} subtitle={`${s.recipientName} · ${s.deliveryAddress}`} actions={<StatusBadge status={s.status} />} />
      {err && <div role="status" className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">{err}</div>}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <section className="card" aria-label="Details">
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div><dt className="text-slate-500">Priority</dt><dd className="capitalize">{s.priority}</dd></div>
              <div><dt className="text-slate-500">Weight</dt><dd>{s.weightKg} kg</dd></div>
              <div><dt className="text-slate-500">Window</dt><dd>{fmt(s.windowStart)} → {fmt(s.windowEnd)}</dd></div>
              <div><dt className="text-slate-500">Vehicle</dt><dd>{s.assignment?.plate ?? s.assignment?.vehiclePlate ?? '—'}</dd></div>
              {s.assignment?.driver_name && <div><dt className="text-slate-500">Driver</dt><dd>{s.assignment.driver_name}</dd></div>}
              <div><dt className="text-slate-500">ETA</dt><dd>{eta.data ? <>{fmt(eta.data.eta)} <span className={eta.data.late ? 'text-orange-600' : 'text-slate-500'}>({eta.data.confidence} confidence{eta.data.late ? ', after window' : ''})</span></> : '—'}</dd></div>
            </dl>
            {eta.data && <p className="mt-2 text-xs text-slate-500">{eta.data.basis}</p>}
            <h3 className="mb-1 mt-4 text-sm font-medium">Items</h3>
            <ul className="text-sm">{s.items.map((i: any) => <li key={i.id}>{i.quantity} × {i.description} ({i.weight_kg} kg)</li>)}</ul>
          </section>
          <section className="card" aria-label="Map"><div className="mb-2 flex items-center justify-between"><h2 className="font-medium">Location</h2><span className="text-xs text-slate-500">{showLoc ? `Last fix ${fmt(loc.data.recordedAt)}` : 'No live location'}</span></div><MapView markers={markers} height={300} /></section>
          {pod.data && (
            <section className="card" aria-label="Proof of delivery">
              <h2 className="mb-2 font-medium">Proof of delivery</h2>
              <p className="text-sm">Received by <b>{pod.data.recipientName}</b> at {fmt(pod.data.deliveredAt)}{pod.data.notes ? ` — ${pod.data.notes}` : ''}</p>
              {pod.data.hasPhoto && <PodPhoto id={id} />}
            </section>
          )}
        </div>
        <div className="space-y-4">
          <section className="card" aria-label="Actions">
            <h2 className="mb-2 font-medium">Actions</h2>
            <div className="flex flex-wrap gap-2">
              {s.allowedNext.filter((n: string) => n !== 'delivered').map((n: string) => <button key={n} className={`btn ${n === 'cancelled' || n === 'delivery_failed' ? 'btn-danger' : 'btn-secondary'}`} disabled={move.isPending} onClick={() => move.mutate(n)}>{STATUS_LABEL[n]}</button>)}
              {(role === 'dispatcher' || role === 'warehouse_operator') && <button className="btn btn-secondary" onClick={() => label.mutate()}>Create label (mock)</button>}
              {!s.allowedNext.length && role !== 'customer' && <p className="text-sm text-slate-500">No actions available for your role in this state.</p>}
              {role === 'customer' && <p className="text-sm text-slate-500">Tracking only.</p>}
            </div>
          </section>
          <section className="card" aria-label="History"><h2 className="mb-3 font-medium">Status history</h2><Timeline shipmentId={id} /></section>
        </div>
      </div>
    </>
  );
}

/** The photo endpoint needs the bearer token, so it is fetched as a blob (never a public URL). */
function PodPhoto({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['pod-photo', id], queryFn: async () => { const r = await fetch(`${API_URL}/shipments/${id}/pod/photo`, { headers: { authorization: `Bearer ${session.token}` } }); if (!r.ok) throw new Error('photo'); return URL.createObjectURL(await r.blob()); } });
  if (!q.data) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={q.data} alt="Delivery proof" className="mt-2 max-h-48 rounded border" />;
}
