import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, api, describeError, session } from '@/lib/api';
import { loginSchema, shipmentSchema, vehicleSchema, fieldErrors } from '@/lib/schemas';
import { NAV } from '@/lib/roles';
import { Empty, ErrorBox, Field, Modal, StatusBadge, inputProps } from '@/components/ui';

const push = vi.fn(); const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace }), usePathname: () => '/', useParams: () => ({}) }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('validation schemas (UX layer; server re-validates)', () => {
  it('login: requires valid email and password', () => {
    expect(loginSchema.safeParse({ email: '', password: '' }).success).toBe(false);
    const r = loginSchema.safeParse({ email: 'nope', password: 'x' });
    expect(!r.success && fieldErrors(r.error).email).toMatch(/valid email/i);
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });
  const ok = { originWarehouseId: '11111111-1111-4111-8111-111111111111', priority: 'normal', recipientName: 'R', deliveryAddress: 'Some street', deliveryLat: '12.9', deliveryLng: '77.5', windowStart: '2030-01-01T10:00', windowEnd: '2030-01-01T12:00', itemDescription: 'Box', itemQuantity: '2', itemWeightKg: '5' };
  it('shipment: accepts a good payload and coerces numbers', () => { const r = shipmentSchema.safeParse(ok); expect(r.success && r.data.deliveryLat).toBe(12.9); });
  it.each([['deliveryLat', '91'], ['deliveryLng', '-181'], ['itemWeightKg', '0'], ['itemQuantity', '0'], ['itemQuantity', '1.5'], ['recipientName', ' '], ['deliveryLat', 'abc']])('shipment rejects bad %s=%s', (k, v) => {
    expect(shipmentSchema.safeParse({ ...ok, [k]: v }).success).toBe(false);
  });
  it('shipment: window end must be after start', () => {
    const r = shipmentSchema.safeParse({ ...ok, windowEnd: '2030-01-01T09:00' });
    expect(!r.success && fieldErrors(r.error).windowEnd).toMatch(/after/);
  });
  it('vehicle: capacity must be positive', () => { expect(vehicleSchema.safeParse({ plate: 'KA01', type: 'van', capacityKg: '-5' }).success).toBe(false); });
});

describe('API client', () => {
  it('attaches the bearer token and unwraps the envelope', async () => {
    session.set('tok', 'ref', { id: '1', role: 'dispatcher', email: 'a', name: 'a', warehouseId: null });
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: [1, 2], meta: { total: 2 } }));
    const r = await api('/shipments');
    expect(r.data).toEqual([1, 2]);
    expect((f.mock.calls[0][1] as any).headers.authorization).toBe('Bearer tok');
  });
  it('refreshes once on 401 then retries the request', async () => {
    session.set('old', 'refresh-token-123', { id: '1', role: 'dispatcher', email: 'a', name: 'a', warehouseId: null });
    const f = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(401, { error: { code: 'UNAUTHORIZED', message: 'expired' } }))
      .mockResolvedValueOnce(json(200, { data: { accessToken: 'new', refreshToken: 'r2', user: { id: '1', role: 'dispatcher', email: 'a', name: 'a', warehouseId: null } } }))
      .mockResolvedValueOnce(json(200, { data: 'ok' }));
    expect((await api('/x')).data).toBe('ok');
    expect(f).toHaveBeenCalledTimes(3);
    expect(session.token).toBe('new');
  });
  it('maps API errors to safe, user-facing messages with field details', () => {
    const e = new ApiError(400, 'VALIDATION_ERROR', 'Invalid input', [{ path: 'deliveryLat', message: 'too big' }], 'abcdef123456');
    expect(describeError(e)).toEqual({ message: 'Please correct the highlighted fields.', fields: { deliveryLat: 'too big' } });
    expect(describeError(new ApiError(500, 'INTERNAL', 'Something went wrong.', undefined, 'abcdef123456')).message).toContain('abcdef12');
    expect(describeError(new Error('stack trace at foo.ts:1')).message).toBe('Something went wrong. Please try again.');
  });
  it('network failures become a friendly error (failure path)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(api('/shipments')).rejects.toMatchObject({ code: 'NETWORK', status: 0 });
  });
});

describe('role navigation', () => {
  it('customers and drivers never get fleet/dispatch links; only dispatchers get dispatch', () => {
    const hrefs = (r: keyof typeof NAV) => NAV[r].map((n) => n.href);
    for (const r of ['customer', 'driver'] as const) { expect(hrefs(r)).not.toContain('/fleet'); expect(hrefs(r)).not.toContain('/dispatch'); }
    expect(hrefs('dispatcher')).toContain('/dispatch');
    expect(hrefs('fleet_admin')).not.toContain('/dispatch');
  });
});

describe('UI components', () => {
  it('StatusBadge shows a human label', () => { render(<StatusBadge status="ready_for_dispatch" />); expect(screen.getByText('Ready for dispatch')).toBeInTheDocument(); });
  it('Field links error text to the input for screen readers', () => {
    render(<Field label="Email" id="email" error="Required"><input {...inputProps('email', 'Required')} /></Field>);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'email-err');
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
  });
  it('ErrorBox exposes role=alert and offers retry', async () => {
    const retry = vi.fn(); render(<ErrorBox error={new ApiError(503, 'X', 'Tracking is temporarily unavailable.')} retry={retry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('temporarily unavailable');
    await userEvent.click(screen.getByText('Retry')); expect(retry).toHaveBeenCalled();
  });
  it('Empty state renders its message', () => { render(<Empty>Nothing here</Empty>); expect(screen.getByText('Nothing here')).toBeInTheDocument(); });
  it('Modal is a labelled dialog and closes with Escape (keyboard access)', async () => {
    const onClose = vi.fn(); render(<Modal title="Add vehicle" onClose={onClose}><input aria-label="x" /></Modal>);
    expect(screen.getByRole('dialog', { name: 'Add vehicle' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}'); expect(onClose).toHaveBeenCalled();
  });
});

describe('Login page', () => {
  async function renderLogin() {
    const { default: LoginPage } = await import('@/app/login/page');
    render(<QueryClientProvider client={new QueryClient()}><LoginPage /></QueryClientProvider>);
  }
  it('shows visible validation errors and does not call the API when invalid', async () => {
    const f = vi.spyOn(globalThis, 'fetch'); await renderLogin();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email is required')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });
  it('signs in and routes to the role home', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: { accessToken: 'a', refreshToken: 'r', user: { id: '1', role: 'driver', email: 'd@x.co', name: 'D', warehouseId: null } } }));
    await renderLogin();
    await userEvent.type(screen.getByLabelText('Email'), 'd@x.co'); await userEvent.type(screen.getByLabelText('Password'), 'secret');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/driver'));
  });
  it('shows a safe message on bad credentials (authorization/failure path)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } }));
    await renderLogin();
    await userEvent.type(screen.getByLabelText('Email'), 'd@x.co'); await userEvent.type(screen.getByLabelText('Password'), 'bad');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
  });
  it('demo-account buttons prefill the form', async () => {
    await renderLogin(); await userEvent.click(screen.getByRole('button', { name: 'Dispatcher' }));
    expect(screen.getByLabelText('Email')).toHaveValue('dispatcher@routesphere.test');
  });
});
