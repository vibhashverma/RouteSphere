// Generates docs/api/openapi.json, docs/api/RouteSphere.postman_collection.json and docs/api/API_REFERENCE.md
// from ONE route table. A contract test (apps/api/tests/contract.test.ts) fails if this table and the Express
// routers diverge, so the documentation cannot silently drift from the implementation.
//   node scripts/gen-api-docs.mjs
import fs from 'node:fs';

const R = { D: 'dispatcher', F: 'fleet_admin', W: 'warehouse_operator', DR: 'driver', C: 'customer' };
const ALL = Object.values(R);
const id = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
const page = [{ name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }];
const q = (name, schema, description) => ({ name, in: 'query', schema, description });
const ref = (n) => ({ $ref: `#/components/schemas/${n}` });
const STATUS = ['created', 'processing', 'ready_for_dispatch', 'assigned', 'dispatched', 'in_transit', 'arrived_at_stop', 'out_for_delivery', 'delivered', 'delivery_failed', 'delayed', 'cancelled', 'returned'];

// [method, path, tag, summary, roles(null=public), {params, body, ok, extra}]
export const ops = [
  ['post', '/auth/login', 'Auth', 'Sign in; returns a 15-minute access token and a rotating refresh token', null, { body: 'LoginRequest', ok: [200, 'TokenPair'], extra: 'Rate limited: 8 failures per email+IP per minute (429).' }],
  ['post', '/auth/refresh', 'Auth', 'Rotate refresh token. Re-using a revoked token revokes every session of that user.', null, { body: 'RefreshRequest', ok: [200, 'TokenPair'] }],
  ['post', '/auth/logout', 'Auth', 'Revoke a refresh token', null, { body: 'RefreshRequest', ok: [204] }],
  ['get', '/auth/me', 'Auth', 'Current user', ALL, { ok: [200, 'User'] }],

  ['get', '/shipments', 'Shipments', 'List shipments visible to the caller (customers: own; drivers: assigned; warehouse: own warehouse; dispatcher: all)', [R.D, R.W, R.C, R.DR], { params: [...page, q('status', { type: 'string', enum: STATUS }), q('priority', { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] }), q('q', { type: 'string' }, 'Tracking number or recipient'), q('warehouseId', { type: 'string', format: 'uuid' })], ok: [200, 'ShipmentList'] }],
  ['post', '/shipments', 'Shipments', 'Create a shipment order. Supports Idempotency-Key.', [R.D, R.C], { body: 'ShipmentCreate', ok: [201, 'Shipment'], idempotency: true, extra: 'Customers can only create for themselves (customerId is forced to the caller).' }],
  ['get', '/shipments/transitions', 'Shipments', 'The complete state machine: every legal transition and which roles may perform it', ALL, { ok: [200] }],
  ['get', '/shipments/by-tracking/{tn}', 'Shipments', 'Find a visible shipment by tracking number', [R.D, R.W, R.C, R.DR], { params: [{ name: 'tn', in: 'path', required: true, schema: { type: 'string' } }], ok: [200, 'Shipment'] }],
  ['get', '/shipments/{id}', 'Shipments', 'Shipment detail with items, stops, assignment and allowed next statuses. 404 (not 403) when not visible.', [R.D, R.W, R.C, R.DR], { params: [id], ok: [200, 'ShipmentDetail'] }],
  ['patch', '/shipments/{id}', 'Shipments', 'Edit before assignment. Optional optimistic `version` check (409 VERSION_CONFLICT).', [R.D], { params: [id], body: 'ShipmentPatch', ok: [200, 'Shipment'] }],
  ['get', '/shipments/{id}/history', 'Shipments', 'Status history (customers do not see internal actors)', [R.D, R.W, R.C, R.DR], { params: [id], ok: [200] }],
  ['post', '/shipments/{id}/status', 'Shipments', 'Request a status transition. Enforced by the state machine + role matrix. `delivered` requires proof of delivery. `eventRef` makes the call idempotent.', [R.D, R.DR, R.W], { params: [id], body: 'StatusRequest', ok: [200, 'Shipment'], errors: [409, 403, 422] }],
  ['post', '/shipments/{id}/label', 'Shipments', 'Create a shipping label (MOCK carrier). Idempotent per shipment.', [R.D, R.W], { params: [id], ok: [201] }],
  ['post', '/shipments/{id}/pod', 'Proof of delivery', 'Record proof and mark delivered in ONE transaction. Optional base64 PNG/JPEG ≤ 2 MB (magic-byte checked). Retrying returns the stored proof.', [R.DR], { params: [id], body: 'PodRequest', ok: [201, 'Pod'] }],
  ['get', '/shipments/{id}/pod', 'Proof of delivery', 'Proof of delivery metadata', [R.D, R.C, R.DR], { params: [id], ok: [200, 'Pod'] }],
  ['get', '/shipments/{id}/pod/photo', 'Proof of delivery', 'Photo bytes (authorised on every read; never a public URL)', [R.D, R.C, R.DR], { params: [id], ok: [200] }],

  ['post', '/dispatch/assign', 'Dispatch', 'Assign shipment to driver+vehicle. Locks vehicle→driver→shipment; checks capacity, licence, availability; idempotent for identical requests.', [R.D], { body: 'AssignRequest', ok: [201], errors: [409, 422] }],
  ['post', '/dispatch/unassign', 'Dispatch', 'assigned → ready_for_dispatch and free resources', [R.D], { body: 'ShipmentRef', ok: [200] }],
  ['post', '/dispatch/dispatch', 'Dispatch', 'assigned → dispatched (idempotent)', [R.D], { body: 'ShipmentRef', ok: [200] }],
  ['get', '/dispatch/board', 'Dispatch', 'Counts by status and free drivers/vehicles', [R.D], { ok: [200] }],

  ['get', '/fleet/vehicles', 'Fleet', 'List vehicles with computed load and next maintenance', [R.D, R.F], { params: [...page, q('status', { type: 'string', enum: ['available', 'in_service', 'maintenance', 'retired'] })], ok: [200] }],
  ['post', '/fleet/vehicles', 'Fleet', 'Create a vehicle', [R.F], { body: 'VehicleCreate', ok: [201, 'Vehicle'] }],
  ['get', '/fleet/vehicles/{id}', 'Fleet', 'Vehicle with maintenance history', [R.D, R.F], { params: [id], ok: [200] }],
  ['patch', '/fleet/vehicles/{id}', 'Fleet', 'Update capacity/status (blocked while in service)', [R.F], { params: [id], ok: [200] }],
  ['post', '/fleet/vehicles/{id}/maintenance', 'Maintenance', 'Schedule maintenance', [R.F], { params: [id], body: 'MaintenanceCreate', ok: [201] }],
  ['get', '/fleet/maintenance', 'Maintenance', 'List maintenance records (flags overdue)', [R.D, R.F], { params: [...page, q('status', { type: 'string' }), q('vehicleId', { type: 'string', format: 'uuid' })], ok: [200] }],
  ['post', '/fleet/maintenance/{id}/status', 'Maintenance', 'Start / complete / cancel. Starting is refused while the vehicle has active assignments.', [R.F], { params: [id], body: 'MaintenanceStatus', ok: [200] }],
  ['get', '/fleet/drivers', 'Fleet', 'List drivers with active/completed job counts', [R.D, R.F], { params: [...page, q('status', { type: 'string', enum: ['available', 'on_duty', 'off_duty'] })], ok: [200] }],
  ['post', '/fleet/drivers', 'Fleet', 'Create a driver (user + profile in one transaction). Synthetic licence data only.', [R.F], { body: 'DriverCreate', ok: [201] }],
  ['get', '/fleet/drivers/me', 'Fleet', 'The calling driver\'s own profile', [R.DR], { ok: [200] }],
  ['patch', '/fleet/drivers/{id}', 'Fleet', 'Set off-duty / update licence expiry (blocked while on duty)', [R.F], { params: [id], ok: [200] }],

  ['post', '/routes/plans', 'Routes', 'Optimise stop order via the Python route service (heuristic, no live traffic). `save:false` previews.', [R.D], { body: 'RoutePlanRequest', ok: [201, 'RoutePlanResult'], errors: [422, 503] }],
  ['get', '/routes/plans', 'Routes', 'Recent route plans', [R.D, R.F], { ok: [200] }],
  ['get', '/routes/plans/{id}', 'Routes', 'Plan with ordered stops', [R.D], { params: [id], ok: [200] }],
  ['post', '/routes/plans/{id}/assign', 'Routes', 'Assign every shipment on the plan to one driver — atomic (all or nothing)', [R.D], { params: [id], body: 'DriverRef', ok: [200] }],
  ['get', '/routes/mine', 'Routes', 'Driver: my active stops in order', [R.DR], { ok: [200] }],

  ['post', '/tracking/events', 'Tracking', 'Driver submits a GPS event for THEIR assigned vehicle. Duplicate → 200 `duplicate`; late → 202 `late:true` (history kept, projection not regressed); impossible → 422.', [R.DR], { body: 'GpsEvent', ok: [202, 'GpsAck'], errors: [403, 422, 503] }],
  ['get', '/tracking/vehicles/latest', 'Tracking', 'Latest position of every vehicle (dispatch map)', [R.D, R.F], { ok: [200] }],
  ['get', '/tracking/shipments/{id}/location', 'Tracking', 'Latest location. Customers get lat/lng only, and only while the shipment is live.', [R.D, R.F, R.C, R.DR, R.W], { params: [id], ok: [200] }],
  ['get', '/tracking/shipments/{id}/history', 'Tracking', 'RAW GPS history — sensitive; dispatcher/fleet admin only', [R.D, R.F], { params: [id, q('limit', { type: 'integer', maximum: 2000 })], ok: [200] }],
  ['get', '/tracking/vehicles/{id}/history', 'Tracking', 'RAW GPS history per vehicle — sensitive', [R.D, R.F], { params: [id], ok: [200] }],
  ['get', '/tracking/shipments/{id}/eta', 'Tracking', 'ETA with confidence and stated basis (no live traffic)', [R.D, R.F, R.C, R.DR, R.W], { params: [id], ok: [200, 'Eta'] }],
  ['get', '/tracking/report', 'Tracking', 'Aggregated fleet tracking report', [R.D, R.F], { ok: [200] }],

  ['get', '/warehouses', 'Warehouse', 'List warehouses', ALL, { ok: [200] }],
  ['get', '/warehouses/{id}/queue', 'Warehouse', 'Incoming / processing / ready / outgoing queues (operators: own warehouse only)', [R.W, R.D], { params: [id], ok: [200] }],
  ['get', '/notifications', 'Notifications', 'My notifications (in-app or email history)', ALL, { params: [...page, q('channel', { type: 'string', enum: ['in_app', 'email'] }), q('unread', { type: 'string', enum: ['true', 'false'] })], ok: [200] }],
  ['post', '/notifications/{id}/read', 'Notifications', 'Mark my notification read', ALL, { params: [id], ok: [204] }],
  ['get', '/analytics/summary', 'Analytics', 'KPIs: totals, on-time rate, volume, fleet utilisation, driver performance, maintenance', [R.D, R.F, R.W], { ok: [200] }],
  ['get', '/analytics/tracking', 'Analytics', 'Tracking-service fleet report', [R.D, R.F], { ok: [200] }],
  ['get', '/maps/geocode', 'Integrations', 'Geocode an address (MOCK provider). 429 + Retry-After on provider limit; 503 on outage.', [R.D, R.C, R.W], { params: [q('q', { type: 'string', minLength: 3 })], ok: [200] }],
  ['post', '/webhooks/carrier', 'Webhooks', 'Inbound carrier webhook. HMAC-SHA256 of `${timestamp}.${rawBody}` in X-RouteSphere-Signature, 5-minute window, de-duplicated by event id.', null, { body: 'WebhookEvent', ok: [200], headers: ['X-RouteSphere-Timestamp', 'X-RouteSphere-Signature'], errors: [400, 401] }],
  ['get', '/admin/jobs', 'Operations', 'Jobs by status (default dead) + queue stats', [R.D, R.F], { params: [q('status', { type: 'string', enum: ['queued', 'running', 'done', 'failed', 'dead'] })], ok: [200] }],
  ['post', '/admin/jobs/{id}/retry', 'Operations', 'Controlled recovery: re-queue a dead/failed job', [R.D, R.F], { params: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], ok: [200] }],
  ['get', '/admin/audit', 'Operations', 'Audit log', [R.D, R.F], { params: page, ok: [200] }],
  ['get', '/admin/integrations', 'Operations', 'Which integrations are real vs mock', [R.D, R.F], { ok: [200] }],
  ['post', '/admin/integrations/fault', 'Operations', 'Fault injection for incident drills (disabled in production)', [R.D, R.F], { body: 'FaultRequest', ok: [200] }],
];

