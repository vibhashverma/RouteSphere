'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, describeError, session } from '@/lib/api';
import { STATUS_LABEL } from '@/lib/roles';
import { fieldErrors, shipmentSchema } from '@/lib/schemas';
import { ErrorBox, Field, inputProps, Loading, Modal, fmt, toLocalInput } from './ui';

export function Timeline({ shipmentId }: { shipmentId: string }) {
  const q = useQuery({ queryKey: ['history', shipmentId], queryFn: async () => (await api(`/shipments/${shipmentId}/history`)).data as any[] });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  return (
    <ol className="relative space-y-3 border-l border-slate-200 pl-4" aria-label="Status timeline">
      {q.data!.map((h) => (
        <li key={h.id} className="relative">
          <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-blue-600" />
          <div className="text-sm font-medium">{STATUS_LABEL[h.to] ?? h.to}</div>
          <div className="text-xs text-slate-500">{fmt(h.at)}{h.actor ? ` · ${h.actor.name}` : ''}{h.reason ? ` · ${h.reason}` : ''}</div>
        </li>
      ))}
    </ol>
  );
}

export function CreateShipmentModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const me = session.user!;
  const wh = useQuery({ queryKey: ['warehouses'], queryFn: async () => (await api('/warehouses')).data as any[] });
  const [f, setF] = useState({
    customerId: '', originWarehouseId: '', priority: 'normal', recipientName: '', deliveryAddress: '', deliveryLat: '12.9756', deliveryLng: '77.6068',
    windowStart: toLocalInput(new Date(Date.now() + 3600_000)), windowEnd: toLocalInput(new Date(Date.now() + 8 * 3600_000)), itemDescription: '', itemQuantity: '1', itemWeightKg: '',
  });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [formErr, setFormErr] = useState('');
  const [geoMsg, setGeoMsg] = useState('');
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const m = useMutation({
    mutationFn: async () => {
      const p = shipmentSchema.safeParse(f);
      if (!p.success) { setErrs(fieldErrors(p.error)); throw new Error('client-validation'); }
      setErrs({});
      const v = p.data;
      const r = await api('/shipments', { method: 'POST', headers: { 'Idempotency-Key': `ui-${crypto.randomUUID()}` }, body: {
        ...(me.role === 'dispatcher' ? { customerId: v.customerId } : {}), originWarehouseId: v.originWarehouseId, priority: v.priority, recipientName: v.recipientName,
        deliveryAddress: v.deliveryAddress, deliveryLat: v.deliveryLat, deliveryLng: v.deliveryLng, windowStart: new Date(v.windowStart).toISOString(), windowEnd: new Date(v.windowEnd).toISOString(),
        items: [{ description: v.itemDescription, quantity: v.itemQuantity, weightKg: v.itemWeightKg }],
      } });
      return r.data.id as string;
    },
    onSuccess: (id) => { qc.invalidateQueries({ queryKey: ['shipments'] }); onCreated(id); },
    onError: (e: any) => { if (e.message === 'client-validation') return; const d = describeError(e); setFormErr(d.message); setErrs(d.fields); },
  });

  async function geocode() {
    setGeoMsg('');
    try { const r = await api(`/maps/geocode?q=${encodeURIComponent(f.deliveryAddress)}`); setF({ ...f, deliveryLat: String(r.data.lat), deliveryLng: String(r.data.lng) }); setGeoMsg(`Located (mock geocoder, confidence ${r.data.confidence}). Check the coordinates.`); }
    catch (e) { setGeoMsg(describeError(e).message); }
  }

  return (
    <Modal title="New shipment" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); setFormErr(''); m.mutate(); }} className="grid gap-3 sm:grid-cols-2">
        {me.role === 'dispatcher' && <CustomerSelect value={f.customerId} onChange={(v) => setF({ ...f, customerId: v })} error={errs.customerId} />}
        <Field label="Origin warehouse" id="originWarehouseId" error={errs.originWarehouseId}>
          <select {...inputProps('originWarehouseId', errs.originWarehouseId)} value={f.originWarehouseId} onChange={set('originWarehouseId')}>
            <option value="">Select…</option>{wh.data?.map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}
          </select>
        </Field>
        <Field label="Recipient" id="recipientName" error={errs.recipientName}><input {...inputProps('recipientName', errs.recipientName)} value={f.recipientName} onChange={set('recipientName')} /></Field>
        <Field label="Priority" id="priority"><select {...inputProps('priority')} value={f.priority} onChange={set('priority')}>{['low', 'normal', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}</select></Field>
        <div className="sm:col-span-2">
          <Field label="Delivery address" id="deliveryAddress" error={errs.deliveryAddress}>
            <div className="flex gap-2"><input {...inputProps('deliveryAddress', errs.deliveryAddress)} value={f.deliveryAddress} onChange={set('deliveryAddress')} /><button type="button" className="btn btn-secondary shrink-0" onClick={geocode} disabled={f.deliveryAddress.length < 3}>Locate</button></div>
          </Field>
          {geoMsg && <p role="status" className="mt-1 text-xs text-slate-600">{geoMsg}</p>}
        </div>
        <Field label="Latitude" id="deliveryLat" error={errs.deliveryLat}><input {...inputProps('deliveryLat', errs.deliveryLat)} inputMode="decimal" value={f.deliveryLat} onChange={set('deliveryLat')} /></Field>
        <Field label="Longitude" id="deliveryLng" error={errs.deliveryLng}><input {...inputProps('deliveryLng', errs.deliveryLng)} inputMode="decimal" value={f.deliveryLng} onChange={set('deliveryLng')} /></Field>
        <Field label="Delivery window start" id="windowStart" error={errs.windowStart}><input {...inputProps('windowStart', errs.windowStart)} type="datetime-local" value={f.windowStart} onChange={set('windowStart')} /></Field>
        <Field label="Delivery window end" id="windowEnd" error={errs.windowEnd}><input {...inputProps('windowEnd', errs.windowEnd)} type="datetime-local" value={f.windowEnd} onChange={set('windowEnd')} /></Field>
        <Field label="Item description" id="itemDescription" error={errs.itemDescription}><input {...inputProps('itemDescription', errs.itemDescription)} value={f.itemDescription} onChange={set('itemDescription')} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantity" id="itemQuantity" error={errs.itemQuantity}><input {...inputProps('itemQuantity', errs.itemQuantity)} inputMode="numeric" value={f.itemQuantity} onChange={set('itemQuantity')} /></Field>
          <Field label="Weight / unit (kg)" id="itemWeightKg" error={errs.itemWeightKg}><input {...inputProps('itemWeightKg', errs.itemWeightKg)} inputMode="decimal" value={f.itemWeightKg} onChange={set('itemWeightKg')} /></Field>
        </div>
        {formErr && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700 sm:col-span-2">{formErr}</div>}
        <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={m.isPending}>{m.isPending ? 'Creating…' : 'Create shipment'}</button></div>
      </form>
    </Modal>
  );
}

function CustomerSelect({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  // customers are listed from existing shipments' customers (no dedicated user directory endpoint by design: least privilege)
  const q = useQuery({ queryKey: ['customers'], queryFn: async () => {
    const r = (await api('/shipments?limit=100')).data as any[]; const m = new Map<string, string>();
    r.forEach((s) => m.set(s.customerId, s.customerName)); return [...m.entries()];
  } });
  return (
    <Field label="Customer" id="customerId" error={error}>
      <select {...inputProps('customerId', error)} value={value} onChange={(e) => onChange(e.target.value)}><option value="">Select…</option>{q.data?.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
    </Field>
  );
}
