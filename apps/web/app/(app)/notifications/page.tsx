'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Empty, ErrorBox, Loading, PageHeader, fmt } from '@/components/ui';
import { api } from '@/lib/api';

export default function NotificationsPage() {
  const qc = useQueryClient(); const [channel, setChannel] = useState('in_app'); const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['notifications', channel, page], refetchInterval: 15_000, queryFn: () => api(`/notifications?channel=${channel}&page=${page}&limit=20`) });
  const read = useMutation({ mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['notifications'] }); qc.invalidateQueries({ queryKey: ['unread'] }); } });
  const total = q.data?.meta?.total ?? 0;
  return (
    <>
      <PageHeader title="Notifications" subtitle="In-app alerts and email delivery history" actions={<><label htmlFor="ch" className="sr-only">Channel</label><select id="ch" className="input" value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1); }}><option value="in_app">In-app</option><option value="email">Email (mock provider)</option></select></>} />
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : !q.data!.data.length ? <Empty>No notifications.</Empty> : (
        <ul className="space-y-2">{q.data!.data.map((n: any) => (
          <li key={n.id} className={`card flex items-start justify-between gap-3 ${n.read_at || channel === 'email' ? '' : 'border-blue-300 bg-blue-50'}`}>
            <div><div className="text-sm font-medium">{n.title}</div><div className="text-sm text-slate-600">{n.body}</div><div className="text-xs text-slate-400">{fmt(n.created_at)}{channel === 'email' && ` · ${n.status}${n.attempts ? ` after ${n.attempts} attempt(s)` : ''}`}</div>
              {n.shipment_id && <Link className="text-xs text-blue-700 underline" href={`/shipments/${n.shipment_id}`}>View shipment</Link>}</div>
            {channel === 'in_app' && !n.read_at && <button className="btn btn-secondary shrink-0" onClick={() => read.mutate(n.id)}>Mark read</button>}
          </li>))}</ul>
      )}
      <div className="mt-3 flex justify-end gap-2 text-sm"><button className="btn btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button className="btn btn-secondary" disabled={page * 20 >= total} onClick={() => setPage(page + 1)}>Next</button></div>
    </>
  );
}