const schemas = {
  Error: { type: 'object', properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string', example: 'VALIDATION_ERROR' }, message: { type: 'string' }, details: {}, requestId: { type: 'string' } } } } },
  LoginRequest: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', format: 'email' }, password: { type: 'string' } } },
  RefreshRequest: { type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string' } } },
  User: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, role: { type: 'string', enum: ['dispatcher', 'driver', 'warehouse_operator', 'customer', 'fleet_admin'] }, email: { type: 'string' }, name: { type: 'string' }, warehouseId: { type: ['string', 'null'] } } },
  TokenPair: { type: 'object', properties: { data: { type: 'object', properties: { accessToken: { type: 'string' }, refreshToken: { type: 'string' }, expiresInSec: { type: 'integer' }, user: ref('User') } } } },
  Shipment: { type: 'object', properties: { data: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, trackingNumber: { type: 'string', example: 'RS26A1B2C3D4' }, status: { type: 'string', enum: STATUS }, priority: { type: 'string' }, weightKg: { type: 'number' }, recipientName: { type: 'string' }, deliveryAddress: { type: 'string' }, deliveryLat: { type: 'number' }, deliveryLng: { type: 'number' }, windowStart: { type: 'string', format: 'date-time' }, windowEnd: { type: 'string', format: 'date-time' }, version: { type: 'integer' } } } } },
  ShipmentList: { type: 'object', properties: { data: { type: 'array', items: { type: 'object' } }, meta: { type: 'object', properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' } } } } },
  ShipmentDetail: { type: 'object', description: 'Shipment + items, stops, assignment, allowedNext' },
  ShipmentCreate: { type: 'object', required: ['originWarehouseId', 'recipientName', 'deliveryAddress', 'deliveryLat', 'deliveryLng', 'windowStart', 'windowEnd', 'items'], properties: { customerId: { type: 'string', format: 'uuid', description: 'required for dispatchers' }, originWarehouseId: { type: 'string', format: 'uuid' }, priority: { type: 'string', enum: ['low', 'normal', 'high', 'urgent'] }, recipientName: { type: 'string', maxLength: 120 }, deliveryAddress: { type: 'string' }, deliveryLat: { type: 'number', minimum: -90, maximum: 90 }, deliveryLng: { type: 'number', minimum: -180, maximum: 180 }, windowStart: { type: 'string', format: 'date-time' }, windowEnd: { type: 'string', format: 'date-time' }, items: { type: 'array', minItems: 1, items: { type: 'object', required: ['description', 'quantity', 'weightKg'], properties: { description: { type: 'string' }, quantity: { type: 'integer', minimum: 1 }, weightKg: { type: 'number', minimum: 0 } } } } } },
  ShipmentPatch: { type: 'object', properties: { priority: { type: 'string' }, recipientName: { type: 'string' }, deliveryAddress: { type: 'string' }, deliveryLat: { type: 'number' }, deliveryLng: { type: 'number' }, windowStart: { type: 'string' }, windowEnd: { type: 'string' }, version: { type: 'integer' } } },
  StatusRequest: { type: 'object', required: ['to'], properties: { to: { type: 'string', enum: STATUS }, reason: { type: 'string', maxLength: 300 }, eventRef: { type: 'string', maxLength: 100, description: 'idempotency reference' } } },
  PodRequest: { type: 'object', required: ['recipientName'], properties: { recipientName: { type: 'string' }, notes: { type: 'string' }, lat: { type: 'number' }, lng: { type: 'number' }, photoBase64: { type: 'string' }, photoMime: { type: 'string', enum: ['image/png', 'image/jpeg'] } } },
  Pod: { type: 'object', properties: { data: { type: 'object', properties: { id: { type: 'string' }, shipmentId: { type: 'string' }, recipientName: { type: 'string' }, deliveredAt: { type: 'string' }, hasPhoto: { type: 'boolean' }, photoSha256: { type: 'string' } } } } },
  AssignRequest: { type: 'object', required: ['shipmentId', 'driverId', 'vehicleId'], properties: { shipmentId: { type: 'string', format: 'uuid' }, driverId: { type: 'string', format: 'uuid' }, vehicleId: { type: 'string', format: 'uuid' }, routePlanId: { type: 'string', format: 'uuid' } } },
  ShipmentRef: { type: 'object', required: ['shipmentId'], properties: { shipmentId: { type: 'string', format: 'uuid' }, reason: { type: 'string' } } },
  DriverRef: { type: 'object', required: ['driverId'], properties: { driverId: { type: 'string', format: 'uuid' } } },
  VehicleCreate: { type: 'object', required: ['plate', 'type', 'capacityKg'], properties: { plate: { type: 'string' }, type: { type: 'string', enum: ['van', 'truck', 'bike', 'refrigerated'] }, capacityKg: { type: 'number', exclusiveMinimum: 0 }, warehouseId: { type: 'string' } } },
  Vehicle: { type: 'object', properties: { data: { type: 'object' } } },
  MaintenanceCreate: { type: 'object', required: ['kind', 'scheduledDate'], properties: { kind: { type: 'string' }, scheduledDate: { type: 'string', format: 'date' }, notes: { type: 'string' }, cost: { type: 'number' } } },
  MaintenanceStatus: { type: 'object', required: ['to'], properties: { to: { type: 'string', enum: ['in_progress', 'completed', 'cancelled'] }, cost: { type: 'number' } } },
  DriverCreate: { type: 'object', required: ['name', 'email', 'password', 'licenseNo', 'licenseExpiry'], properties: { name: { type: 'string' }, email: { type: 'string' }, password: { type: 'string', minLength: 10 }, licenseNo: { type: 'string', description: 'synthetic' }, licenseExpiry: { type: 'string', format: 'date' } } },
  RoutePlanRequest: { type: 'object', required: ['warehouseId', 'vehicleId', 'shipmentIds'], properties: { warehouseId: { type: 'string' }, vehicleId: { type: 'string' }, shipmentIds: { type: 'array', items: { type: 'string' }, maxItems: 100 }, departAt: { type: 'string', format: 'date-time' }, save: { type: 'boolean', default: true } } },
  RoutePlanResult: { type: 'object', properties: { data: { type: 'object', properties: { sequence: { type: 'array', items: { type: 'object' } }, unserved: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } } } }, total_distance_km: { type: 'number' }, total_duration_min: { type: 'number' }, algorithm: { type: 'string' }, planId: { type: 'string' } } } } },
  GpsEvent: { type: 'object', required: ['eventId', 'lat', 'lng', 'recordedAt'], properties: { eventId: { type: 'string', description: 'device-unique id; the dedupe key' }, vehicleId: { type: 'string', description: 'ignored/validated: must equal your assigned vehicle' }, shipmentId: { type: 'string' }, lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 }, speedKph: { type: 'number', minimum: 0, maximum: 300 }, recordedAt: { type: 'string', format: 'date-time', description: 'DEVICE time — the ordering key' }, source: { type: 'string', enum: ['device', 'simulator'] } } },
  GpsAck: { type: 'object', properties: { data: { type: 'object', properties: { status: { type: 'string', enum: ['accepted', 'duplicate'] }, projection_updated: { type: 'boolean' }, late: { type: 'boolean' } } } } },
  Eta: { type: 'object', properties: { data: { type: 'object', properties: { eta: { type: 'string' }, remaining_km: { type: 'number' }, confidence: { type: 'string', enum: ['high', 'medium', 'low'] }, basis: { type: 'string' }, late: { type: 'boolean' } } } } },
  WebhookEvent: { type: 'object', required: ['id', 'type'], properties: { id: { type: 'string' }, type: { type: 'string' }, data: { type: 'object' } } },
  FaultRequest: { type: 'object', properties: { notifyOutage: { type: 'boolean' }, mapsOutage: { type: 'boolean' }, notifyFailNext: { type: 'integer' } } },
};

