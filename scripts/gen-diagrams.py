"""Generates docs/architecture/*.svg (+ .png via Playwright) and database/diagrams/er-diagram.mmd.
ER diagram is built from the LIVE database schema, so it always matches the migrations.
Run: .venv\\Scripts\\python.exe scripts\\gen-diagrams.py   then   node scripts\\render-diagrams.mjs
"""
import html
import math
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "architecture"
OUT.mkdir(parents=True, exist_ok=True)
(ROOT / "database" / "diagrams").mkdir(parents=True, exist_ok=True)
PSQL = next(Path("C:/Program Files/PostgreSQL").glob("*/bin/psql.exe"))
FONT = "font-family='Segoe UI, Arial, sans-serif'"


def esc(s):
    return html.escape(str(s))


def svg_wrap(w, h, body, title):
    return (f"<svg xmlns='http://www.w3.org/2000/svg' width='{w}' height='{h}' viewBox='0 0 {w} {h}' {FONT}>"
            "<defs><marker id='a' viewBox='0 0 10 10' refX='9' refY='5' markerWidth='8' markerHeight='8' orient='auto-start-reverse'><path d='M0 0L10 5L0 10z' fill='#475569'/></marker>"
            "<marker id='r' viewBox='0 0 10 10' refX='9' refY='5' markerWidth='8' markerHeight='8' orient='auto-start-reverse'><path d='M0 0L10 5L0 10z' fill='#dc2626'/></marker></defs>"
            f"<rect width='{w}' height='{h}' fill='white'/><text x='24' y='34' font-size='22' font-weight='700' fill='#0f172a'>{esc(title)}</text>{body}</svg>")


def box(x, y, w, h, title, lines=(), fill="#eff6ff", stroke="#2563eb", tsize=14):
    s = f"<rect x='{x}' y='{y}' width='{w}' height='{h}' rx='8' fill='{fill}' stroke='{stroke}' stroke-width='1.6'/>"
    s += f"<text x='{x + w / 2}' y='{y + 22}' text-anchor='middle' font-size='{tsize}' font-weight='700' fill='#0f172a'>{esc(title)}</text>"
    for i, ln in enumerate(lines):
        s += f"<text x='{x + w / 2}' y='{y + 42 + i * 16}' text-anchor='middle' font-size='11.5' fill='#334155'>{esc(ln)}</text>"
    return s


def arrow(x1, y1, x2, y2, label="", color="#475569", dashed=False, marker="a", lx=0, ly=0):
    d = " stroke-dasharray='6 4'" if dashed else ""
    s = f"<line x1='{x1}' y1='{y1}' x2='{x2}' y2='{y2}' stroke='{color}' stroke-width='1.6'{d} marker-end='url(#{marker})'/>"
    if label:
        s += (f"<rect x='{(x1 + x2) / 2 + lx - len(label) * 3.3 - 3}' y='{(y1 + y2) / 2 + ly - 11}' width='{len(label) * 6.6 + 6}' height='15' fill='white' opacity='0.9'/>"
              f"<text x='{(x1 + x2) / 2 + lx}' y='{(y1 + y2) / 2 + ly}' text-anchor='middle' font-size='11' fill='#334155'>{esc(label)}</text>")
    return s


