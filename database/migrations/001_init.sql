-- RouteSphere schema v1. System of record: PostgreSQL.
-- Ownership: Express API owns everything EXCEPT gps_events, vehicle_latest_location, eta_records
-- (written only by the FastAPI tracking service). The route service is stateless.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('dispatcher','driver','warehouse_operator','customer','fleet_admin')),
  warehouse_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON refresh_tokens(user_id);

CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  address text NOT NULL,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);
ALTER TABLE users ADD FOREIGN KEY (warehouse_id) REFERENCES warehouses(id);

CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plate text NOT NULL UNIQUE,
  type text NOT NULL CHECK (type IN ('van','truck','bike','refrigerated')),
  capacity_kg numeric(10,2) NOT NULL CHECK (capacity_kg > 0),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','in_service','maintenance','retired')),
  warehouse_id uuid REFERENCES warehouses(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE vehicle_maintenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_progress','completed','cancelled')),
  scheduled_date date NOT NULL,
  completed_at timestamptz,
  cost numeric(10,2) CHECK (cost IS NULL OR cost >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON vehicle_maintenance(vehicle_id, scheduled_date);

CREATE TABLE drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  license_no text NOT NULL UNIQUE,
  license_expiry date NOT NULL,
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available','on_duty','off_duty')),
  vehicle_id uuid REFERENCES vehicles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_number text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES users(id),
  origin_warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created','processing','ready_for_dispatch','assigned','dispatched','in_transit','arrived_at_stop','out_for_delivery','delivered','delivery_failed','delayed','cancelled','returned')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  weight_kg numeric(10,2) NOT NULL CHECK (weight_kg > 0),
  recipient_name text NOT NULL,
  delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng double precision NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (window_end > window_start)
);
CREATE INDEX ON shipments(customer_id);
CREATE INDEX ON shipments(status, created_at DESC);
CREATE INDEX ON shipments(origin_warehouse_id, status);
CREATE TABLE shipment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  description text NOT NULL,
  quantity int NOT NULL CHECK (quantity > 0),
  weight_kg numeric(10,2) NOT NULL CHECK (weight_kg >= 0)
);
CREATE INDEX ON shipment_items(shipment_id);
CREATE TABLE shipment_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  seq int NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pickup','delivery')),
  address text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','arrived','completed','failed')),
  arrived_at timestamptz,
  UNIQUE (shipment_id, seq)
);
CREATE TABLE shipment_status_history (
  id bigserial PRIMARY KEY,
  shipment_id uuid NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  actor_id uuid REFERENCES users(id),
  reason text,
  event_ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON shipment_status_history(shipment_id, id);

CREATE TABLE route_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  driver_id uuid REFERENCES drivers(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','completed','cancelled')),
  total_distance_km numeric(10,2),
  total_duration_min numeric(10,2),
  total_load_kg numeric(10,2),
  algorithm text,
  warnings jsonb NOT NULL DEFAULT '[]',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE route_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_plan_id uuid NOT NULL REFERENCES route_plans(id) ON DELETE CASCADE,
  seq int NOT NULL,
  shipment_id uuid NOT NULL REFERENCES shipments(id),
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  planned_arrival timestamptz,
  UNIQUE (route_plan_id, seq)
);
CREATE TABLE assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES shipments(id),
  driver_id uuid NOT NULL REFERENCES drivers(id),
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  route_plan_id uuid REFERENCES route_plans(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','completed')),
  assigned_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Concurrency control: at most one ACTIVE assignment per shipment, enforced by the database.
CREATE UNIQUE INDEX assignments_one_active_per_shipment ON assignments(shipment_id) WHERE status = 'active';
CREATE INDEX assignments_driver_active ON assignments(driver_id) WHERE status = 'active';

-- Owned by tracking-service ------------------------------------------------
CREATE TABLE gps_events (
  id bigserial PRIMARY KEY,
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  event_id text NOT NULL,
  driver_id uuid,
  shipment_id uuid,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  speed_kph double precision CHECK (speed_kph IS NULL OR (speed_kph >= 0 AND speed_kph < 300)),
  recorded_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'device',
  UNIQUE (vehicle_id, event_id)
);
CREATE INDEX gps_events_vehicle_time ON gps_events(vehicle_id, recorded_at DESC);
CREATE INDEX gps_events_shipment_time ON gps_events(shipment_id, recorded_at) WHERE shipment_id IS NOT NULL;
CREATE TABLE vehicle_latest_location (
  vehicle_id uuid PRIMARY KEY REFERENCES vehicles(id),
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  speed_kph double precision,
  recorded_at timestamptz NOT NULL,
  gps_event_pk bigint NOT NULL REFERENCES gps_events(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE eta_records (
  id bigserial PRIMARY KEY,
  shipment_id uuid NOT NULL,
  vehicle_id uuid,
  eta timestamptz NOT NULL,
  remaining_km double precision NOT NULL,
  confidence text NOT NULL,
  basis text NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON eta_records(shipment_id, computed_at DESC);
-- --------------------------------------------------------------------------

CREATE TABLE proof_of_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL UNIQUE REFERENCES shipments(id),
  recipient_name text NOT NULL,
  notes text,
  lat double precision,
  lng double precision,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  file_key text,
  file_mime text,
  file_sha256 text,
  file_size int,
  created_by uuid REFERENCES users(id)
);
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  shipment_id uuid REFERENCES shipments(id),
  kind text NOT NULL,
  channel text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app','email')),
  title text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','dead')),
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  idempotency_key text NOT NULL UNIQUE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notifications(user_id, created_at DESC);
CREATE TABLE webhook_events (
  id bigserial PRIMARY KEY,
  provider text NOT NULL,
  external_id text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, external_id)
);
CREATE TABLE shipping_labels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL UNIQUE REFERENCES shipments(id),
  provider text NOT NULL,
  carrier_ref text NOT NULL,
  label_url text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  detail jsonb,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_logs(entity, entity_id);
CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  queue text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','dead')),
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  last_error text,
  idempotency_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_ready ON jobs(queue, run_at) WHERE status = 'queued';
CREATE TABLE idempotency_keys (
  key text NOT NULL,
  user_id uuid NOT NULL,
  request_hash text NOT NULL,
  status_code int,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
