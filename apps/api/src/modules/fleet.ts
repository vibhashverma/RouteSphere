import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, tx } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { body, idParam, pageQuery, query, uuid } from '../lib/validate.js';

export const fleetRouter = Router();
fleetRouter.use(authenticate);
const read = requireRole('dispatcher', 'fleet_admin');
const write = requireRole('fleet_admin');

// ---------------- vehicles ----------------
const vehicleSchema = z.object({
  plate: z.string().trim().min(3).max(20).transform((s) => s.toUpperCase()),
  type: z.enum(['van', 'truck', 'bike', 'refrigerated']),
  capacityKg: z.number().positive().max(100000),
  warehouseId: uuid.optional(),
});

fleetRouter.get('/vehicles', read, async (req, res) => {
  const q = query(req, pageQuery.extend({ status: z.enum(['available', 'in_service', 'maintenance', 'retired']).optional() }));
  const args: any[] = []; let w = '';
  if (q.status) { args.push(q.status); w = 'WHERE v.status=$1'; }
  const total = (await pool.query(`SELECT count(*)::int n FROM vehicles v ${w}`, args)).rows[0].n;
  const rows = (await pool.query(
    `SELECT v.*, COALESCE((SELECT sum(s.weight_kg) FROM assignments a JOIN shipments s ON s.id=a.shipment_id WHERE a.vehicle_id=v.id AND a.status='active'),0) AS load_kg,
       (SELECT min(scheduled_date) FROM vehicle_maintenance m WHERE m.vehicle_id=v.id AND m.status IN ('scheduled','in_progress')) AS next_maintenance
     FROM vehicles v ${w} ORDER BY v.plate LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, args)).rows;
  res.json({ data: rows.map(vDto), meta: { page: q.page, limit: q.limit, total } });
});
const vDto = (v: any) => ({ id: v.id, plate: v.plate, type: v.type, capacityKg: v.capacity_kg, status: v.status, warehouseId: v.warehouse_id, loadKg: v.load_kg, nextMaintenance: v.next_maintenance });

fleetRouter.post('/vehicles', write, async (req, res) => {
  const b = body(req, vehicleSchema);
  try {
    const r = await pool.query(`INSERT INTO vehicles(plate,type,capacity_kg,warehouse_id) VALUES ($1,$2,$3,$4) RETURNING *`, [b.plate, b.type, b.capacityKg, b.warehouseId ?? null]);
    await audit(pool, req.user!.id, 'vehicle.create', 'vehicle', r.rows[0].id, b, req.requestId);
    res.status(201).json({ data: vDto(r.rows[0]) });
  } catch (e: any) {
    if (e.code === '23505') throw conflict('A vehicle with this plate already exists', 'DUPLICATE_PLATE');
    if (e.code === '23503') throw conflict('Unknown warehouse', 'INVALID_WAREHOUSE');
    throw e;
  }
});

fleetRouter.get('/vehicles/:id', read, async (req, res) => {
  const id = idParam(req);
  const v = (await pool.query('SELECT * FROM vehicles WHERE id=$1', [id])).rows[0];
  if (!v) throw notFound('Vehicle not found');
  const m = (await pool.query('SELECT * FROM vehicle_maintenance WHERE vehicle_id=$1 ORDER BY scheduled_date DESC', [id])).rows;
  res.json({ data: { ...vDto(v), maintenance: m } });
});

fleetRouter.patch('/vehicles/:id', write, async (req, res) => {
  const id = idParam(req);
  const b = body(req, z.object({ capacityKg: z.number().positive().max(100000).optional(), status: z.enum(['available', 'retired']).optional(), type: z.enum(['van', 'truck', 'bike', 'refrigerated']).optional() }));
  const out = await tx(async (c) => {
    const v = (await c.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!v) throw notFound('Vehicle not found');
    if (b.status && v.status === 'in_service') throw conflict('Vehicle has active assignments', 'VEHICLE_IN_SERVICE');
    if (b.status === 'available' && v.status === 'maintenance') throw conflict('Complete maintenance first', 'IN_MAINTENANCE');
    return (await c.query(`UPDATE vehicles SET capacity_kg=$2,status=$3,type=$4 WHERE id=$1 RETURNING *`, [id, b.capacityKg ?? v.capacity_kg, b.status ?? v.status, b.type ?? v.type])).rows[0];
  });
  res.json({ data: vDto(out) });
});

// ---------------- maintenance ----------------
const maintSchema = z.object({
  kind: z.string().trim().min(2).max(80),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().max(500).optional(),
  cost: z.number().min(0).max(1_000_000).optional(),
});

fleetRouter.get('/maintenance', read, async (req, res) => {
  const q = query(req, pageQuery.extend({ status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled']).optional(), vehicleId: uuid.optional() }));
  const args: any[] = []; const wh: string[] = [];
  if (q.status) { args.push(q.status); wh.push(`m.status=$${args.length}`); }
  if (q.vehicleId) { args.push(q.vehicleId); wh.push(`m.vehicle_id=$${args.length}`); }
  const w = wh.length ? 'WHERE ' + wh.join(' AND ') : '';
  const total = (await pool.query(`SELECT count(*)::int n FROM vehicle_maintenance m ${w}`, args)).rows[0].n;
  const rows = (await pool.query(
    `SELECT m.*, v.plate, (m.status='scheduled' AND m.scheduled_date < current_date) AS overdue FROM vehicle_maintenance m JOIN vehicles v ON v.id=m.vehicle_id ${w}
     ORDER BY m.scheduled_date DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, args)).rows;
  res.json({ data: rows, meta: { page: q.page, limit: q.limit, total } });
});

