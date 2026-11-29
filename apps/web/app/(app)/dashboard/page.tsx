'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ErrorBox, Loading, PageHeader, Stat, StatusBadge, fmt } from '@/components/ui';
import { api, session } from '@/lib/api';

export default function Dashboard() {
  const role = session.user?.role;
  const s = useQuery({ queryKey: ['summary'], refetchInterval: 10_000, queryFn: async () => (await api('/analytics/summary')).data });
  const delayed = useQuery({ queryKey: ['shipments', 'delayed'], enabled: role === 'dispatcher' || role === 'warehouse_operator', refetchInterval: 10_000, queryFn: async () => (await api('/shipments?status=delayed&limit=5')).data as any[] });
  const notes = useQuery({ queryKey: ['recent-notes'], refetchInterval: 15_000, queryFn: async () => (await api('/notifications?channel=in_app&limit=6')).data as any[] });
  const track = useQuery({ queryKey: ['track-report'], enabled: role === 'dispatcher' || role === 'fleet_admin', refetchInterval: 10_000, queryFn: async () => (await api('/analytics/tracking')).data });

  if (s.isLoading) return <Loading />;
  if (s.error) return <ErrorBox error={s.error} retry={() => s.refetch()} />;
  const d = s.data;
  const max = Math.max(1, ...d.volume.map((v: any) => v.n));
  return (
    <>
      <PageHeader title="Operations dashboard" subtitle="Live overview — refreshes every 10 seconds" />
      <section aria-label="Key figures" className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <Stat label="Total shipments" value={d.totals.shipments} />
        <Stat label="Active" value={d.totals.active} tone="text-blue-700" />
        <Stat label="Delivered" value={d.totals.delivered} tone="text-green-700" />
        <Stat label="Delayed" value={d.totals.delayed} tone={d.totals.delayed ? 'text-orange-600' : ''} />
        <Stat label="Pending dispatch" value={d.totals.pendingDispatch} />
        <Stat label="On-time rate" value={d.delivery.onTimeRate == null ? '—' : `${Math.round(d.delivery.onTimeRate * 100)}%`} hint={`${d.delivery.delivered} delivered`} />
        <Stat label="Available vehicles" value={d.fleet.byStatus.available ?? 0} />
        <Stat label="Vehicles in service" value={d.fleet.byStatus.in_service ?? 0} tone="text-blue-700" />
        <Stat label="In maintenance" value={d.fleet.byStatus.maintenance ?? 0} tone="text-amber-700" />
        <Stat label="Fleet utilization" value={`${Math.round(d.fleet.utilization * 100)}%`} />
        <Stat label="Maintenance due ≤14d" value={d.maintenance.upcoming} hint={d.maintenance.overdue ? `${d.maintenance.overdue} overdue` : undefined} tone={d.maintenance.overdue ? 'text-red-600' : ''} />
        {track.data && <Stat label="Vehicles reporting GPS" value={`${track.data.live}/${track.data.vehicles_reporting}`} hint={`${track.data.stale} stale`} />}
      </section>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <section className="card lg:col-span-2" aria-label="Shipment volume">
          <h2 className="mb-3 font-medium">Shipments created — last 14 days</h2>
          <div className="flex h-36 items-end gap-1" role="img" aria-label={`Bar chart of shipments per day, peak ${max}`}>
            {d.volume.map((v: any) => <div key={v.day} className="flex flex-1 flex-col items-center justify-end"><div className="w-full rounded-t bg-blue-500" style={{ height: `${(v.n / max) * 100}%`, minHeight: v.n ? 3 : 0 }} title={`${v.day}: ${v.n}`} /><span className="mt-1 text-[10px] text-slate-400">{v.day.slice(8)}</span></div>)}
          </div>
        </section>
        <section className="card" aria-label="Alerts">
          <h2 className="mb-2 font-medium">Alerts</h2>
          {delayed.data?.length ? <ul className="space-y-2">{delayed.data.map((x) => <li key={x.id} className="text-sm"><Link className="font-medium text-blue-700 underline" href={`/shipments/${x.id}`}>{x.trackingNumber}</Link> <StatusBadge status="delayed" /><div className="text-xs text-slate-500">due {fmt(x.windowEnd)}</div></li>)}</ul> : <p className="text-sm text-slate-500">No delayed shipments.</p>}
          {d.maintenance.overdue > 0 && <p className="mt-2 text-sm text-red-700">⚠ {d.maintenance.overdue} overdue maintenance item(s)</p>}
        </section>
        <section className="card lg:col-span-2" aria-label="Status breakdown">
          <h2 className="mb-2 font-medium">By status</h2>
          <div className="flex flex-wrap gap-2">{Object.entries(d.byStatus).map(([k, n]) => <span key={k} className="flex items-center gap-1 text-sm"><StatusBadge status={k} /><b>{n as number}</b></span>)}</div>
        </section>
        <section className="card" aria-label="Recent events">
          <h2 className="mb-2 font-medium">Recent events</h2>
          {notes.data?.length ? <ul className="space-y-1.5">{notes.data.map((n) => <li key={n.id} className="text-sm">{n.title}<div className="text-xs text-slate-500">{n.body} · {fmt(n.created_at)}</div></li>)}</ul> : <p className="text-sm text-slate-500">Nothing yet.</p>}
        </section>
      </div>
    </>
  );
}