const errDesc = { 400: 'Validation error (VALIDATION_ERROR / BAD_REQUEST)', 401: 'Missing/invalid token', 403: 'Authenticated but role not permitted', 404: 'Not found — also returned for resources the caller may not see', 409: 'State conflict (INVALID_TRANSITION, ALREADY_ASSIGNED, VERSION_CONFLICT, …)', 413: 'Payload too large', 422: 'Business rule violated (CAPACITY_EXCEEDED, LICENSE_EXPIRED, …)', 429: 'Rate limited', 503: 'Dependency unavailable (TRACKING_UNAVAILABLE, ROUTE_SERVICE_UNAVAILABLE, …)' };

const paths = {};
for (const [method, path, tag, summary, roles, o = {}] of ops) {
  const responses = {};
  const [code, sch] = o.ok ?? [200];
  responses[code] = { description: 'Success', ...(sch ? { content: { 'application/json': { schema: ref(sch) } } } : {}) };
  for (const c of new Set([400, ...(roles ? [401, 403] : []), ...(o.errors ?? [])])) responses[c] = { description: errDesc[c], content: { 'application/json': { schema: ref('Error') } } };
  if (path.includes('{id}') || path.includes('{tn}')) responses[404] = { description: errDesc[404], content: { 'application/json': { schema: ref('Error') } } };
  paths[path] ??= {};
  paths[path][method] = {
    tags: [tag], summary,
    description: [roles ? `**Roles:** ${roles.join(', ')}` : '**Public**', o.extra, o.idempotency ? 'Send `Idempotency-Key` (≤128 chars): same key+body replays the stored response; same key with a different body → 409.' : null].filter(Boolean).join('\n\n'),
    ...(roles ? { security: [{ bearerAuth: [] }] } : { security: [] }),
    'x-roles': roles ?? [],
    parameters: [...(o.params ?? []), ...(o.headers ?? []).map((h) => ({ name: h, in: 'header', required: true, schema: { type: 'string' } })), ...(o.idempotency ? [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }] : [])],
    ...(o.body ? { requestBody: { required: true, content: { 'application/json': { schema: ref(o.body) } } } } : {}),
    responses,
  };
}