fleetRouter.post('/vehicles/:id/maintenance', write, async (req, res) => {
  const id = idParam(req);
  const b = body(req, maintSchema);
  const r = await tx(async (c) => {
    const v = (await c.query('SELECT 1 FROM vehicles WHERE id=$1 FOR UPDATE', [id])).rowCount;
    if (!v) throw notFound('Vehicle not found');
    return (await c.query(`INSERT INTO vehicle_maintenance(vehicle_id,kind,scheduled_date,notes,cost) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [id, b.kind, b.scheduledDate, b.notes ?? null, b.cost ?? null])).rows[0];
  });
  res.status(201).json({ data: r });
});

/** Maintenance lifecycle. Starting maintenance is refused while the vehicle has active assignments. */
fleetRouter.post('/maintenance/:id/status', write, async (req, res) => {
  const id = idParam(req);
  const b = body(req, z.object({ to: z.enum(['in_progress', 'completed', 'cancelled']), cost: z.number().min(0).optional() }));
  const out = await tx(async (c) => {
    const m = (await c.query('SELECT * FROM vehicle_maintenance WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!m) throw notFound('Maintenance record not found');
    const ok = { scheduled: ['in_progress', 'cancelled'], in_progress: ['completed', 'cancelled'], completed: [], cancelled: [] } as Record<string, string[]>;
    if (!ok[m.status].includes(b.to)) throw conflict(`Cannot move maintenance from '${m.status}' to '${b.to}'`, 'INVALID_TRANSITION');
    const v = (await c.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [m.vehicle_id])).rows[0];
    if (b.to === 'in_progress') {
      const act = await c.query(`SELECT 1 FROM assignments WHERE vehicle_id=$1 AND status='active' LIMIT 1`, [v.id]);
      if (act.rowCount) throw conflict('Vehicle has active assignments; reassign them first', 'VEHICLE_IN_SERVICE');
      await c.query(`UPDATE vehicles SET status='maintenance' WHERE id=$1`, [v.id]);
    } else if (v.status === 'maintenance') {
      await c.query(`UPDATE vehicles SET status='available' WHERE id=$1`, [v.id]);
    }
    const u = (await c.query(`UPDATE vehicle_maintenance SET status=$2, completed_at=CASE WHEN $2='completed' THEN now() ELSE completed_at END, cost=COALESCE($3,cost) WHERE id=$1 RETURNING *`, [id, b.to, b.cost ?? null])).rows[0];
    await audit(c, req.user!.id, 'maintenance.' + b.to, 'vehicle', v.id, { maintenanceId: id }, req.requestId);
    return u;
  });
  res.json({ data: out });
});

// ---------------- drivers ----------------
const dDto = (d: any) => ({ id: d.id, userId: d.user_id, name: d.name, email: d.email, licenseNo: d.license_no, licenseExpiry: d.license_expiry, status: d.status, vehicleId: d.vehicle_id, vehiclePlate: d.plate ?? null, activeJobs: d.active_jobs ?? 0, delivered: d.delivered ?? 0 });

fleetRouter.get('/drivers', read, async (req, res) => {
  const q = query(req, pageQuery.extend({ status: z.enum(['available', 'on_duty', 'off_duty']).optional() }));
  const args: any[] = []; let w = '';
  if (q.status) { args.push(q.status); w = 'WHERE d.status=$1'; }
  const total = (await pool.query(`SELECT count(*)::int n FROM drivers d ${w}`, args)).rows[0].n;
  const rows = (await pool.query(
    `SELECT d.*, u.name, u.email, v.plate,
       (SELECT count(*)::int FROM assignments a WHERE a.driver_id=d.id AND a.status='active') AS active_jobs,
       (SELECT count(*)::int FROM assignments a WHERE a.driver_id=d.id AND a.status='completed') AS delivered
     FROM drivers d JOIN users u ON u.id=d.user_id LEFT JOIN vehicles v ON v.id=d.vehicle_id ${w}
     ORDER BY u.name LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, args)).rows;
  res.json({ data: rows.map(dDto), meta: { page: q.page, limit: q.limit, total } });
});

fleetRouter.post('/drivers', write, async (req, res) => {
  const b = body(req, z.object({
    name: z.string().trim().min(2).max(100), email: z.string().email().max(200),
    password: z.string().min(10).max(100),
    licenseNo: z.string().trim().min(4).max(30), licenseExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }));
  try {
    const out = await tx(async (c) => {
      const u = (await c.query(`INSERT INTO users(email,name,password_hash,role) VALUES ($1,$2,$3,'driver') RETURNING id`, [b.email.toLowerCase(), b.name, await bcrypt.hash(b.password, config.bcryptCost)])).rows[0];
      const d = (await c.query(`INSERT INTO drivers(user_id,license_no,license_expiry) VALUES ($1,$2,$3) RETURNING *`, [u.id, b.licenseNo, b.licenseExpiry])).rows[0];
      await audit(c, req.user!.id, 'driver.create', 'driver', d.id, { email: b.email }, req.requestId);
      return { ...d, name: b.name, email: b.email };
    });
    res.status(201).json({ data: dDto(out) });
  } catch (e: any) {
    if (e.code === '23505') throw conflict('Email or licence number already in use', 'DUPLICATE');
    throw e;
  }
});

fleetRouter.get('/drivers/me', requireRole('driver'), async (req, res) => {
  const d = (await pool.query(`SELECT d.*,u.name,u.email,v.plate FROM drivers d JOIN users u ON u.id=d.user_id LEFT JOIN vehicles v ON v.id=d.vehicle_id WHERE d.user_id=$1`, [req.user!.id])).rows[0];
  if (!d) throw forbidden('No driver profile');
  res.json({ data: dDto(d) });
});

fleetRouter.patch('/drivers/:id', write, async (req, res) => {
  const id = idParam(req);
  const b = body(req, z.object({ status: z.enum(['available', 'off_duty']).optional(), licenseExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }));
  const out = await tx(async (c) => {
    const d = (await c.query('SELECT * FROM drivers WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!d) throw notFound('Driver not found');
    if (b.status && d.status === 'on_duty') throw conflict('Driver has active assignments', 'DRIVER_ON_DUTY');
    return (await c.query(`UPDATE drivers SET status=$2, license_expiry=$3 WHERE id=$1 RETURNING *`, [id, b.status ?? d.status, b.licenseExpiry ?? d.license_expiry])).rows[0];
  });
  res.json({ data: out });
});