# ------------------------------------------------------------------ 1. architecture
def architecture():
    b = ""
    b += box(40, 70, 190, 70, "Browser", ["Dispatcher · Driver · Warehouse", "Customer · Fleet admin"], "#f8fafc", "#64748b")
    b += box(300, 70, 230, 70, "Next.js web (:3000)", ["App Router · TypeScript · Tailwind", "TanStack Query · zod forms"], "#eff6ff", "#2563eb")
    b += box(600, 70, 270, 70, "Express API (:4000)", ["Primary business API · /api/v1", "JWT + RBAC + resource-level authz"], "#ecfdf5", "#059669")
    b += box(960, 40, 250, 70, "Tracking service (:8001)", ["FastAPI · GPS ingest · projection", "ETA · fleet report"], "#fff7ed", "#ea580c")
    b += box(960, 140, 250, 70, "Route service (:8002)", ["FastAPI · stateless optimiser", "NN + 2-opt, capacity, windows"], "#fff7ed", "#ea580c")
    b += box(600, 250, 270, 70, "Worker", ["notification jobs · retries · DLQ", "delay & silent-vehicle sweeps"], "#ecfdf5", "#059669")
    b += box(960, 290, 250, 90, "PostgreSQL (:5433 local)", ["system of record", "Express owns all tables except", "gps_events · latest_location · eta"], "#f1f5f9", "#0f172a")
    b += box(300, 250, 230, 70, "Redis (optional)", ["BullMQ in production; local dev", "uses the Postgres job queue"], "#fefce8", "#ca8a04")
    b += box(600, 390, 270, 90, "Integration adapters (MOCK)", ["maps/geocoding · email notifications", "shipping labels · timeouts, retries, 429"], "#faf5ff", "#9333ea")
    b += box(40, 250, 210, 70, "GPS simulator", ["synthetic drivers · chaos mode", "posts via the public API"], "#f8fafc", "#64748b")
    b += box(300, 390, 230, 70, "Carrier webhook (sim.)", ["HMAC-signed · replay window", "de-duplicated by event id"], "#faf5ff", "#9333ea")
    b += arrow(230, 105, 300, 105, "HTTPS") + arrow(530, 105, 600, 105, "REST + JSON")
    b += arrow(870, 90, 960, 75, "internal key") + arrow(870, 120, 960, 175, "internal key")
    b += arrow(740, 140, 740, 250, "jobs (outbox)", dashed=True)
    b += arrow(870, 130, 1020, 290, "SQL (tx, locks)", lx=-30, ly=30)
    b += "<path d='M1210 75 C1285 75, 1285 335, 1210 335' fill='none' stroke='#ea580c' stroke-width='1.6' marker-end='url(#a)'/>"
    b += "<text x='1290' y='205' font-size='11' fill='#9a3412' transform='rotate(90 1290 205)' text-anchor='middle'>gps_events · projection · eta (only owner)</text>"
    b += arrow(870, 285, 960, 330, "SQL")
    b += arrow(530, 285, 600, 285, "", dashed=True)
    b += arrow(740, 320, 740, 390, "send (retry)")
    b += arrow(250, 285, 600, 125, "driver API calls", dashed=True, lx=-60, ly=-5)
    b += arrow(530, 425, 600, 425, "", dashed=True)
    b += "<text x='40' y='560' font-size='12' fill='#475569'>Authorization is enforced ONLY in the Express API. The tracking and route services are internal (shared key) and never exposed publicly. Orange = Python/FastAPI, green = Node, purple = mocked third parties.</text>"
    return svg_wrap(1320, 590, b, "RouteSphere — system architecture")


