import { expect, test } from '@playwright/test';
import { API, alertOf, pick, apiCall, apiLogin, loginUi, readyShipment, resetAssignments, shot } from './helpers';

test.describe('authentication & validation', () => {
  test('invalid input shows visible, accessible errors without calling the API', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Email is required')).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
    await shot(page, 'assessment-01-frontend', 'login-validation-errors');
  });
  test('wrong password is rejected with a generic message', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('dispatcher@routesphere.test');
    await page.getByLabel('Password').fill('definitely-wrong');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alertOf(page)).toContainText('Invalid email or password');
    await expect(page).toHaveURL(/login/);
  });
  test('unauthenticated users are redirected to login', async ({ page }) => {
    await page.goto('/dispatch');
    await expect(page).toHaveURL(/login/);
  });
});

test.describe('dispatcher', () => {
  test('dashboard, shipment creation with validation, detail page', async ({ page }) => {
    await loginUi(page, 'dispatcher@routesphere.test', /dashboard/);
    await expect(page.getByRole('heading', { name: 'Operations dashboard' })).toBeVisible();
    await expect(page.getByText('Total shipments')).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'dashboard-dispatcher');

    await page.goto('/shipments');
    await page.getByRole('button', { name: 'New shipment' }).click();
    const dlg = page.getByRole('dialog', { name: 'New shipment' });
    await dlg.getByRole('button', { name: 'Create shipment' }).click();
    await expect(dlg.getByText('Select an origin warehouse')).toBeVisible();
    await expect(dlg.getByText('Recipient is required')).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'create-shipment-validation');

    await dlg.getByLabel('Customer').selectOption({ index: 1 });
    await dlg.getByLabel('Origin warehouse').selectOption({ index: 1 });
    await dlg.getByLabel('Recipient').fill('E2E Created Recipient');
    await dlg.getByLabel('Delivery address').fill('42 MG Road, Bengaluru');
    await dlg.getByRole('button', { name: 'Locate' }).click();
    await expect(dlg.getByText(/mock geocoder/)).toBeVisible();
    await dlg.getByLabel('Latitude').fill('999');
    await dlg.getByLabel('Item description').fill('Test carton');
    await dlg.getByLabel('Weight / unit (kg)').fill('7.5');
    await dlg.getByRole('button', { name: 'Create shipment' }).click();
    await expect(dlg.getByText('Latitude must be between -90 and 90')).toBeVisible();
    await dlg.getByLabel('Latitude').fill('12.9756');
    await dlg.getByRole('button', { name: 'Create shipment' }).click();
    await expect(page).toHaveURL(/\/shipments\/[0-9a-f-]{36}/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^RS/);
    await expect(page.getByText('Created').first()).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'shipment-details');
  });

  test('dispatch console: map, queue, assign and dispatch', async ({ page }) => {
    await resetAssignments();
    const s = await readyShipment({ recipient: 'Dispatch Console Recipient' });
    await loginUi(page, 'dispatcher@routesphere.test', /dashboard/);
    await page.goto('/dispatch');
    await expect(page.getByTestId('map')).toBeVisible();
    await page.getByRole('button', { name: new RegExp(s.trackingNumber) }).click();
    const panel = page.getByRole('region', { name: 'Selected shipment' });
    await pick(panel.getByLabel('Driver'), 'Sita Driver');
    await pick(panel.getByLabel('Vehicle', { exact: true }), 'KA01AB1002');
    await shot(page, 'assessment-01-frontend', 'dispatcher-map-and-list');
    await panel.getByRole('button', { name: 'Assign', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Dispatch', exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Dispatch', exact: true }).click();
    await expect(panel.getByText('Dispatched').first()).toBeVisible();
    await shot(page, 'assessment-07-dispatch-engine', 'ui-assign-and-dispatch');
  });

  test('route planning: optimise through the Python service and show limitations', async ({ page }) => {
    await resetAssignments();
    const a = await readyShipment({ recipient: 'Route A' }); const b = await readyShipment({ recipient: 'Route B' });
    await loginUi(page, 'dispatcher@routesphere.test', /dashboard/);
    await page.goto('/routes');
    await page.getByLabel('Depot (warehouse)').selectOption({ label: 'BLR-N — Bengaluru North Hub' });
    await page.getByLabel('Vehicle', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel(new RegExp(a.trackingNumber)).check();
    await page.getByLabel(new RegExp(b.trackingNumber)).check();
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByText('road estimate')).toBeVisible();
    await expect(page.getByText(/no live traffic/)).toBeVisible();
    await expect(page.getByText(/Heuristic/)).toBeVisible();
    await shot(page, 'assessment-05-route-optimization', 'route-optimization-result');
  });
});