export const openapi = {
  openapi: '3.0.3',
  info: { title: 'RouteSphere API', version: '1.0.0', description: 'Fleet, shipment, dispatch & delivery tracking. All data is synthetic; maps, notifications and shipping labels are MOCK integrations.\n\nConventions: success `{data, meta?}`; errors `{error:{code,message,details?,requestId}}`; `x-request-id` header echoed; pagination `page`/`limit` with `meta.total`; versioned under `/api/v1`.\n\nShipment lifecycle: created → processing → ready_for_dispatch → assigned → dispatched → in_transit → (arrived_at_stop) → out_for_delivery → delivered; side states delayed, delivery_failed, cancelled, returned. See GET /shipments/transitions.\n\nGPS ordering rule: events are keyed (vehicle, eventId) and ordered by device `recordedAt`; the latest-position projection only moves forward.' },
  servers: [{ url: 'http://localhost:4000/api/v1', description: 'Local' }],
  tags: [...new Set(ops.map((o) => o[2]))].map((name) => ({ name })),
  components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }, schemas },
  paths,
};

fs.mkdirSync('docs/api', { recursive: true });
fs.writeFileSync('docs/api/openapi.json', JSON.stringify(openapi, null, 2));

// ---- Postman collection (v2.1) with login script that stores the token
const exampleBody = { LoginRequest: { email: 'dispatcher@routesphere.test', password: 'Passw0rd!demo' }, StatusRequest: { to: 'processing' }, AssignRequest: { shipmentId: '{{shipmentId}}', driverId: '{{driverId}}', vehicleId: '{{vehicleId}}' }, ShipmentRef: { shipmentId: '{{shipmentId}}' }, GpsEvent: { eventId: 'evt-{{$timestamp}}', lat: 12.97, lng: 77.59, speedKph: 35, recordedAt: '{{$isoTimestamp}}', source: 'simulator' }, PodRequest: { recipientName: 'Synthetic Recipient', notes: 'Left at door' }, RoutePlanRequest: { warehouseId: '{{warehouseId}}', vehicleId: '{{vehicleId}}', shipmentIds: ['{{shipmentId}}'], save: false }, ShipmentCreate: { customerId: '{{customerId}}', originWarehouseId: '{{warehouseId}}', priority: 'normal', recipientName: 'Postman Recipient', deliveryAddress: '12 MG Road, Bengaluru', deliveryLat: 12.9756, deliveryLng: 77.6068, windowStart: '{{$isoTimestamp}}', windowEnd: '2030-01-01T00:00:00.000Z', items: [{ description: 'Box', quantity: 1, weightKg: 5 }] }, RefreshRequest: { refreshToken: '{{refreshToken}}' }, VehicleCreate: { plate: 'KA09PM{{$randomInt}}', type: 'van', capacityKg: 800 }, MaintenanceCreate: { kind: 'Oil change', scheduledDate: '2030-01-01' } };
const items = {};
for (const [method, path, tag, summary, roles, o = {}] of ops) {
  const url = path.replace(/\{(\w+)\}/g, ':$1');
  const req = { name: `${method.toUpperCase()} ${path}`, request: { method: method.toUpperCase(), header: [{ key: 'Content-Type', value: 'application/json' }, ...(o.idempotency ? [{ key: 'Idempotency-Key', value: '{{$guid}}' }] : [])], url: { raw: `{{baseUrl}}${url}`, host: ['{{baseUrl}}'], path: url.split('/').filter(Boolean), variable: [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ key: m[1], value: `{{${m[1] === 'id' ? 'shipmentId' : m[1]}}}` })) }, description: summary + (roles ? `\nRoles: ${roles.join(', ')}` : '\nPublic'), ...(o.body ? { body: { mode: 'raw', raw: JSON.stringify(exampleBody[o.body] ?? {}, null, 2) } } : {}), ...(roles ? { auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] } } : { auth: { type: 'noauth' } }) } };
  if (path === '/auth/login') req.event = [{ listen: 'test', script: { type: 'text/javascript', exec: ['const d = pm.response.json().data;', 'pm.collectionVariables.set("accessToken", d.accessToken);', 'pm.collectionVariables.set("refreshToken", d.refreshToken);'] } }];
  (items[tag] ??= []).push(req);
}
const collection = { info: { name: 'RouteSphere API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json', description: 'Run "POST /auth/login" first (change the email to switch role). Demo password: Passw0rd!demo. Set shipmentId/driverId/vehicleId/warehouseId/customerId from list calls.' }, variable: ['baseUrl|http://localhost:4000/api/v1', 'accessToken|', 'refreshToken|', 'shipmentId|', 'driverId|', 'vehicleId|', 'warehouseId|', 'customerId|'].map((s) => { const [key, value] = s.split('|'); return { key, value }; }), item: Object.entries(items).map(([name, item]) => ({ name, item })) };
fs.writeFileSync('docs/api/RouteSphere.postman_collection.json', JSON.stringify(collection, null, 2));

