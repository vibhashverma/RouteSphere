'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Empty, ErrorBox, Field, Loading, Modal, PageHeader, fmt, inputProps } from '@/components/ui';
import { api, describeError, session } from '@/lib/api';
import { fieldErrors, vehicleSchema } from '@/lib/schemas';

type Tab = 'vehicles' | 'drivers' | 'maintenance';
const tone: Record<string, string> = { available: 'bg-green-100 text-green-800', in_service: 'bg-blue-100 text-blue-800', maintenance: 'bg-amber-100 text-amber-800', retired: 'bg-slate-200 text-slate-600', on_duty: 'bg-blue-100 text-blue-800', off_duty: 'bg-slate-200 text-slate-600', scheduled: 'bg-indigo-100 text-indigo-800', in_progress: 'bg-amber-100 text-amber-800', completed: 'bg-green-100 text-green-800', cancelled: 'bg-slate-200 text-slate-600' };
const Pill = ({ s }: { s: string }) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone[s] ?? ''}`}>{s.replace('_', ' ')}</span>;

export default function FleetPage() {
  const admin = session.user!.role === 'fleet_admin';
  const [tab, setTab] = useState<Tab>('vehicles');
  const [modal, setModal] = useState<null | 'vehicle' | 'driver' | { maint: string }>(null);
  return (
    <>
      <PageHeader title="Fleet management" subtitle={admin ? 'Vehicles, drivers and maintenance' : 'Read-only view (fleet administrators manage the fleet)'}
        actions={admin && <>{tab === 'vehicles' && <button className="btn btn-primary" onClick={() => setModal('vehicle')}>Add vehicle</button>}{tab === 'drivers' && <button className="btn btn-primary" onClick={() => setModal('driver')}>Add driver</button>}</>} />
      <div role="tablist" aria-label="Fleet sections" className="mb-3 flex gap-1 border-b">
        {(['vehicles', 'drivers', 'maintenance'] as Tab[]).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-4 py-2 text-sm capitalize ${tab === t ? 'border-blue-600 font-medium text-blue-700' : 'border-transparent text-slate-600'}`}>{t}</button>)}
      </div>
      {tab === 'vehicles' && <Vehicles admin={admin} onMaint={(id) => setModal({ maint: id })} />}
      {tab === 'drivers' && <Drivers />}
      {tab === 'maintenance' && <Maintenance admin={admin} />}
      {modal === 'vehicle' && <VehicleModal onClose={() => setModal(null)} />}
      {modal === 'driver' && <DriverModal onClose={() => setModal(null)} />}
      {modal && typeof modal === 'object' && <MaintModal vehicleId={modal.maint} onClose={() => setModal(null)} />}
    </>
  );
}

function Vehicles({ admin, onMaint }: { admin: boolean; onMaint: (id: string) => void }) {
  const q = useQuery({ queryKey: ['vehicles'], refetchInterval: 10_000, queryFn: async () => (await api('/fleet/vehicles?limit=100')).data as any[] });
  if (q.isLoading) return <Loading />; if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  if (!q.data!.length) return <Empty>No vehicles yet.</Empty>;
  return (
    <div className="card overflow-x-auto p-0"><table className="w-full"><caption className="sr-only">Vehicles</caption>
      <thead className="border-b"><tr>{['Plate', 'Type', 'Status', 'Capacity', 'Load', 'Next maintenance', ''].map((h) => <th key={h} className="th" scope="col">{h}</th>)}</tr></thead>
      <tbody className="divide-y">{q.data!.map((v) => (
        <tr key={v.id}><td className="td font-medium">{v.plate}</td><td className="td capitalize">{v.type}</td><td className="td"><Pill s={v.status} /></td><td className="td">{v.capacityKg} kg</td>
          <td className="td"><div className="h-2 w-24 rounded bg-slate-200" role="img" aria-label={`${Math.round((v.loadKg / v.capacityKg) * 100)}% loaded`}><div className="h-2 rounded bg-blue-500" style={{ width: `${Math.min(100, (v.loadKg / v.capacityKg) * 100)}%` }} /></div><span className="text-xs text-slate-500">{v.loadKg} kg</span></td>
          <td className="td">{v.nextMaintenance ? new Date(v.nextMaintenance).toLocaleDateString() : '—'}</td><td className="td">{admin && <button className="btn btn-secondary" onClick={() => onMaint(v.id)}>Schedule service</button>}</td></tr>
      ))}</tbody></table></div>
  );
}