# ------------------------------------------------------------------ 2. state machine
def statemachine():
    pos = {"created": (40, 90), "processing": (290, 90), "ready_for_dispatch": (540, 90), "assigned": (790, 90), "dispatched": (1040, 90),
           "returned": (290, 230), "delivery_failed": (540, 230), "delayed": (790, 230), "in_transit": (1040, 230),
           "cancelled": (290, 370), "delivered": (540, 370), "out_for_delivery": (790, 370), "arrived_at_stop": (1040, 370)}
    W, H = 170, 44
    trans = [("created", "processing", "wh/disp"), ("processing", "ready_for_dispatch", "wh/disp"), ("ready_for_dispatch", "assigned", "disp"), ("assigned", "dispatched", "disp"),
             ("dispatched", "in_transit", "driver"), ("in_transit", "arrived_at_stop", "driver"), ("in_transit", "out_for_delivery", "driver"), ("arrived_at_stop", "out_for_delivery", "driver"),
             ("arrived_at_stop", "delivered", "driver+POD"), ("out_for_delivery", "delivered", "driver+POD"), ("in_transit", "delayed", "system"), ("delayed", "in_transit", "driver/disp"),
             ("out_for_delivery", "delivery_failed", "driver"), ("arrived_at_stop", "delivery_failed", "driver"), ("delivery_failed", "returned", "disp"), ("delivery_failed", "ready_for_dispatch", "disp"),
             ("created", "cancelled", "disp"), ("assigned", "ready_for_dispatch", "unassign")]
    term = {"delivered": "#bbf7d0", "cancelled": "#e2e8f0", "returned": "#e9d5ff", "delivery_failed": "#fecaca", "delayed": "#fed7aa"}
    b = ""
    for a, c, lab in trans:
        (x1, y1), (x2, y2) = pos[a], pos[c]
        if (a, c) == ("arrived_at_stop", "delivered"):   # long same-row edge: curve under the row instead of through out_for_delivery
            b += f"<path d='M{x1 + W / 2} {y1 + H} C{x1 + W / 2} {y1 + H + 70}, {x2 + W / 2} {y2 + H + 70}, {x2 + W / 2} {y2 + H + 4}' fill='none' stroke='#475569' stroke-width='1.6' marker-end='url(#a)'/>"
            b += f"<text x='{(x1 + x2) / 2 + W / 2}' y='{y1 + H + 62}' text-anchor='middle' font-size='11' fill='#334155'>driver + proof of delivery</text>"
            continue
        cx1, cy1, cx2, cy2 = x1 + W / 2, y1 + H / 2, x2 + W / 2, y2 + H / 2
        ang = math.atan2(cy2 - cy1, cx2 - cx1)

        def edge(cx, cy, ang):
            t = min(abs((W / 2 + 4) / math.cos(ang)) if abs(math.cos(ang)) > 1e-6 else 1e9, abs((H / 2 + 4) / math.sin(ang)) if abs(math.sin(ang)) > 1e-6 else 1e9)
            return cx + t * math.cos(ang), cy + t * math.sin(ang)
        sx, sy = edge(cx1, cy1, ang)
        ex, ey = edge(cx2, cy2, ang + math.pi)
        off = 8 if (c, a) in [(t[0], t[1]) for t in trans] else 0
        nx, ny = -math.sin(ang) * off, math.cos(ang) * off
        b += arrow(sx + nx, sy + ny, ex + nx, ey + ny, lab, lx=nx * 1.5, ly=ny * 1.5 - 4)
    for k, (x, y) in pos.items():
        b += f"<rect x='{x}' y='{y}' width='{W}' height='{H}' rx='22' fill='{term.get(k, '#dbeafe')}' stroke='#1e40af' stroke-width='1.5'/><text x='{x + W / 2}' y='{y + 27}' text-anchor='middle' font-size='13' font-weight='600' fill='#0f172a'>{k}</text>"
    b += "<text x='40' y='490' font-size='12' fill='#475569'>Enforced server-side by apps/api/src/lib/stateMachine.ts inside a row-locked transaction; every change writes shipment_status_history + audit_logs + an outbox notification. Same eventRef = no-op (idempotent).</text>"
    b += "<text x='40' y='508' font-size='12' fill='#475569'>Customers can never trigger a transition. &quot;delivered&quot; is only reachable through the proof-of-delivery endpoint. Labels show who may perform the transition.</text>"
    return svg_wrap(1280, 520, b, "Shipment lifecycle — state machine")


