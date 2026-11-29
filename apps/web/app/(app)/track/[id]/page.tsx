'use client';
import { useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { Timeline } from '@/components/shipment';
import { ErrorBox, Loading, PageHeader, StatusBadge, fmt } from '@/components/ui';
import { API_URL, api, session } from '@/lib/api';

const MapView = dynamic(() => import('@/components/MapView'), { ssr: false, loading: () => <Loading label="Loading map…" /> });
const STEPS = ['created', 'processing', 'ready_for_dispatch', 'dispatched', 'in_transit', 'out_for_delivery', 'delivered'];
const STEP_LABEL: Record<string, string> = { created: 'Order placed', processing: 'Preparing', ready_for_dispatch: 'Ready to ship', dispatched: 'Dispatched', in_transit: 'On the way', out_for_delivery: 'Out for delivery', delivered: 'Delivered' };

export default function CustomerTracking() {
  const { id } = useParams<{ id: string }>();
  const q = useQuery({ queryKey: ['shipment', id], refetchInterval: 6_000, queryFn: async () => (await api(`/shipments/${id}`)).data });
  const loc = useQuery({ queryKey: ['loc', id], refetchInterval: 5_000, retry: false, queryFn: async () => (await api(`/tracking/shipments/${id}/location`)).data });
  const eta = useQuery({ queryKey: ['eta', id], refetchInterval: 15_000, retry: false, queryFn: async () => (await api(`/tracking/shipments/${id}/eta`)).data });
  const pod = useQuery({ queryKey: ['pod', id], enabled: q.data?.status === 'delivered', retry: false, queryFn: async () => (await api(`/shipments/${id}/pod`)).data });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const s = q.data;
  const idx = (() => { const m: Record<string, string> = { assigned: 'ready_for_dispatch', arrived_at_stop: 'in_transit', delayed: 'in_transit' }; const k = m[s.status] ?? s.status; return STEPS.indexOf(k); })();
  const failed = ['delivery_failed', 'cancelled', 'returned'].includes(s.status);
  const markers = [{ id: 'd', lat: s.deliveryLat, lng: s.deliveryLng, label: 'Delivery address', kind: 'stop' as const }, ...(loc.data ? [{ id: 'v', lat: loc.data.lat, lng: loc.data.lng, label: 'Your parcel (latest position)', kind: 'vehicle' as const }] : [])];
  return (
    <>
      <PageHeader title={`Shipment ${s.trackingNumber}`} subtitle={`Delivering to ${s.recipientName}, ${s.deliveryAddress}`} actions={<StatusBadge status={s.status} />} />
      <section className="card mb-4" aria-label="Progress">
        {failed ? <p role="status" className="text-sm text-red-700">This shipment is <b>{s.status.replace('_', ' ')}</b>. Contact support for next steps.</p> : (
          <ol className="flex items-center justify-between gap-1 overflow-x-auto" aria-label="Delivery progress">{STEPS.map((st, i) => (
            <li key={st} className="flex min-w-16 flex-1 flex-col items-center text-center" aria-current={i === idx ? 'step' : undefined}>
              <span className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${i <= idx ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-500'}`}>{i < idx ? '✓' : i + 1}</span><span className={`mt-1 text-[11px] ${i === idx ? 'font-semibold' : 'text-slate-500'}`}>{STEP_LABEL[st]}</span></li>))}</ol>)}
        {s.status === 'delayed' && <p role="status" className="mt-3 rounded bg-orange-50 p-2 text-sm text-orange-800">Your delivery is running late. We&apos;re sorry — the ETA below is our latest estimate.</p>}
      </section>
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="card lg:col-span-2" aria-label="Live map"><div className="mb-2 flex items-center justify-between"><h2 className="font-medium">Current location</h2><span className="text-xs text-slate-500">{loc.data ? `Updated ${fmt(loc.data.recordedAt)}` : 'Not available yet'}</span></div><MapView markers={markers} height={320} />
          <p className="mt-2 text-sm">{eta.data ? <>Estimated arrival <b>{fmt(eta.data.eta)}</b> <span className="text-slate-500">({eta.data.confidence} confidence — estimate only, no live traffic)</span></> : 'ETA will appear once your shipment is on the road.'}</p></section>
        <section className="card" aria-label="Timeline"><h2 className="mb-3 font-medium">Timeline</h2><Timeline shipmentId={id} /></section>
      </div>
      {pod.data && <section className="card mt-4" aria-label="Proof of delivery"><h2 className="mb-1 font-medium">Proof of delivery</h2><p className="text-sm">Received by <b>{pod.data.recipientName}</b> on {fmt(pod.data.deliveredAt)}.</p>{pod.data.hasPhoto && <Photo id={id} />}</section>}
    </>
  );
}
function Photo({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['pod-photo', id], queryFn: async () => { const r = await fetch(`${API_URL}/shipments/${id}/pod/photo`, { headers: { authorization: `Bearer ${session.token}` } }); if (!r.ok) throw new Error('x'); return URL.createObjectURL(await r.blob()); } });
  // eslint-disable-next-line @next/next/no-img-element
  return q.data ? <img src={q.data} alt="Photo taken at delivery" className="mt-2 max-h-48 rounded border" /> : null;
}