// ---- Markdown reference
let md = '# RouteSphere API reference\n\n> Generated from `scripts/gen-api-docs.mjs` (same table as `openapi.json` and the Postman collection). Interactive docs: `http://localhost:4000/api/v1/docs`.\n\n## Conventions\n\n- Base URL `/api/v1`; JSON; `Authorization: Bearer <accessToken>`; every response carries `x-request-id`.\n- Success `{ "data": …, "meta": … }`; error `{ "error": { "code", "message", "details?", "requestId" } }`.\n- Pagination `?page=&limit=` (limit ≤ 100) → `meta.total`.\n- Resources a caller may not see return **404**, not 403 (no existence leak).\n- Idempotency: `Idempotency-Key` on `POST /shipments`; `eventRef` on status changes; `eventId` on GPS events; assign/dispatch/POD are naturally idempotent.\n\n## Error codes\n\n' + Object.entries(errDesc).map(([c, d]) => `- **${c}** — ${d}`).join('\n') + '\n\n';
for (const tag of new Set(ops.map((o) => o[2]))) {
  md += `## ${tag}\n\n| Method | Path | Roles | Summary |\n|---|---|---|---|\n`;
  for (const [m, p, _t, s, r] of ops.filter((o) => o[2] === tag)) md += `| ${m.toUpperCase()} | \`${p}\` | ${r ? r.join(', ') : 'public'} | ${s.replace(/\|/g, '\\|')} |\n`;
  md += '\n';
}
md += '## Examples\n\n```bash\n# login\ncurl -s localhost:4000/api/v1/auth/login -H "content-type: application/json" -d \'{"email":"dispatcher@routesphere.test","password":"Passw0rd!demo"}\'\n# submit a GPS event as a driver (duplicate -> 200 duplicate; late -> 202 late:true)\ncurl -s localhost:4000/api/v1/tracking/events -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \\\n  -d \'{"eventId":"e-1","lat":12.97,"lng":77.59,"recordedAt":"2026-01-01T10:00:00Z"}\'\n```\n\n## Webhook signing\n\n```js\nconst sig = crypto.createHmac("sha256", WEBHOOK_SECRET).update(`${timestamp}.${rawBody}`).digest("hex");\n// headers: X-RouteSphere-Timestamp: <unix seconds>, X-RouteSphere-Signature: <sig>\n```\n';
fs.writeFileSync('docs/api/API_REFERENCE.md', md);
console.log(`${ops.length} operations -> openapi.json, postman collection, API_REFERENCE.md`);