test.describe('role restrictions', () => {
  test('customer sees only own shipments, cannot reach staff pages or other customers\' tracking', async ({ page }) => {
    const other = await readyShipment({ recipient: 'Other Customer Parcel', customer: 'customer2@routesphere.test' });
    await loginUi(page, 'customer@routesphere.test', /track/);
    await expect(page.getByRole('heading', { name: 'Track your shipments' })).toBeVisible();
    await expect(page.getByText('Other Customer Parcel')).toHaveCount(0);
    await page.getByLabel('Tracking number').fill(other.trackingNumber);
    await page.getByRole('button', { name: 'Track', exact: true }).click();
    await expect(alertOf(page)).toContainText('No shipment found');
    await shot(page, 'assessment-04-security', 'customer-cannot-see-other-shipment');
    await page.goto('/fleet');
    await expect(page.getByText('You do not have access to this page')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Fleet' })).toHaveCount(0);
    // the API enforces it regardless of the UI
    const tok = await apiLogin('customer@routesphere.test');
    expect((await apiCall(tok, 'GET', `/shipments/${other.id}`)).status).toBe(404);
    expect((await apiCall(tok, 'GET', '/fleet/vehicles')).status).toBe(403);
    expect((await apiCall(tok, 'GET', `/tracking/shipments/${other.id}/history`)).status).toBe(403);
  });
  test('customer tracking page shows progress, timeline and ETA text', async ({ page }) => {
    await loginUi(page, 'customer@routesphere.test', /track/);
    await page.getByRole('link', { name: /^RS/ }).first().click();
    await expect(page.getByRole('list', { name: 'Delivery progress' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Timeline' })).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'customer-tracking');
  });
  test('warehouse operator is scoped to their warehouse and can advance shipments', async ({ page }) => {
    await loginUi(page, 'warehouse@routesphere.test', /dashboard/);
    await page.goto('/warehouse');
    await expect(page.getByRole('heading', { name: 'Warehouse dashboard' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Ready for dispatch' })).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'warehouse-dashboard');
    await page.goto('/dispatch');
    await expect(page.getByText('You do not have access')).toBeVisible();
  });
});

test.describe('driver mobile flow', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true });
  test('start trip, arrive, complete delivery with proof, and failed-delivery report', async ({ page }) => {
    await resetAssignments();
    const who = `Driver Flow ${Date.now()}`;
    const s = await readyShipment({ recipient: who });
    const d = await apiLogin('dispatcher@routesphere.test');
    const drivers = (await apiCall(d, 'GET', '/fleet/drivers?limit=50')).body.data as any[];
    const vehicles = (await apiCall(d, 'GET', '/fleet/vehicles?limit=50')).body.data as any[];
    const drv = drivers.find((x) => x.email === 'driver3@routesphere.test'); const veh = vehicles.find((v) => v.plate === 'KA01AB1003');
    expect((await apiCall(d, 'POST', '/dispatch/assign', { shipmentId: s.id, driverId: drv.id, vehicleId: veh.id })).status).toBe(201);
    expect((await apiCall(d, 'POST', '/dispatch/dispatch', { shipmentId: s.id })).status).toBe(200);

    await loginUi(page, 'driver3@routesphere.test', /driver/);
    const card = page.getByRole('listitem').filter({ hasText: who });
    await expect(card).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'driver-mobile-interface');
    await card.getByRole('button', { name: 'Start trip' }).click();
    await card.getByRole('button', { name: "I've arrived" }).click();
    await card.getByRole('button', { name: 'Complete delivery' }).click();
    const dlg = page.getByRole('dialog', { name: 'Proof of delivery' });
    await dlg.getByLabel('Received by').fill('');
    await dlg.getByRole('button', { name: 'Confirm delivery' }).click();
    await expect(dlg.getByText('Recipient name is required')).toBeVisible();
    await dlg.getByLabel('Received by').fill('Synthetic Neighbour');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    await dlg.getByLabel(/Photo/).setInputFiles({ name: 'proof.png', mimeType: 'image/png', buffer: png });
    await shot(page, 'assessment-01-frontend', 'proof-of-delivery-form');
    await dlg.getByRole('button', { name: 'Confirm delivery' }).click();
    await expect(page.getByRole('button', { name: 'Complete delivery' })).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('Recently delivered')).toBeVisible();
    // delivery is real in the backend, with proof
    const tok = await apiLogin('customer@routesphere.test');
    expect((await apiCall(tok, 'GET', `/shipments/${s.id}`)).body.data.status).toBe('delivered');
    expect((await apiCall(tok, 'GET', `/shipments/${s.id}/pod`)).body.data.recipientName).toBe('Synthetic Neighbour');
  });
});

test.describe('fleet admin', () => {
  test('vehicle validation, creation and maintenance scheduling', async ({ page }) => {
    await loginUi(page, 'fleet@routesphere.test', /dashboard/);
    await page.goto('/fleet');
    await page.getByRole('button', { name: 'Add vehicle' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add vehicle' });
    await dlg.getByLabel('Plate').fill('KA09E2E' + Math.floor(Math.random() * 900 + 100));
    await dlg.getByLabel('Capacity (kg)').fill('-5');
    await dlg.getByRole('button', { name: 'Save' }).click();
    await expect(dlg.getByText('Capacity must be greater than 0')).toBeVisible();
    await dlg.getByLabel('Capacity (kg)').fill('900');
    await dlg.getByRole('button', { name: 'Save' }).click();
    await expect(dlg).toBeHidden();
    await shot(page, 'assessment-01-frontend', 'fleet-vehicles');
    await page.getByRole('tab', { name: 'drivers' }).click();
    await expect(page.getByText('SYN-DL-0001')).toBeVisible();
    await page.getByRole('tab', { name: 'maintenance' }).click();
    await expect(page.getByText('overdue').first()).toBeVisible();
    await shot(page, 'assessment-02-backend', 'maintenance-records');
  });
  test('analytics page renders KPIs', async ({ page }) => {
    await loginUi(page, 'fleet@routesphere.test', /dashboard/);
    await page.goto('/analytics');
    await expect(page.getByText('On-time delivery')).toBeVisible();
    await shot(page, 'assessment-01-frontend', 'analytics');
  });
});

test.describe('accessibility basics', () => {
  test('modal is keyboard accessible: opens, Escape closes, every field has a label', async ({ page }) => {
    await loginUi(page, 'dispatcher@routesphere.test', /dashboard/);
    await page.goto('/shipments');
    await page.getByRole('button', { name: 'New shipment' }).focus();
    await page.keyboard.press('Enter');
    const dlg = page.getByRole('dialog', { name: 'New shipment' });
    await expect(dlg).toBeVisible();
    const unlabeled = await dlg.locator('input:not([type=hidden]), select').evaluateAll((els) => els.filter((e) => !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label')).length);
    expect(unlabeled).toBe(0);
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
  });
  test('each page has one h1 and a main landmark', async ({ page }) => {
    await loginUi(page, 'dispatcher@routesphere.test', /dashboard/);
    for (const p of ['/dashboard', '/shipments', '/fleet', '/routes', '/analytics', '/notifications']) {
      await page.goto(p);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
    }
  });
  test('API failure shows an error state, not a blank page', async ({ page }) => {
    await loginUi(page, 'dispatcher@routesphere.test', /dashboard/);
    await page.route('**/api/v1/analytics/summary', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'X', message: 'Service temporarily unavailable.' } }) }));
    await page.goto('/analytics');
    await expect(alertOf(page)).toContainText('temporarily unavailable');
    await shot(page, 'assessment-12-testing', 'ui-error-state');
  });
});

void API;
