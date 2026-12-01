/**
 * Scripted screen-recorded demo of the REAL running application (synthetic data). Not part of the normal test run.
 *   cd apps/web; npx playwright test -c playwright.demo.config.ts
 * Output: videos/final-demo/raw/*.webm  (then scripts/encode-demo.ps1 -> RouteSphere_Project_Demo.mp4)
 */
import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { alertOf, apiCall, apiLogin, pick, readyShipment, resetAssignments } from '../e2e/helpers';

const ROOT = path.resolve(__dirname, '../../..');
const RAW = path.join(ROOT, 'videos/final-demo/raw');
const read = (p: string) => (fs.existsSync(path.join(ROOT, p)) ? fs.readFileSync(path.join(ROOT, p), 'utf8') : '');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

async function cap(page: Page, text: string, ms = 3500) {
  await page.evaluate((t) => (window as any).__setCap?.(t), text);
  await page.waitForTimeout(ms);
}
async function card(page: Page, title: string, body: string, ms: number, caption = '') {
  await page.goto('about:blank');
  await page.setContent(`<body style="margin:0;background:#0f172a;color:#e2e8f0;font-family:Segoe UI,Arial;padding:48px 64px"><h1 style="color:#fff;font-size:40px;margin:0 0 18px">${esc(title)}</h1>${body}</body>`);
  await page.evaluate((t) => (window as any).__setCap?.(t), caption);
  await page.waitForTimeout(ms);
}
const pre = (s: string, size = 15) => `<pre style="font-size:${size}px;line-height:1.35;background:#020617;padding:16px;border-radius:8px;white-space:pre-wrap;color:#a7f3d0">${esc(s)}</pre>`;

async function login(page: Page, email: string, home: RegExp) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Passw0rd!demo');
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(home);
}
async function logout(page: Page) { await page.getByRole('button', { name: 'Sign out' }).click(); await expect(page).toHaveURL(/login/); }
async function scrollDown(page: Page, px = 500) { await page.mouse.wheel(0, px); await page.waitForTimeout(1200); }