# ------------------------------------------------------------------ 3. GPS data flow (capstone)
def gpsflow():
    b = ""
    steps = [("Driver app / device", ["POST /tracking/events", "{eventId, lat, lng, recordedAt}"], "#f8fafc", "#64748b"),
             ("Express API", ["authn + role=driver", "vehicle = THEIR active assignment", "zod validation"], "#ecfdf5", "#059669"),
             ("Tracking service", ["reject: future time, (0,0),", "outside SERVICE_AREA, >200 km/h", "advisory lock per vehicle"], "#fff7ed", "#ea580c"),
             ("gps_events (append-only)", ["UNIQUE(vehicle_id, event_id)", "duplicate => 200 'duplicate'", "ordered by device recorded_at"], "#f1f5f9", "#0f172a"),
             ("vehicle_latest_location", ["UPSERT ... WHERE existing.recorded_at <", "new.recorded_at  (forward-only)", "late event: kept in history only"], "#f1f5f9", "#0f172a")]
    x = 30
    for t, ls, f, s in steps:
        b += box(x, 70, 230, 90, t, ls, f, s, 13)
        x += 270
    for i in range(4):
        b += arrow(30 + 230 + i * 270, 115, 30 + 270 + i * 270, 115)
    b += box(30, 230, 380, 100, "Reads (all authorised in Express)", ["dispatcher/fleet: latest map, raw history, report", "customer: latest point ONLY, ONLY while live, no speed", "driver: own assigned shipments", "never exposed: raw history to customers/drivers/warehouse"], "#eff6ff", "#2563eb", 13)
    b += box(450, 230, 400, 100, "Derived behaviour", ["ETA = remaining km x1.3 / recent speed (no live traffic)", "confidence from fix age: high <2 min, medium <10, low", "worker: window passed OR ETA > window => delayed", "worker: no fix for 10 min on a live shipment => alert"], "#eff6ff", "#2563eb", 13)
    b += box(890, 230, 440, 100, "Capstone invariant (tested)", ["history preserves EVERY accepted event, once", "projection.recorded_at == max(history.recorded_at)", "holds under duplicates, shuffles & concurrency", "verified live, incl. on a restored backup"], "#f0fdf4", "#16a34a", 13)
    b += arrow(1100, 160, 1100, 230, "", marker="a")
    b += "<text x='30' y='370' font-size='12' fill='#475569'>Why device time, not arrival time: networks reorder and retry. Arrival order would let a delayed packet move the vehicle backwards. See DECISIONS.md D-05.</text>"
    return svg_wrap(1390, 400, b, "GPS ingestion & latest-position projection (capstone design)")


# ------------------------------------------------------------------ 4. ER from live DB
def psql(sql):
    out = subprocess.run([str(PSQL), "-h", "localhost", "-p", "5433", "-U", "routesphere", "-d", "routesphere", "-tAF", "|", "-c", sql], capture_output=True, text=True, check=True).stdout
    return [ln.split("|") for ln in out.strip().splitlines() if ln]


