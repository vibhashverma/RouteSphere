import { expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export const API = process.env.API_URL ?? 'http://localhost:4000/api/v1';
export const PASSWORD = 'Passw0rd!demo';
export const EVIDENCE = path.resolve(__dirname, '../../../evidence');

export async function shot(page: Page, folder: string, name: string) {
  const dir = path.join(EVIDENCE, folder);
  fs.mkdirSync(dir, { recursive: true });
  if (await page.getByTestId('map').count()) {
    // wait for OpenStreetMap tiles (best effort: offline runs still produce a screenshot)
    await page.locator('.leaflet-tile-loaded').first().waitFor({ timeout: 12_000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(400); // animations settle
  await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false });
}

export async function loginUi(page: Page, email: string, home: string | RegExp) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(home);
}

export async function apiLogin(email: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  return (await r.json()).data.accessToken as string;
}
export async function apiCall(token: string, method: string, p: string, body?: unknown) {
  const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}

/** Create a ready_for_dispatch shipment via the API (setup only; assertions use the UI). */
export async function readyShipment(opts: { recipient?: string; customer?: string } = {}) {
  const d = await apiLogin('dispatcher@routesphere.test'); const w = await apiLogin('warehouse@routesphere.test'); const c = await apiLogin(opts.customer ?? 'customer@routesphere.test');
  const wh = (await apiCall(d, 'GET', '/warehouses')).body.data.find((x: any) => x.code === 'BLR-N');
  const me = (await apiCall(c, 'GET', '/auth/me')).body.data;
  const s = (await apiCall(d, 'POST', '/shipments', { customerId: me.id, originWarehouseId: wh.id, priority: 'high', recipientName: opts.recipient ?? 'E2E Recipient', deliveryAddress: '5 Indiranagar, Bengaluru', deliveryLat: 12.9784, deliveryLng: 77.6408, windowStart: new Date(Date.now() + 600_000).toISOString(), windowEnd: new Date(Date.now() + 6 * 3600_000).toISOString(), items: [{ description: 'E2E box', quantity: 1, weightKg: 5 }] })).body.data;
  await apiCall(w, 'POST', `/shipments/${s.id}/status`, { to: 'processing' });
  await apiCall(w, 'POST', `/shipments/${s.id}/status`, { to: 'ready_for_dispatch' });
  return s as { id: string; trackingNumber: string };
}

/** Free every driver/vehicle so E2E assignments are repeatable. */
export async function resetAssignments() {
  const d = await apiLogin('dispatcher@routesphere.test');
  const list = (await apiCall(d, 'GET', '/shipments?limit=100&status=assigned')).body.data as any[];
  for (const s of list) await apiCall(d, 'POST', '/dispatch/unassign', { shipmentId: s.id });
}

/** App alerts only (Next.js adds its own role=alert route announcer). */
export const alertOf = (p: Page) => p.locator('[role=alert]:not(#__next-route-announcer__)').first();

/** Select the <option> whose text contains `text` (labels include live counts, so exact labels are brittle). */
export async function pick(select: Locator, text: string | RegExp) {
  await expect(select.locator('option')).not.toHaveCount(1, { timeout: 15_000 }); // options load asynchronously
  const opts = await select.locator('option').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent ?? '' })));
  const hit = opts.find((o) => (typeof text === 'string' ? o.t.includes(text) : text.test(o.t)));
  if (!hit) throw new Error(`no option matching ${text} in ${JSON.stringify(opts.map((o) => o.t))}`);
  await select.selectOption(hit.v);
}