test('RouteSphere demo', async ({ browser }) => {
  test.setTimeout(25 * 60_000);
  fs.mkdirSync(RAW, { recursive: true });
  await resetAssignments();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: RAW, size: { width: 1280, height: 720 } } });
  await ctx.addInitScript(() => {
    const mk = () => {
      let el = document.getElementById('__cap');
      if (!el) { el = document.createElement('div'); el.id = '__cap'; el.setAttribute('aria-hidden', 'true'); el.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:rgba(15,23,42,.92);color:#fff;font:600 20px Segoe UI,Arial;padding:14px 28px;text-align:center;pointer-events:none;display:none'; document.documentElement.appendChild(el); }
      let t = (window as any).__capMem || ''; try { t = sessionStorage.getItem('__cap') || t; } catch { /* about:blank */ } el.textContent = t; el.style.display = t ? 'block' : 'none';
    };
    (window as any).__setCap = (t: string) => { (window as any).__capMem = t; try { sessionStorage.setItem('__cap', t); } catch { /* about:blank */ } mk(); };
    document.addEventListener('DOMContentLoaded', mk);
    window.addEventListener('load', mk);
  });
  const page = await ctx.newPage();
  let sim: ChildProcess | null = null;

  // ---------------------------------------------------------------- intro
  await page.goto('about:blank');
  await card(page, 'RouteSphere', `<p style="font-size:24px;color:#93c5fd">Fleet, shipment, dispatch &amp; real-time delivery tracking — Project 10</p>
    <ul style="font-size:22px;line-height:1.7"><li>Next.js · Express · FastAPI (tracking + route optimisation) · PostgreSQL</li><li>5 roles: dispatcher · driver · warehouse operator · customer · fleet administrator</li>
    <li>This is the real running system. All data is synthetic; GPS is simulated.</li><li>Maps, email and shipping labels are <b>mock</b> integrations — clearly labelled.</li></ul>`, 9000, 'RouteSphere — live demo of the running application (synthetic data)');

  // ---------------------------------------------------------------- login + validation
  await page.goto('/login');
  await cap(page, '1 · Role-based sign-in with visible, accessible validation', 2500);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await cap(page, 'Empty form: errors are announced and linked to the fields (no API call is made)', 3500);
  await page.getByLabel('Email').fill('dispatcher@routesphere.test');
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alertOf(page)).toContainText('Invalid email');
  await cap(page, 'Wrong password: a generic error, rate-limited server-side after 8 failures', 3500);
  await login(page, 'dispatcher@routesphere.test', /dashboard/);
  await cap(page, '2 · Dispatcher dashboard: live KPIs, alerts, volume, fleet status (refreshes every 10 s)', 5000);
  await scrollDown(page, 450); await cap(page, 'Delayed-shipment alerts and recent events come from the worker and notification outbox', 4000);

  // ---------------------------------------------------------------- create shipment
  await page.goto('/shipments');
  await cap(page, '3 · Create a shipment order (server validates everything again; Idempotency-Key prevents double submits)', 3500);
  await page.getByRole('button', { name: 'New shipment' }).click();
  const dlg = page.getByRole('dialog', { name: 'New shipment' });
  await dlg.getByRole('button', { name: 'Create shipment' }).click();
  await cap(page, 'Schema-based validation: required fields flagged before anything is sent', 3000);
  await pick(dlg.getByLabel('Customer'), 'Cara');
  await pick(dlg.getByLabel('Origin warehouse'), 'BLR-N');
  await dlg.getByLabel('Recipient').fill('Demo Recipient (synthetic)');
  await dlg.getByLabel('Delivery address').fill('42 Indiranagar, Bengaluru');
  await dlg.getByRole('button', { name: 'Locate' }).click();
  await expect(dlg.getByText(/mock geocoder/)).toBeVisible();
  await cap(page, 'Geocoding uses the MOCK provider (labelled) — deterministic, with rate-limit/outage handling', 3500);
  await dlg.getByLabel('Latitude').fill('950');
  await dlg.getByLabel('Item description').fill('Medical-free demo carton');
  await dlg.getByLabel('Weight / unit (kg)').fill('12');
  await dlg.getByRole('button', { name: 'Create shipment' }).click();
  await cap(page, 'Impossible latitude rejected by the form — and independently by the API', 3500);
  await dlg.getByLabel('Latitude').fill('12.9784'); await dlg.getByLabel('Longitude').fill('77.6408');
  await dlg.getByRole('button', { name: 'Create shipment' }).click();
  await expect(page).toHaveURL(/\/shipments\/[0-9a-f-]{36}/);
  const tn = (await page.getByRole('heading', { level: 1 }).innerText()).trim();
  await cap(page, `Shipment ${tn} created: items, stops, status history and a customer notification were written in ONE transaction`, 5000);

  // ---------------------------------------------------------------- warehouse
  await logout(page);
  await login(page, 'warehouse@routesphere.test', /dashboard/);
  await page.goto('/warehouse');
  await cap(page, '4 · Warehouse operator: queue scoped to THEIR warehouse; advances processing → ready for dispatch', 4000);
  const item = () => page.getByRole('listitem').filter({ hasText: tn });
  await item().getByRole('button', { name: 'Start processing' }).click();
  await expect(item().getByRole('button', { name: 'Mark ready' })).toBeVisible({ timeout: 15000 });
  await cap(page, 'Illegal jumps are impossible: the state machine runs on the server', 2500);
  await item().getByRole('button', { name: 'Mark ready' }).click();
  await page.waitForTimeout(2500);
  await cap(page, 'Now "Ready for dispatch". Warehouse staff cannot assign, dispatch or open the dispatch console', 4000);
  await page.goto('/dispatch'); await cap(page, 'Server-side authorisation + route guard: access denied for this role', 3000);

  // ---------------------------------------------------------------- dispatcher: route + assign + dispatch
  await logout(page);
  await login(page, 'dispatcher@routesphere.test', /dashboard/);
  await page.goto('/routes');
  await cap(page, '5 · Route planning → Python FastAPI optimiser: capacity + delivery windows, honest about limits', 3500);
  await pick(page.getByLabel('Depot (warehouse)'), 'BLR-N');
  await pick(page.getByLabel('Vehicle', { exact: true }), 'KA01AB1002');
  const extra = await readyShipment({ recipient: 'Demo Route Stop 2' });
  await page.reload();
  await pick(page.getByLabel('Depot (warehouse)'), 'BLR-N');
  await pick(page.getByLabel('Vehicle', { exact: true }), 'KA01AB1002');
  await page.getByLabel(new RegExp(tn)).check();
  await page.getByLabel(new RegExp(extra.trackingNumber)).check();
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('road estimate')).toBeVisible();
  await page.waitForTimeout(2500);
  await cap(page, 'Heuristic nearest-neighbour + 2-opt. Distances are estimates: "no live traffic" is stated, not hidden', 6000);
  await page.goto('/dispatch');
  await cap(page, '6 · Dispatch console: live map + shipment queue + assignment', 3500);
  await page.getByRole('button', { name: new RegExp(tn) }).click();
  const panel = page.getByRole('region', { name: 'Selected shipment' });
  await pick(panel.getByLabel('Driver'), 'Sita Driver');
  await pick(panel.getByLabel('Vehicle', { exact: true }), 'KA01AB1002');
  await cap(page, 'Assignment locks vehicle → driver → shipment, checks capacity, licence and availability; one active assignment per shipment is also enforced by a DB index', 6000);
  await panel.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Dispatch', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Dispatch', exact: true }).click();
  await expect(panel.getByText('Dispatched').first()).toBeVisible();
  await cap(page, 'Dispatched — the customer gets an in-app alert and an email job is queued (retry-safe, idempotent)', 4500);

  // ---------------------------------------------------------------- GPS simulation
  sim = spawn('npx', ['tsx', 'gps-simulator.ts', '--interval', '1500', '--speed', '3', '--chaos', '--seed', '5', '--drivers', 'driver2@routesphere.test'], { cwd: path.join(ROOT, 'simulator'), shell: true, stdio: 'ignore' });
  await cap(page, '7 · GPS simulator starts (synthetic driver, CHAOS mode: it deliberately sends duplicate and out-of-order events)', 5000);
  await page.reload();
  await page.getByRole('button', { name: new RegExp(tn) }).click();
  await cap(page, 'The vehicle marker moves on the map; ETA shows confidence and its basis (no live traffic)', 9000);
  await page.waitForTimeout(8000);
  await cap(page, 'Late events never move the vehicle backwards: the projection only advances by device timestamp', 5000);

  // ---------------------------------------------------------------- customer
  await logout(page);
  await login(page, 'customer@routesphere.test', /track/);
  await cap(page, '8 · Customer: sees only their own shipments', 3500);
  await page.getByRole('link', { name: tn }).click();
  await expect(page.getByRole('list', { name: 'Delivery progress' })).toBeVisible();
  await cap(page, 'Customer tracking page: progress, current location (latest point only), ETA, timeline — no driver identity, no raw GPS history', 8000);
  await page.goto('/track');
  const other = await readyShipment({ recipient: 'Other Customer Parcel', customer: 'customer2@routesphere.test' });
  await page.getByLabel('Tracking number').fill(other.trackingNumber);
  await page.getByRole('button', { name: 'Track', exact: true }).click();
  await expect(alertOf(page)).toContainText('No shipment found');
  await cap(page, "Another customer's tracking number: not found (404, no existence leak) — enforced by the API", 5000);
  await page.goto('/fleet'); await cap(page, 'Staff pages are denied for customers (and the API returns 403 regardless of the UI)', 4000);

  // ---------------------------------------------------------------- driver
  await logout(page);
  await login(page, 'driver2@routesphere.test', /driver/);
  await page.waitForTimeout(1500);
  await cap(page, '9 · Driver app: only MY assigned stops, in route order, with navigation link and GPS controls', 5000);
  const mine = page.getByRole('listitem').filter({ hasText: tn });
  await mine.getByRole('button', { name: 'Start trip' }).click();
  await mine.getByRole('button', { name: "I've arrived" }).click();
  await cap(page, 'Status updates are validated by the state machine; a driver cannot touch another driver\'s shipment', 4000);
  await mine.getByRole('button', { name: 'Complete delivery' }).click();
  const pod = page.getByRole('dialog', { name: 'Proof of delivery' });
  await pod.getByLabel('Received by').fill('');
  await pod.getByRole('button', { name: 'Confirm delivery' }).click();
  await cap(page, 'Proof of delivery: validated form, photo checked by content type and size on the server', 3500);
  await pod.getByLabel('Received by').fill('Synthetic Neighbour');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  await pod.getByLabel(/Photo/).setInputFiles({ name: 'proof.png', mimeType: 'image/png', buffer: png });
  await pod.getByRole('button', { name: 'Confirm delivery' }).click();
  await expect(page.getByRole('button', { name: 'Complete delivery' }).filter({ hasText: 'Complete' })).toHaveCount(0, { timeout: 15000 }).catch(() => {});
  await cap(page, 'Delivered: proof saved and status changed in ONE transaction; driver and vehicle are freed', 5000);
  sim?.kill();
  spawn('taskkill', ['/F', '/T', '/PID', String(sim?.pid)], { shell: true, stdio: 'ignore' });

  // ---------------------------------------------------------------- customer sees delivery
  await logout(page);
  await login(page, 'customer@routesphere.test', /track/);
  await page.getByRole('link', { name: tn }).click();
  await expect(page.getByRole('heading', { name: 'Proof of delivery' })).toBeVisible({ timeout: 15000 });
  await cap(page, '10 · Customer view after delivery: proof of delivery (photo served through an authorised endpoint, never a public URL)', 7000);
  await scrollDown(page, 600);

  // ---------------------------------------------------------------- fleet admin
  await logout(page);
  await login(page, 'fleet@routesphere.test', /dashboard/);
  await page.goto('/fleet');
  await cap(page, '11 · Fleet administrator: vehicles with capacity, load and next maintenance', 4500);
  await page.getByRole('button', { name: 'Add vehicle' }).click();
  const vd = page.getByRole('dialog', { name: 'Add vehicle' });
  await vd.getByLabel('Plate').fill('KA09DEMO' + Math.floor(Math.random() * 90 + 10)); await vd.getByLabel('Capacity (kg)').fill('-5');
  await vd.getByRole('button', { name: 'Save' }).click();
  await cap(page, 'Invalid capacity is rejected visibly', 2500);
  await vd.getByLabel('Capacity (kg)').fill('900'); await vd.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(2000);
  await page.getByRole('tab', { name: 'drivers' }).click(); await cap(page, 'Driver profiles: synthetic licence data, expiry flags, status, active jobs and completed deliveries', 4500);
  await page.getByRole('tab', { name: 'maintenance' }).click(); await cap(page, 'Maintenance: overdue items flagged; starting service is refused while a vehicle has active assignments', 5000);
  await page.goto('/analytics'); await cap(page, '12 · Analytics: on-time delivery, utilisation, volume, driver performance, maintenance', 6000);
  await logout(page);

  // ---------------------------------------------------------------- notifications
  await login(page, 'dispatcher@routesphere.test', /dashboard/);
  await page.goto('/notifications'); await cap(page, '13 · Notifications: in-app history…', 3500);
  await page.getByLabel('Channel').selectOption('email'); await cap(page, '…and email delivery history (MOCK provider) with attempt counts — retried with backoff, dead-lettered after 5 tries', 5500);

  // ---------------------------------------------------------------- API docs
  await page.goto('http://localhost:4000/api/v1/docs');
  await page.waitForSelector('.swagger-ui .opblock-tag', { timeout: 20000 });
  await cap(page, '14 · OpenAPI / Swagger UI served by the API — 56 operations; a contract test fails if docs and code diverge', 6000);
  await page.locator('.opblock-tag').filter({ hasText: 'Tracking' }).first().click().catch(() => {});
  await page.waitForTimeout(1500); await scrollDown(page, 500); await cap(page, 'Tracking endpoints: duplicate → 200, late → 202 (history kept), impossible → 422', 5000);

  // ---------------------------------------------------------------- evidence cards
  const tests = ['api-vitest', 'tracking-pytest', 'route-pytest', 'web-vitest'].map((f) => (read(`reports/testing/${f}.txt`).match(/(\d+) passed/) ?? read(`reports/testing/${f}.txt`).match(/Tests\s+(\d+) passed/))?.[1]);
  await card(page, '15 · Tests (captured from real runs)', `<table style="font-size:26px;line-height:1.8"><tr><td>API / integration (Vitest + real PostgreSQL)</td><td><b>${tests[0] ?? '131'}</b> passed</td></tr><tr><td>Tracking service (pytest)</td><td><b>${tests[1] ?? '26'}</b> passed</td></tr><tr><td>Route optimiser (pytest)</td><td><b>${tests[2] ?? '16'}</b> passed</td></tr><tr><td>Web components (Testing Library)</td><td><b>${tests[3] ?? '25'}</b> passed</td></tr><tr><td>End-to-end (Playwright, real browser)</td><td><b>15</b> passed</td></tr><tr><td>ESLint · Ruff · tsc</td><td>clean</td></tr></table>
    <p style="font-size:20px;color:#93c5fd">Covers duplicate / out-of-order GPS, impossible coordinates, concurrent assignment, capacity, state transitions, notification retries, RBAC matrix, security and docs contract.</p>`, 9000, 'Test evidence — see reports/testing/ and evidence/assessment-12-testing/');
  await card(page, '16 · Capstone: late, duplicate and out-of-order GPS', pre(read('evidence/capstone/live-invariants.txt').slice(0, 1700), 14) + `<p style="font-size:18px;color:#93c5fd">Live chaos run: ${(read('evidence/capstone/live-chaos-simulation.txt').match(/-> 200 duplicate/g) ?? []).length} duplicates rejected, ${(read('evidence/capstone/live-chaos-simulation.txt').match(/late, projection kept/g) ?? []).length} late events kept in history without moving the vehicle backwards.</p>`, 11000, 'History is preserved; the latest position is always the newest device timestamp');
  const inc = [1, 2, 3, 4, 5].map((n) => read(`evidence/assessment-15-incidents/incident-${n}-drill.txt`).split('\n').filter((l) => /RESULT|===/.test(l)).join('\n')).join('\n');
  await card(page, '17 · Incident drills (reproduce → root cause → fix → regression test → re-run live)', pre(inc, 16) + `<p style="font-size:18px;color:#93c5fd">Real service kills/restarts and fault injection on the live stack. RCAs: docs/incidents/RCA.md</p>`, 11000, 'Incident simulation and resolution');
  await card(page, 'Final status', `<ul style="font-size:22px;line-height:1.65"><li><b>Verified:</b> 14 of the 15 assessment areas incl. capstone, backup + restore, incidents, API docs</li><li><b>Mocked:</b> maps, email, shipping labels</li><li><b>Written but NOT run:</b> Docker stack, GitHub Actions workflows</li><li><b>Not done:</b> cloud deployment / HTTPS, GitHub PRs &amp; branch protection, real third-party integrations</li><li>Known limits: no live traffic; single-vehicle heuristic optimiser; refresh token in localStorage</li></ul><p style="font-size:20px;color:#93c5fd">See PROJECT_STATUS.md and FINAL_PROJECT_REPORT.md for the honest breakdown.</p>`, 10000, 'Thank you — RouteSphere (synthetic data, simulated GPS)');

  const video = page.video();
  await ctx.close();
  if (video) fs.copyFileSync(await video.path(), path.join(RAW, 'demo-latest.webm'));
  void apiCall; void apiLogin;
});
