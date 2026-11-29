'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CreateShipmentModal } from '@/components/shipment';
import { Empty, ErrorBox, Loading, PageHeader, StatusBadge, fmt } from '@/components/ui';
import { api, describeError } from '@/lib/api';

export default function TrackPage() {
  const router = useRouter(); const [tn, setTn] = useState(''); const [err, setErr] = useState(''); const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['shipments', 'mine'], refetchInterval: 10_000, queryFn: async () => (await api('/shipments?limit=50')).data as any[] });
  async function search(e: React.FormEvent) {
    e.preventDefault(); setErr('');
    if (!tn.trim()) return setErr('Enter a tracking number');
    try { const r = await api(`/shipments/by-tracking/${encodeURIComponent(tn.trim())}`); router.push(`/track/${r.data.id}`); }
    catch (x) { setErr(describeError(x).message === 'Shipment not found' ? 'No shipment found with that tracking number on your account.' : describeError(x).message); }
  }
  return (
    <>
      <PageHeader title="Track your shipments" actions={<button className="btn btn-primary" onClick={() => setCreating(true)}>New shipment</button>} />
      <form onSubmit={search} className="card mb-4 flex flex-wrap items-end gap-2" role="search" aria-label="Find a shipment">
        <div className="min-w-60 flex-1"><label htmlFor="tn" className="mb-1 block text-sm font-medium">Tracking number</label><input id="tn" className="input" placeholder="e.g. RS26DEMO01" value={tn} onChange={(e) => setTn(e.target.value)} aria-invalid={!!err} aria-describedby={err ? 'tn-err' : undefined} /></div>
        <button className="btn btn-primary">Track</button>{err && <p id="tn-err" role="alert" className="w-full text-sm text-red-600">{err}</p>}
      </form>
      {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} retry={() => list.refetch()} /> : !list.data!.length ? <Empty>You have no shipments yet.</Empty> : (
        <ul className="grid gap-3 md:grid-cols-2">{list.data!.map((s) => (
          <li key={s.id} className="card"><div className="flex items-start justify-between"><Link className="font-semibold text-blue-700 underline" href={`/track/${s.id}`}>{s.trackingNumber}</Link><StatusBadge status={s.status} /></div><div className="mt-1 text-sm text-slate-600">To {s.recipientName}, {s.deliveryAddress}</div><div className="text-xs text-slate-500">Delivery window ends {fmt(s.windowEnd)}</div></li>))}</ul>
      )}
      {creating && <CreateShipmentModal onClose={() => setCreating(false)} onCreated={(id) => router.push(`/track/${id}`)} />}
    </>
  );
}
