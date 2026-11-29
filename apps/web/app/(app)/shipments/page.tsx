'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CreateShipmentModal } from '@/components/shipment';
import { Empty, ErrorBox, Loading, PageHeader, StatusBadge, fmt } from '@/components/ui';
import { api, session } from '@/lib/api';
import { STATUS_LABEL } from '@/lib/roles';

export default function ShipmentsPage() {
  const router = useRouter();
  const role = session.user!.role;
  const [status, setStatus] = useState(''); const [q, setQ] = useState(''); const [page, setPage] = useState(1); const [creating, setCreating] = useState(false);
  const params = new URLSearchParams({ page: String(page), limit: '15', ...(status ? { status } : {}), ...(q ? { q } : {}) });
  const list = useQuery({ queryKey: ['shipments', status, q, page], refetchInterval: 10_000, queryFn: () => api(`/shipments?${params}`) });
  const total = list.data?.meta?.total ?? 0;

  return (
    <>
      <PageHeader title="Shipments" subtitle="Orders, status and assignment" actions={role === 'dispatcher' && <button className="btn btn-primary" onClick={() => setCreating(true)}>New shipment</button>} />
      <div className="card mb-3 flex flex-wrap gap-3">
        <div><label htmlFor="q" className="mb-1 block text-xs font-medium text-slate-600">Search</label><input id="q" className="input" placeholder="Tracking no. or recipient" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        <div><label htmlFor="st" className="mb-1 block text-xs font-medium text-slate-600">Status</label>
          <select id="st" className="input" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      </div>
      {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} retry={() => list.refetch()} /> : !list.data!.data.length ? <Empty>No shipments match your filters.</Empty> : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full"><caption className="sr-only">Shipments</caption>
            <thead className="border-b"><tr><th className="th" scope="col">Tracking</th><th className="th" scope="col">Recipient</th><th className="th" scope="col">Status</th><th className="th" scope="col">Priority</th><th className="th" scope="col">Weight</th><th className="th" scope="col">Delivery by</th></tr></thead>
            <tbody className="divide-y">{list.data!.data.map((s: any) => (
              <tr key={s.id} className="hover:bg-slate-50"><td className="td font-medium"><Link className="text-blue-700 underline" href={`/shipments/${s.id}`}>{s.trackingNumber}</Link></td><td className="td">{s.recipientName}</td><td className="td"><StatusBadge status={s.status} /></td><td className="td capitalize">{s.priority}</td><td className="td">{s.weightKg} kg</td><td className="td">{fmt(s.windowEnd)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
        <span>{total} shipment(s)</span>
        <div className="flex gap-2"><button className="btn btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="self-center">Page {page}</span><button className="btn btn-secondary" disabled={page * 15 >= total} onClick={() => setPage(page + 1)}>Next</button></div>
      </div>
      {creating && <CreateShipmentModal onClose={() => setCreating(false)} onCreated={(id) => router.push(`/shipments/${id}`)} />}
    </>
  );
}
