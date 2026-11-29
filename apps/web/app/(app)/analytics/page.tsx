'use client';
import { useQuery } from '@tanstack/react-query';
import { ErrorBox, Loading, PageHeader, Stat } from '@/components/ui';
import { api, session } from '@/lib/api';

export default function AnalyticsPage() {
  const role = session.user!.role;
  const q = useQuery({ queryKey: ['summary'], queryFn: async () => (await api('/analytics/summary')).data });
  const t = useQuery({ queryKey: ['track-report'], enabled: role !== 'warehouse_operator', queryFn: async () => (await api('/analytics/tracking')).data });
  if (q.isLoading) return <Loading />; if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const d = q.data; const max = Math.max(1, ...d.volume.map((v: any) => v.n)); const pr = Object.fromEntries(d.byPriority.map((p: any) => [p.priority, p.n]));
  return (
    <>
      <PageHeader title="Analytics" subtitle="Delivery performance, fleet utilisation and driver results" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="On-time delivery" value={d.delivery.onTimeRate == null ? '—' : `${Math.round(d.delivery.onTimeRate * 100)}%`} hint={`${d.delivery.onTime}/${d.delivery.delivered} delivered in window`} />
        <Stat label="Avg order → delivery" value={`${d.delivery.avgHoursToDeliver} h`} />
        <Stat label="Fleet utilisation" value={`${Math.round(d.fleet.utilization * 100)}%`} hint={`${d.fleet.byStatus.in_service ?? 0} of ${d.fleet.total} in service`} />
        <Stat label="Delayed now" value={d.totals.delayed} tone={d.totals.delayed ? 'text-orange-600' : ''} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section className="card" aria-label="Volume"><h2 className="mb-3 font-medium">Shipment volume (14 days)</h2>
          <div className="flex h-40 items-end gap-1" role="img" aria-label="Bar chart of shipment volume">{d.volume.map((v: any) => <div key={v.day} className="flex flex-1 flex-col items-center justify-end"><span className="text-[10px] text-slate-500">{v.n || ''}</span><div className="w-full rounded-t bg-blue-500" style={{ height: `${(v.n / max) * 100}%`, minHeight: v.n ? 3 : 0 }} /><span className="mt-1 text-[10px] text-slate-400">{v.day.slice(5)}</span></div>)}</div></section>
        <section className="card" aria-label="Priority mix"><h2 className="mb-3 font-medium">Priority mix</h2>
          {['urgent', 'high', 'normal', 'low'].map((p) => { const n = pr[p] ?? 0; const tot = d.totals.shipments || 1; return <div key={p} className="mb-2 text-sm"><div className="flex justify-between capitalize"><span>{p}</span><span>{n}</span></div><div className="h-2 rounded bg-slate-200"><div className="h-2 rounded bg-indigo-500" style={{ width: `${(n / tot) * 100}%` }} /></div></div>; })}</section>
        <section className="card" aria-label="Driver performance"><h2 className="mb-2 font-medium">Driver performance</h2>
          <table className="w-full"><caption className="sr-only">Driver performance</caption><thead><tr><th className="th">Driver</th><th className="th">Active</th><th className="th">Delivered</th><th className="th">On time</th></tr></thead>
            <tbody className="divide-y">{d.drivers.map((x: any) => <tr key={x.name}><td className="td">{x.name}</td><td className="td">{x.active}</td><td className="td">{x.delivered}</td><td className="td">{x.delivered ? `${Math.round((x.on_time / x.delivered) * 100)}%` : '—'}</td></tr>)}</tbody></table></section>
        <section className="card" aria-label="Fleet and tracking"><h2 className="mb-2 font-medium">Fleet &amp; tracking</h2>
          <ul className="space-y-1 text-sm">{Object.entries(d.fleet.byStatus).map(([k, n]) => <li key={k} className="flex justify-between capitalize"><span>{k.replace('_', ' ')}</span><b>{n as number}</b></li>)}</ul>
          {t.data && <div className="mt-3 border-t pt-3 text-sm"><div className="flex justify-between"><span>Vehicles reporting</span><b>{t.data.vehicles_reporting}</b></div><div className="flex justify-between"><span>Live / stale</span><b>{t.data.live} / {t.data.stale}</b></div><div className="flex justify-between"><span>GPS events (last hour)</span><b>{t.data.events_last_hour}</b></div><div className="flex justify-between"><span>Avg speed (live)</span><b>{t.data.avg_speed_kph} km/h</b></div></div>}
          <div className="mt-3 border-t pt-3 text-sm"><div className="flex justify-between"><span>Maintenance due ≤ 14 days</span><b>{d.maintenance.upcoming}</b></div><div className="flex justify-between"><span>Overdue</span><b className={d.maintenance.overdue ? 'text-red-600' : ''}>{d.maintenance.overdue}</b></div></div></section>
      </div>
    </>
  );
}