function Drivers() {
  const q = useQuery({ queryKey: ['drivers'], refetchInterval: 10_000, queryFn: async () => (await api('/fleet/drivers?limit=100')).data as any[] });
  if (q.isLoading) return <Loading />; if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  return (
    <div className="card overflow-x-auto p-0"><table className="w-full"><caption className="sr-only">Drivers</caption>
      <thead className="border-b"><tr>{['Name', 'Licence (synthetic)', 'Expires', 'Status', 'Vehicle', 'Active jobs', 'Completed'].map((h) => <th key={h} className="th" scope="col">{h}</th>)}</tr></thead>
      <tbody className="divide-y">{q.data!.map((d) => {
        const expired = new Date(d.licenseExpiry) < new Date();
        return <tr key={d.id}><td className="td font-medium">{d.name}<div className="text-xs text-slate-500">{d.email}</div></td><td className="td">{d.licenseNo}</td><td className={`td ${expired ? 'font-medium text-red-600' : ''}`}>{new Date(d.licenseExpiry).toLocaleDateString()}{expired && ' (expired)'}</td><td className="td"><Pill s={d.status} /></td><td className="td">{d.vehiclePlate ?? '—'}</td><td className="td">{d.activeJobs}</td><td className="td">{d.delivered}</td></tr>;
      })}</tbody></table></div>
  );
}

function Maintenance({ admin }: { admin: boolean }) {
  const qc = useQueryClient(); const [err, setErr] = useState('');
  const q = useQuery({ queryKey: ['maintenance'], queryFn: async () => (await api('/fleet/maintenance?limit=100')).data as any[] });
  const m = useMutation({ mutationFn: (a: { id: string; to: string }) => api(`/fleet/maintenance/${a.id}/status`, { method: 'POST', body: { to: a.to } }), onSuccess: () => { setErr(''); qc.invalidateQueries({ queryKey: ['maintenance'] }); qc.invalidateQueries({ queryKey: ['vehicles'] }); }, onError: (e) => setErr(describeError(e).message) });
  if (q.isLoading) return <Loading />; if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  if (!q.data!.length) return <Empty>No maintenance records.</Empty>;
  return (
    <>{err && <div role="alert" className="mb-2 rounded bg-red-50 p-2 text-sm text-red-700">{err}</div>}
      <div className="card overflow-x-auto p-0"><table className="w-full"><caption className="sr-only">Maintenance records</caption>
        <thead className="border-b"><tr>{['Vehicle', 'Service', 'Scheduled', 'Status', 'Notes', ''].map((h) => <th key={h} className="th" scope="col">{h}</th>)}</tr></thead>
        <tbody className="divide-y">{q.data!.map((r) => (
          <tr key={r.id}><td className="td font-medium">{r.plate}</td><td className="td">{r.kind}</td><td className={`td ${r.overdue ? 'font-medium text-red-600' : ''}`}>{new Date(r.scheduled_date).toLocaleDateString()}{r.overdue && ' · overdue'}</td><td className="td"><Pill s={r.status} /></td><td className="td">{r.notes ?? ''}</td>
            <td className="td space-x-1">{admin && r.status === 'scheduled' && <button className="btn btn-secondary" onClick={() => m.mutate({ id: r.id, to: 'in_progress' })}>Start</button>}{admin && r.status === 'in_progress' && <button className="btn btn-primary" onClick={() => m.mutate({ id: r.id, to: 'completed' })}>Complete</button>}</td></tr>
        ))}</tbody></table></div></>
  );
}

function VehicleModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(); const [f, setF] = useState({ plate: '', type: 'van', capacityKg: '' }); const [errs, setErrs] = useState<Record<string, string>>({}); const [formErr, setFormErr] = useState('');
  const m = useMutation({
    mutationFn: async () => { const p = vehicleSchema.safeParse(f); if (!p.success) { setErrs(fieldErrors(p.error)); throw new Error('cv'); } return api('/fleet/vehicles', { method: 'POST', body: p.data }); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['vehicles'] }); onClose(); }, onError: (e: any) => { if (e.message === 'cv') return; const d = describeError(e); setFormErr(d.message); setErrs(d.fields); },
  });
  return (
    <Modal title="Add vehicle" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); setErrs({}); setFormErr(''); m.mutate(); }} className="space-y-3">
        <Field label="Plate" id="plate" error={errs.plate}><input {...inputProps('plate', errs.plate)} value={f.plate} onChange={(e) => setF({ ...f, plate: e.target.value })} /></Field>
        <Field label="Type" id="type"><select {...inputProps('type')} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['van', 'truck', 'bike', 'refrigerated'].map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Capacity (kg)" id="capacityKg" error={errs.capacityKg}><input {...inputProps('capacityKg', errs.capacityKg)} inputMode="decimal" value={f.capacityKg} onChange={(e) => setF({ ...f, capacityKg: e.target.value })} /></Field>
        {formErr && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formErr}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={m.isPending}>Save</button></div>
      </form>
    </Modal>
  );
}

function DriverModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(); const [f, setF] = useState({ name: '', email: '', password: '', licenseNo: '', licenseExpiry: '' }); const [errs, setErrs] = useState<Record<string, string>>({}); const [formErr, setFormErr] = useState('');
  const m = useMutation({ mutationFn: () => api('/fleet/drivers', { method: 'POST', body: f }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['drivers'] }); onClose(); }, onError: (e) => { const d = describeError(e); setFormErr(d.message); setErrs(d.fields); } });
  const F = (k: keyof typeof f, label: string, type = 'text') => <Field label={label} id={k} error={errs[k]}><input {...inputProps(k, errs[k])} type={type} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>;
  return (
    <Modal title="Add driver (synthetic data only)" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); setErrs({}); setFormErr(''); m.mutate(); }} className="space-y-3">
        {F('name', 'Full name')}{F('email', 'Email', 'email')}{F('password', 'Initial password (min 10 chars)', 'password')}{F('licenseNo', 'Licence number (synthetic)')}{F('licenseExpiry', 'Licence expiry', 'date')}
        {formErr && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formErr}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={m.isPending}>Save</button></div>
      </form>
    </Modal>
  );
}

function MaintModal({ vehicleId, onClose }: { vehicleId: string; onClose: () => void }) {
  const qc = useQueryClient(); const [f, setF] = useState({ kind: '', scheduledDate: '', notes: '' }); const [formErr, setFormErr] = useState(''); const [errs, setErrs] = useState<Record<string, string>>({});
  const m = useMutation({ mutationFn: () => api(`/fleet/vehicles/${vehicleId}/maintenance`, { method: 'POST', body: { ...f, notes: f.notes || undefined } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['maintenance'] }); qc.invalidateQueries({ queryKey: ['vehicles'] }); onClose(); }, onError: (e) => { const d = describeError(e); setFormErr(d.message); setErrs(d.fields); } });
  return (
    <Modal title="Schedule maintenance" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); setFormErr(''); setErrs({}); m.mutate(); }} className="space-y-3">
        <Field label="Service type" id="kind" error={errs.kind}><input {...inputProps('kind', errs.kind)} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} /></Field>
        <Field label="Date" id="scheduledDate" error={errs.scheduledDate}><input {...inputProps('scheduledDate', errs.scheduledDate)} type="date" value={f.scheduledDate} onChange={(e) => setF({ ...f, scheduledDate: e.target.value })} /></Field>
        <Field label="Notes" id="notes"><input {...inputProps('notes')} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        {formErr && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formErr}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={m.isPending}>Schedule</button></div>
      </form>
    </Modal>
  );
}
void fmt;
