'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Empty, ErrorBox, Field, Loading, Modal, PageHeader, StatusBadge, fmt, inputProps } from '@/components/ui';
import { api, describeError } from '@/lib/api';
import { podSchema, fieldErrors } from '@/lib/schemas';

const km = (a: [number, number], b: [number, number]) => { const r = (d: number) => (d * Math.PI) / 180; const h = Math.sin(r(b[0] - a[0]) / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(r(b[1] - a[1]) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };

export default function DriverPage() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState(''); const [pod, setPod] = useState<any>(null); const [fail, setFail] = useState<any>(null);
  const jobs = useQuery({ queryKey: ['mine'], refetchInterval: 8_000, queryFn: async () => (await api('/routes/mine')).data as any[] });
  const done = useQuery({ queryKey: ['mine-done'], queryFn: async () => (await api('/shipments?status=delivered&limit=5')).data as any[] });
  const move = useMutation({
    mutationFn: (a: { id: string; to: string; reason?: string }) => api(`/shipments/${a.id}/status`, { method: 'POST', body: { to: a.to, reason: a.reason } }),
    onSuccess: () => { setMsg(''); setFail(null); qc.invalidateQueries({ queryKey: ['mine'] }); }, onError: (e) => setMsg(describeError(e).message),
  });
  const first = jobs.data?.find((j) => j.status !== 'delivered');

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title="My deliveries" subtitle="Your assigned route, in order" />
      {msg && <div role="alert" className="mb-3 rounded bg-red-50 p-2 text-sm text-red-700">{msg}</div>}
      {first && <GpsPanel job={first} />}
      {jobs.isLoading ? <Loading /> : jobs.error ? <ErrorBox error={jobs.error} retry={() => jobs.refetch()} /> : !jobs.data!.length ? <Empty>No active deliveries. Enjoy the break.</Empty> : (
        <ol className="space-y-3">{jobs.data!.map((j, i) => (
          <li key={j.id} className="card">
            <div className="flex items-start justify-between"><div><div className="text-xs text-slate-500">Stop {j.seq ?? i + 1}</div><div className="font-semibold">{j.recipient_name}</div><div className="text-sm text-slate-600">{j.delivery_address}</div><div className="text-xs text-slate-500">{j.tracking_number} · {j.weight_kg} kg · due {fmt(j.window_end)}</div></div><StatusBadge status={j.status} /></div>
            <div className="mt-3 flex flex-wrap gap-2">
              <a className="btn btn-secondary" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/directions?to=${j.delivery_lat}%2C${j.delivery_lng}`}>Navigate</a>
              {j.status === 'dispatched' && <button className="btn btn-primary" disabled={move.isPending} onClick={() => move.mutate({ id: j.id, to: 'in_transit' })}>Start trip</button>}
              {j.status === 'in_transit' && <button className="btn btn-primary" disabled={move.isPending} onClick={() => move.mutate({ id: j.id, to: 'arrived_at_stop' })}>I&apos;ve arrived</button>}
              {j.status === 'delayed' && <button className="btn btn-secondary" disabled={move.isPending} onClick={() => move.mutate({ id: j.id, to: 'in_transit', reason: 'Back on route' })}>Back on route</button>}
              {['arrived_at_stop', 'out_for_delivery'].includes(j.status) && <button className="btn btn-primary" onClick={() => setPod(j)}>Complete delivery</button>}
              {['arrived_at_stop', 'out_for_delivery', 'delayed'].includes(j.status) && <button className="btn btn-danger" onClick={() => setFail(j)}>Report problem</button>}
            </div>
          </li>))}</ol>
      )}
      {!!done.data?.length && <section className="mt-6"><h2 className="mb-2 text-sm font-medium text-slate-600">Recently delivered</h2><ul className="text-sm text-slate-600">{done.data.map((d) => <li key={d.id}>✓ {d.trackingNumber} · {d.recipientName}</li>)}</ul></section>}
      {pod && <PodModal job={pod} onClose={() => setPod(null)} onDone={() => { setPod(null); qc.invalidateQueries({ queryKey: ['mine'] }); qc.invalidateQueries({ queryKey: ['mine-done'] }); }} />}
      {fail && <FailModal job={fail} busy={move.isPending} onClose={() => setFail(null)} onSubmit={(reason) => move.mutate({ id: fail.id, to: 'delivery_failed', reason })} />}
    </div>
  );
}

/** Simulated GPS: moves toward the current stop and posts events to the API (server verifies this driver owns the vehicle). */
function GpsPanel({ job }: { job: any }) {
  const [on, setOn] = useState(false); const [last, setLast] = useState(''); const pos = useRef<[number, number] | null>(null); const n = useRef(0);
  useEffect(() => {
    if (!on) return;
    const tick = async () => {
      const target: [number, number] = [job.delivery_lat, job.delivery_lng];
      if (!pos.current) { const l = await api(`/tracking/shipments/${job.id}/location`).catch(() => null); pos.current = l?.data ? [l.data.lat, l.data.lng] : [target[0] - 0.02, target[1] - 0.02]; }
      const rem = km(pos.current, target); const step = 0.08; const f = rem <= step ? 1 : step / rem;
      pos.current = [pos.current[0] + (target[0] - pos.current[0]) * f, pos.current[1] + (target[1] - pos.current[1]) * f];
      try { const r = await api('/tracking/events', { method: 'POST', body: { eventId: `ui-${Date.now()}-${n.current++}`, shipmentId: job.id, lat: +pos.current[0].toFixed(6), lng: +pos.current[1].toFixed(6), speedKph: 40, recordedAt: new Date().toISOString(), source: 'simulator' } }); setLast(`Sent ${new Date().toLocaleTimeString()} · ${r.data.status}`); }
      catch (e) { setLast(describeError(e).message); }
    };
    tick(); const t = setInterval(tick, 3000); return () => clearInterval(t);
  }, [on, job.id, job.delivery_lat, job.delivery_lng]);
  return (
    <section className="card mb-3 flex items-center justify-between" aria-label="GPS simulation">
      <div><div className="text-sm font-medium">GPS (simulated)</div><div className="text-xs text-slate-500" role="status">{on ? last || 'Starting…' : 'Not sharing location'}</div></div>
      <button className={`btn ${on ? 'btn-secondary' : 'btn-primary'}`} onClick={() => setOn(!on)} aria-pressed={on}>{on ? 'Stop' : 'Start GPS simulation'}</button>
    </section>
  );
}

function PodModal({ job, onClose, onDone }: { job: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ recipientName: job.recipient_name as string, notes: '' }); const [file, setFile] = useState<File | null>(null); const [errs, setErrs] = useState<Record<string, string>>({}); const [formErr, setFormErr] = useState('');
  const m = useMutation({
    mutationFn: async () => {
      const p = podSchema.safeParse(f); if (!p.success) { setErrs(fieldErrors(p.error)); throw new Error('cv'); }
      let photo = {};
      if (file) {
        if (!['image/png', 'image/jpeg'].includes(file.type)) { setErrs({ photo: 'Photo must be a PNG or JPEG' }); throw new Error('cv'); }
        if (file.size > 2 * 1024 * 1024) { setErrs({ photo: 'Photo must be under 2 MB' }); throw new Error('cv'); }
        const b64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
        photo = { photoBase64: b64, photoMime: file.type };
      }
      return api(`/shipments/${job.id}/pod`, { method: 'POST', body: { ...p.data, notes: p.data.notes || undefined, lat: job.delivery_lat, lng: job.delivery_lng, ...photo } });
    },
    onSuccess: onDone, onError: (e: any) => { if (e.message === 'cv') return; setFormErr(describeError(e).message); },
  });
  return (
    <Modal title="Proof of delivery" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); setErrs({}); setFormErr(''); m.mutate(); }} className="space-y-3">
        <Field label="Received by" id="recipientName" error={errs.recipientName}><input {...inputProps('recipientName', errs.recipientName)} value={f.recipientName} onChange={(e) => setF({ ...f, recipientName: e.target.value })} /></Field>
        <Field label="Notes (optional)" id="notes" error={errs.notes}><input {...inputProps('notes', errs.notes)} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <Field label="Photo (optional, PNG/JPEG ≤ 2 MB)" id="photo" error={errs.photo}><input id="photo" type="file" accept="image/png,image/jpeg" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        {formErr && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formErr}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={m.isPending}>{m.isPending ? 'Saving…' : 'Confirm delivery'}</button></div>
      </form>
    </Modal>
  );
}

function FailModal({ job, onClose, onSubmit, busy }: { job: any; onClose: () => void; onSubmit: (reason: string) => void; busy: boolean }) {
  const [reason, setReason] = useState('Recipient not available'); const [other, setOther] = useState('');
  return (
    <Modal title={`Report problem — ${job.tracking_number}`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(reason === 'Other' ? other || 'Other' : reason); }} className="space-y-3">
        <Field label="Reason" id="reason"><select {...inputProps('reason')} value={reason} onChange={(e) => setReason(e.target.value)}>{['Recipient not available', 'Address not found', 'Access denied', 'Damaged goods', 'Other'].map((r) => <option key={r}>{r}</option>)}</select></Field>
        {reason === 'Other' && <Field label="Details" id="other"><input {...inputProps('other')} value={other} onChange={(e) => setOther(e.target.value)} maxLength={300} /></Field>}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-danger" disabled={busy}>Mark delivery failed</button></div>
      </form>
    </Modal>
  );
}
