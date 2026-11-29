import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { migrate } from './migrate.js';
import { pool, tx } from './pool.js';

/** Synthetic demo data only. All demo accounts share the password below (documented in README). */
export const DEMO_PASSWORD = 'Passw0rd!demo';

export async function seed(reset = false) {
  await migrate(false);
  if (reset) await pool.query(`TRUNCATE users, warehouses, vehicles, shipments, jobs, audit_logs, idempotency_keys, webhook_events, notifications, gps_events, eta_records RESTART IDENTITY CASCADE`);
  const exists = await pool.query(`SELECT 1 FROM users LIMIT 1`);
  if (exists.rowCount) return false;
  const hash = await bcrypt.hash(DEMO_PASSWORD, config.bcryptCost);

  await tx(async (c) => {
    const wh: Record<string, string> = {};
    for (const [code, name, address, lat, lng] of [
      ['BLR-N', 'Bengaluru North Hub', 'Hebbal Industrial Area, Bengaluru', 13.0358, 77.597],
      ['BLR-S', 'Bengaluru South Hub', 'Electronic City Phase 1, Bengaluru', 12.8452, 77.6602],
      ['BLR-E', 'Bengaluru East Hub', 'Whitefield Logistics Park, Bengaluru', 12.9698, 77.75],
    ] as const) {
      wh[code] = (await c.query(`INSERT INTO warehouses(code,name,address,lat,lng) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [code, name, address, lat, lng])).rows[0].id;
    }
    const user = async (email: string, name: string, role: string, w: string | null = null) =>
      (await c.query(`INSERT INTO users(email,name,password_hash,role,warehouse_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [email, name, hash, role, w])).rows[0].id as string;

    await user('dispatcher@routesphere.test', 'Dana Dispatcher', 'dispatcher');
    await user('dispatcher2@routesphere.test', 'Dev Dispatcher', 'dispatcher');
    await user('fleet@routesphere.test', 'Farah Fleet', 'fleet_admin');
    await user('warehouse@routesphere.test', 'Wes Warehouse', 'warehouse_operator', wh['BLR-N']);
    await user('warehouse2@routesphere.test', 'Wen Warehouse', 'warehouse_operator', wh['BLR-S']);
    const customers = [
      await user('customer@routesphere.test', 'Cara Customer', 'customer'),
      await user('customer2@routesphere.test', 'Chen Customer', 'customer'),
    ];

    const vehicles: string[] = [];
    for (const [plate, type, cap, w] of [
      ['KA01AB1001', 'van', 800, 'BLR-N'], ['KA01AB1002', 'van', 800, 'BLR-N'], ['KA01AB1003', 'truck', 3000, 'BLR-S'],
      ['KA01AB1004', 'truck', 3000, 'BLR-S'], ['KA01AB1005', 'bike', 40, 'BLR-E'], ['KA01AB1006', 'refrigerated', 1200, 'BLR-E'],
    ] as const) vehicles.push((await c.query(`INSERT INTO vehicles(plate,type,capacity_kg,warehouse_id) VALUES ($1,$2,$3,$4) RETURNING id`, [plate, type, cap, wh[w]])).rows[0].id);

    const drivers: string[] = [];
    for (const [i, n] of ['Ravi Driver', 'Sita Driver', 'Omar Driver', 'Lena Driver'].entries()) {
      const u = await user(`driver${i + 1}@routesphere.test`, n, 'driver');
      drivers.push((await c.query(`INSERT INTO drivers(user_id,license_no,license_expiry,vehicle_id) VALUES ($1,$2,$3,$4) RETURNING id`, [u, `SYN-DL-000${i + 1}`, '2030-12-31', vehicles[i]])).rows[0].id);
    }
    // a driver with an expired (synthetic) licence, for negative tests/demo
    const ue = await user('driver.expired@routesphere.test', 'Eli Expired', 'driver');
    await c.query(`INSERT INTO drivers(user_id,license_no,license_expiry) VALUES ($1,'SYN-DL-0099','2020-01-01')`, [ue]);

    await c.query(`INSERT INTO vehicle_maintenance(vehicle_id,kind,scheduled_date,status,notes) VALUES
      ($1,'Oil change', current_date + 5,'scheduled','Routine'),
      ($2,'Brake inspection', current_date - 3,'scheduled','Overdue (demo)'),
      ($2,'Tyre rotation', current_date - 40,'completed','Done')`, [vehicles[2], vehicles[3]]);

    // shipments in a spread of states (synthetic addresses)
    const spots = [['MG Road', 12.9756, 77.6068], ['Indiranagar', 12.9784, 77.6408], ['Koramangala', 12.9352, 77.6245], ['Jayanagar', 12.9308, 77.5838], ['Yelahanka', 13.1007, 77.5963], ['Hebbal', 13.0358, 77.597], ['Whitefield', 12.9698, 77.75], ['Electronic City', 12.8452, 77.6602]] as const;
    const states = ['created', 'processing', 'ready_for_dispatch', 'ready_for_dispatch', 'ready_for_dispatch', 'ready_for_dispatch', 'processing', 'created', 'ready_for_dispatch', 'ready_for_dispatch'];
    for (let i = 0; i < states.length; i++) {
      const [name, la, ln] = spots[i % spots.length];
      const whId = wh[i % 2 === 0 ? 'BLR-N' : 'BLR-S'];
      const s = (await c.query(
        `INSERT INTO shipments(tracking_number,customer_id,origin_warehouse_id,status,priority,weight_kg,recipient_name,delivery_address,delivery_lat,delivery_lng,window_start,window_end,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + interval '1 hour', now() + interval '8 hours', now() - ($11 || ' hours')::interval) RETURNING id`,
        [`RS26DEMO${String(i + 1).padStart(2, '0')}`, customers[i % 2], whId, states[i], ['normal', 'high', 'urgent', 'low'][i % 4], 20 + i * 15, `Recipient ${i + 1}`, `${10 + i} ${name}, Bengaluru`, la + (i % 3) * 0.004, ln + (i % 4) * 0.004, String(i)])).rows[0].id;
      await c.query(`INSERT INTO shipment_items(shipment_id,description,quantity,weight_kg) VALUES ($1,'Carton',2,$2)`, [s, (20 + i * 15) / 2]);
      await c.query(`INSERT INTO shipment_stops(shipment_id,seq,kind,address,lat,lng) VALUES ($1,1,'pickup','Warehouse',0,0),($1,2,'delivery',$2,$3,$4)`, [s, `${10 + i} ${name}`, la, ln]);
      await c.query(`INSERT INTO shipment_status_history(shipment_id,from_status,to_status,reason) VALUES ($1,NULL,'created','Seeded')`, [s]);
      if (states[i] !== 'created') await c.query(`INSERT INTO shipment_status_history(shipment_id,from_status,to_status,reason) VALUES ($1,'created',$2,'Seeded')`, [s, states[i]]);
    }
  });
  return true;
}

if (process.argv[1]?.endsWith('seed.ts')) {
  seed(process.argv.includes('--reset')).then((r) => { console.log(r ? 'seeded' : 'already seeded (use --reset)'); return pool.end(); }).catch((e) => { console.error(e); process.exit(1); });
}
