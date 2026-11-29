'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field, inputProps } from '@/components/ui';
import { describeError, login } from '@/lib/api';
import { HOME } from '@/lib/roles';
import { fieldErrors, loginSchema } from '@/lib/schemas';

const DEMO = [
  ['Dispatcher', 'dispatcher@routesphere.test'], ['Fleet admin', 'fleet@routesphere.test'], ['Warehouse', 'warehouse@routesphere.test'],
  ['Driver', 'driver1@routesphere.test'], ['Customer', 'customer@routesphere.test'],
];

export default function LoginPage() {
  const router = useRouter();
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    const parsed = loginSchema.safeParse(form);
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({}); setBusy(true);
    try { const u = await login(form.email, form.password); router.replace(HOME[u.role]); }
    catch (err) { setFormError(describeError(err).message); }
    finally { setBusy(false); }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center"><div className="text-3xl font-bold text-blue-700">RouteSphere</div><p className="text-sm text-slate-500">Fleet, shipment &amp; delivery tracking</p></div>
        <form onSubmit={submit} noValidate className="card space-y-4" aria-label="Sign in">
          <Field label="Email" id="email" error={errors.email}><input {...inputProps('email', errors.email)} type="email" autoComplete="username" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password" id="password" error={errors.password}><input {...inputProps('password', errors.password)} type="password" autoComplete="current-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          {formError && <div role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{formError}</div>}
          <button className="btn btn-primary w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
        <div className="card mt-4 text-sm">
          <div className="mb-2 font-medium">Demo accounts (synthetic data)</div>
          <p className="mb-2 text-xs text-slate-500">Password for all: <code>Passw0rd!demo</code></p>
          <div className="flex flex-wrap gap-2">
            {DEMO.map(([l, e]) => <button key={e} type="button" className="btn btn-secondary" onClick={() => setForm({ email: e, password: 'Passw0rd!demo' })}>{l}</button>)}
          </div>
        </div>
      </div>
    </main>
  );
}