def er():
    cols = {}
    for t, c, dt, nn in psql("SELECT table_name,column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position"):
        cols.setdefault(t, []).append((c, dt, nn))
    pks = {(t, c) for t, c in psql("SELECT tc.table_name,k.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k USING (constraint_name,table_schema) WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema='public'")}
    fks = psql("SELECT tc.table_name,k.column_name,ccu.table_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k USING (constraint_name,table_schema) JOIN information_schema.constraint_column_usage ccu USING (constraint_name,table_schema) WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public'")
    fkset = {(t, c) for t, c, _ in fks}
    layout = [["users", "refresh_tokens", "drivers", "idempotency_keys", "system_flags", "schema_migrations"],
              ["warehouses", "vehicles", "vehicle_maintenance", "route_plans", "route_stops"],
              ["shipments", "shipment_items", "shipment_stops", "shipment_status_history", "assignments"],
              ["gps_events", "vehicle_latest_location", "eta_records", "proof_of_delivery", "shipping_labels"],
              ["notifications", "jobs", "webhook_events", "audit_logs"]]
    tracking_owned = {"gps_events", "vehicle_latest_location", "eta_records"}
    W, LH, PAD = 300, 15, 40
    pos = {}
    for ci, col in enumerate(layout):
        y = 60
        for t in col:
            n = min(len(cols[t]), 11)
            pos[t] = (PAD + ci * (W + 90), y, n)
            y += 34 + n * LH + 26
    maxy = max(p[1] + 34 + p[2] * LH for p in pos.values()) + 40
    b = ""
    for t, c, parent in fks:
        if t not in pos or parent not in pos or t == parent:
            continue
        x1, y1, n1 = pos[t]
        x2, y2, n2 = pos[parent]
        sx, sy = (x1 + W if x2 > x1 else x1), y1 + 17
        ex, ey = (x2 if x2 > x1 else x2 + W), y2 + 17
        if abs(x2 - x1) < 1:
            sx, ex = x1 + W, x2 + W
        b += f"<path d='M{sx} {sy} C{(sx + ex) / 2} {sy}, {(sx + ex) / 2} {ey}, {ex} {ey}' fill='none' stroke='#94a3b8' stroke-width='1.1' marker-end='url(#a)'/>"
    for t, (x, y, n) in pos.items():
        own = t in tracking_owned
        b += f"<rect x='{x}' y='{y}' width='{W}' height='{34 + n * LH}' rx='6' fill='{'#fff7ed' if own else '#ffffff'}' stroke='{'#ea580c' if own else '#334155'}' stroke-width='1.4'/>"
        b += f"<rect x='{x}' y='{y}' width='{W}' height='26' rx='6' fill='{'#fed7aa' if own else '#e2e8f0'}'/><text x='{x + 10}' y='{y + 18}' font-size='13' font-weight='700' fill='#0f172a'>{t}{'  (tracking-service)' if own else ''}</text>"
        for i, (c, dt, nn) in enumerate(cols[t][:11]):
            tag = "PK" if (t, c) in pks else ("FK" if (t, c) in fkset else "  ")
            col = "#b45309" if tag == "PK" else "#1d4ed8" if tag == "FK" else "#334155"
            b += f"<text x='{x + 10}' y='{y + 42 + i * LH}' font-size='11' fill='{col}' font-weight='{'700' if tag != '  ' else '400'}'>{tag} {esc(c)}</text><text x='{x + W - 8}' y='{y + 42 + i * LH}' text-anchor='end' font-size='10' fill='#94a3b8'>{esc(dt.replace('timestamp with time zone', 'timestamptz').replace('double precision', 'float8').replace('character varying', 'varchar'))}</text>"
        if len(cols[t]) > 11:
            b += f"<text x='{x + 10}' y='{y + 42 + 11 * LH}' font-size='10' fill='#94a3b8'>+{len(cols[t]) - 11} more columns</text>"
    b += f"<text x='40' y='{maxy}' font-size='12' fill='#475569'>Generated from the live schema ({len(cols)} tables, {len(fks)} foreign keys). PK = primary key, FK = foreign key. Orange tables are owned by the FastAPI tracking service; Express owns the rest. Key constraints: UNIQUE(vehicle_id,event_id), partial UNIQUE(shipment_id) WHERE assignment active, UNIQUE(shipment_id,event_ref).</text>"
    # mermaid source
    mm = ["erDiagram"]
    for t, c, parent in fks:
        mm.append(f"  {parent} ||--o{{ {t} : \"{c}\"")
    for t in cols:
        mm.append(f"  {t} {{")
        for c, dt, nn in cols[t][:12]:
            mm.append(f"    {dt.split()[0]} {c}{' PK' if (t, c) in pks else ' FK' if (t, c) in fkset else ''}")
        mm.append("  }")
    (ROOT / "database" / "diagrams" / "er-diagram.mmd").write_text("\n".join(mm), encoding="utf8")
    return svg_wrap(PAD + 5 * (W + 90), int(maxy) + 30, b, "RouteSphere — database ER diagram"), len(cols), len(fks)


(OUT / "architecture.svg").write_text(architecture(), encoding="utf8")
(OUT / "state-machine.svg").write_text(statemachine(), encoding="utf8")
(OUT / "gps-dataflow.svg").write_text(gpsflow(), encoding="utf8")
s, nt, nf = er()
(OUT / "er-diagram.svg").write_text(s, encoding="utf8")
(ROOT / "database" / "diagrams" / "er-diagram.svg").write_text(s, encoding="utf8")
print(f"diagrams written; ER: {nt} tables, {nf} FKs")
