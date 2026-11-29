'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Empty, ErrorBox, Loading, PageHeader, StatusBadge, fmt } from '@/components/ui';
import { api, describeError, session } from '@/lib/api';

export default function WarehousePage() {
  const user = session.user!; const qc = useQueryClient();
  const [wid, setWid] = useState(user.warehouseId ?? ''); const [msg, setMsg] = useState('');
  const whs = useQuery({ queryKey: ['warehouses'], queryFn: async () => (await api('/warehouses')).data as any[] });
  const id = wid || whs.data?.[0]?.id;
  const q = useQuery({ queryKey: ['wh-queue', id], enabled: !!id, refetchInterval: 8_000, queryFn: async () => (await api(`/warehouses/${id}/queue`)).data });
  const move = useMutation({ mutationFn: (a: { id: string; to: string }) => api(`/shipments/${a.id}/status`, { method: 'POST', body: { to: a.to } }), onSuccess: () => { setMsg(''); qc.invalidateQueries({ queryKey: ['wh-queue'] }); }, onError: (e) => setMsg(describeError(e).message) });
  const cols: [string, string, string | null][] = [['incoming', 'Incoming (new orders)', 'processing'], ['processing', 'Processing', 'ready_for_dispatch'], ['readyForDispatch', 'Ready for dispatch', null], ['outgoing', 'Outgoing (assigned / dispatched)', null], ['returns', 'Failed deliveries / returns', null]];
  const btn: Record<string, string> = { processing: 'Start processing', ready_for_dispatch: 'Mark ready' };

  return (
    <>
      <PageHeader title="Warehouse dashboard" subtitle={whs.data?.find((w) => w.id === id)?.name} actions={user.role === 'dispatcher' && <><label htmlFor="w" className="sr-only">Warehouse</label><select id="w" className="input" value={id ?? ''} onChange={(e) => setWid(e.target.value)}>{whs.data?.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></>} />
      {msg && <div role="alert" className="mb-3 rounded bg-red-50 p-2 text-sm text-red-700">{msg}</div>}
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          {cols.map(([k, title, next]) => (
            <section key={k} className="card" aria-label={title}><h2 className="mb-2 flex items-center justify-between text-sm font-medium">{title}<span className="rounded-full bg-slate-100 px-2 text-xs">{q.data[k].length}</span></h2>
              {!q.data[k].length ? <Empty>Empty</Empty> : <ul className="space-y-2">{q.data[k].map((s: any) => (
                <li key={s.id} className="rounded-md border p-2 text-sm"><Link className="font-medium text-blue-700 underline" href={`/shipments/${s.id}`}>{s.tracking_number}</Link><div className="text-xs text-slate-500">{s.recipient_name} · {s.weight_kg} kg · <span className="capitalize">{s.priority}</span></div><div className="text-xs text-slate-500">due {fmt(s.window_end)}</div>
                  <div className="mt-1 flex items-center justify-between"><StatusBadge status={s.status} />{next && user.role !== 'dispatcher' && <button className="btn btn-primary px-2 py-1 text-xs" disabled={move.isPending} onClick={() => move.mutate({ id: s.id, to: next })}>{btn[next]}</button>}</div></li>))}</ul>}
            </section>))}
        </div>
      )}
    </>
  );
}
