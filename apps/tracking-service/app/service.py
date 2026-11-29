"""Tracking domain logic: ingestion, latest-position projection, ETA, fleet report.

CAPSTONE DESIGN (GPS may arrive late, out of order, or more than once):
  * gps_events is an append-only history, keyed UNIQUE(vehicle_id, event_id)  -> duplicates are no-ops.
  * Ordering key is the DEVICE timestamp (recorded_at), never arrival time.
  * vehicle_latest_location is a projection that only moves FORWARD in recorded_at. The comparison lives in the
    UPSERT's WHERE clause (atomic in SQL), so concurrent/late events cannot regress it.
  * Ingestion for one vehicle is serialised with a transaction-scoped advisory lock so the neighbour
    plausibility check and the insert see a consistent history.
  * Implausible events (future timestamps, 0,0, impossible speed relative to the neighbouring fixes) are
    REJECTED and not stored; the reason is returned to the caller.
"""
from __future__ import annotations

import math
import os
import statistics
from datetime import UTC, datetime, timedelta

from .db import conn
from .geo import ROAD_FACTOR, haversine_km

MAX_FUTURE = timedelta(minutes=5)
MAX_SPEED_KPH = 200.0     # implied speed between two fixes above this is physically implausible for road vehicles
STALE_AFTER_S = 600


class Rejected(Exception):
    def __init__(self, code: str, message: str, status: int = 422):
        self.code, self.message, self.status = code, message, status


def service_area() -> tuple[float, float, float, float] | None:
    """Optional operating-region bounding box "min_lat,min_lng,max_lat,max_lng" (env SERVICE_AREA).
    Added after INCIDENT 1: a lat/lng-swapped FIRST fix has no neighbour for the jump check, so it needs an absolute sanity bound."""
    raw = os.environ.get("SERVICE_AREA", "").strip()
    if not raw:
        return None
    a, b, c, d = (float(x) for x in raw.split(","))
    return a, b, c, d


def _now() -> datetime:
    return datetime.now(UTC)


def _implied_kph(a_lat, a_lng, a_t, b_lat, b_lng, b_t):
    km = haversine_km(a_lat, a_lng, b_lat, b_lng)
    dt_h = abs((b_t - a_t).total_seconds()) / 3600
    if dt_h < 1 / 3600:  # < 1 second apart
        return math.inf if km > 0.05 else 0.0
    return km / dt_h


def ingest(e: dict) -> dict:
    rec: datetime = e["recorded_at"]
    if rec > _now() + MAX_FUTURE:
        raise Rejected("future_timestamp", "recorded_at is in the future")
    if e["lat"] == 0 and e["lng"] == 0:
        raise Rejected("null_island", "coordinates (0,0) are not a valid vehicle position")

    area = service_area()
    if area and not (area[0] <= e["lat"] <= area[2] and area[1] <= e["lng"] <= area[3]):
        raise Rejected("outside_service_area", "position is outside the configured operating region (check for swapped latitude/longitude)")

    with conn() as c:
        cur = c.cursor()
        cur.execute("SELECT 1 FROM vehicles WHERE id=%s", (e["vehicle_id"],))
        if not cur.fetchone():
            raise Rejected("vehicle_not_found", "unknown vehicle", 404)
        # serialise ingestion per vehicle
        cur.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (str(e["vehicle_id"]),))

        cur.execute("SELECT id FROM gps_events WHERE vehicle_id=%s AND event_id=%s", (e["vehicle_id"], e["event_id"]))
        if cur.fetchone():
            return {"status": "duplicate", "event_id": e["event_id"], "projection_updated": False}

        # neighbour plausibility (works for out-of-order arrivals too)
        cur.execute("SELECT lat,lng,recorded_at FROM gps_events WHERE vehicle_id=%s AND recorded_at<=%s ORDER BY recorded_at DESC LIMIT 1", (e["vehicle_id"], rec))
        before = cur.fetchone()
        cur.execute("SELECT lat,lng,recorded_at FROM gps_events WHERE vehicle_id=%s AND recorded_at>%s ORDER BY recorded_at ASC LIMIT 1", (e["vehicle_id"], rec))
        after = cur.fetchone()
        for n in (before, after):
            if n and _implied_kph(n["lat"], n["lng"], n["recorded_at"], e["lat"], e["lng"], rec) > MAX_SPEED_KPH:
                raise Rejected("implausible_jump", f"movement implies speed > {int(MAX_SPEED_KPH)} km/h versus neighbouring fixes")

        cur.execute(
            """INSERT INTO gps_events(vehicle_id,event_id,driver_id,shipment_id,lat,lng,speed_kph,recorded_at,source)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
            (e["vehicle_id"], e["event_id"], e.get("driver_id"), e.get("shipment_id"), e["lat"], e["lng"], e.get("speed_kph"), rec, e.get("source", "device")),
        )
        pk = cur.fetchone()["id"]
        # Forward-only projection: a late/old event can never overwrite a newer fix.
        cur.execute(
            """INSERT INTO vehicle_latest_location(vehicle_id,lat,lng,speed_kph,recorded_at,gps_event_pk)
               VALUES (%s,%s,%s,%s,%s,%s)
               ON CONFLICT (vehicle_id) DO UPDATE SET lat=EXCLUDED.lat, lng=EXCLUDED.lng, speed_kph=EXCLUDED.speed_kph,
                    recorded_at=EXCLUDED.recorded_at, gps_event_pk=EXCLUDED.gps_event_pk, updated_at=now()
               WHERE vehicle_latest_location.recorded_at < EXCLUDED.recorded_at
               RETURNING vehicle_id""",
            (e["vehicle_id"], e["lat"], e["lng"], e.get("speed_kph"), rec, pk),
        )
        updated = cur.fetchone() is not None
        return {"status": "accepted", "event_id": e["event_id"], "projection_updated": updated, "late": not updated}


def _latest_dto(r: dict) -> dict:
    age = (_now() - r["recorded_at"]).total_seconds()
    return {"vehicle_id": str(r["vehicle_id"]), "lat": r["lat"], "lng": r["lng"], "speed_kph": r["speed_kph"],
            "recorded_at": r["recorded_at"].isoformat(), "age_sec": int(age), "stale": age > STALE_AFTER_S}


def latest_all() -> list[dict]:
    with conn() as c:
        return [_latest_dto(r) for r in c.execute("SELECT * FROM vehicle_latest_location ORDER BY vehicle_id").fetchall()]


def latest_one(vehicle_id: str) -> dict | None:
    with conn() as c:
        r = c.execute("SELECT * FROM vehicle_latest_location WHERE vehicle_id=%s", (vehicle_id,)).fetchone()
        return _latest_dto(r) if r else None


def history(vehicle_id: str | None, shipment_id: str | None, limit: int) -> list[dict]:
    col, val = ("vehicle_id", vehicle_id) if vehicle_id else ("shipment_id", shipment_id)
    with conn() as c:
        rows = c.execute(
            f"SELECT event_id,vehicle_id,shipment_id,lat,lng,speed_kph,recorded_at,received_at,source FROM gps_events WHERE {col}=%s ORDER BY recorded_at DESC, id DESC LIMIT %s",
            (val, limit),
        ).fetchall()
    rows.reverse()
    return [{**r, "vehicle_id": str(r["vehicle_id"]), "shipment_id": str(r["shipment_id"]) if r["shipment_id"] else None,
             "recorded_at": r["recorded_at"].isoformat(), "received_at": r["received_at"].isoformat()} for r in rows]


def eta(shipment_id: str, vehicle_id: str, stops: list[dict], window_end: datetime | None) -> dict:
    with conn() as c:
        cur = c.cursor()
        cur.execute("SELECT * FROM vehicle_latest_location WHERE vehicle_id=%s", (vehicle_id,))
        loc = cur.fetchone()
        if not loc:
            raise Rejected("no_location", "no GPS fix for vehicle yet", 404)
        cur.execute("SELECT speed_kph FROM gps_events WHERE vehicle_id=%s AND speed_kph>5 ORDER BY recorded_at DESC LIMIT 10", (vehicle_id,))
        speeds = [r["speed_kph"] for r in cur.fetchall()]
        speed = min(60.0, max(15.0, statistics.median(speeds))) if speeds else 35.0
        km, pos = 0.0, (loc["lat"], loc["lng"])
        for s in stops:
            km += haversine_km(pos[0], pos[1], s["lat"], s["lng"]) * ROAD_FACTOR
            pos = (s["lat"], s["lng"])
        dwell_min = 5 * len(stops)
        now = _now()
        eta_t = now + timedelta(hours=km / speed, minutes=dwell_min)
        age = (now - loc["recorded_at"]).total_seconds()
        confidence = "high" if age <= 120 else "medium" if age <= 600 else "low"
        basis = (f"straight-line distance x{ROAD_FACTOR} road factor at {speed:.0f} km/h (median of recent speeds, clamped 15-60) "
                 f"+ {dwell_min} min dwell; no live traffic data")
        cur.execute("INSERT INTO eta_records(shipment_id,vehicle_id,eta,remaining_km,confidence,basis) VALUES (%s,%s,%s,%s,%s,%s)",
                    (shipment_id, vehicle_id, eta_t, km, confidence, basis))
    late = bool(window_end and eta_t > window_end)
    return {"shipment_id": shipment_id, "vehicle_id": vehicle_id, "eta": eta_t.isoformat(), "remaining_km": round(km, 2),
            "assumed_speed_kph": round(speed, 1), "confidence": confidence, "basis": basis, "late": late,
            "position_age_sec": int(age)}


def fleet_report() -> dict:
    with conn() as c:
        cur = c.cursor()
        cur.execute(
            """SELECT count(*)::int AS vehicles_reporting,
                      count(*) FILTER (WHERE recorded_at > now() - interval '10 minutes')::int AS live,
                      count(*) FILTER (WHERE recorded_at <= now() - interval '10 minutes')::int AS stale,
                      count(*) FILTER (WHERE speed_kph > 5 AND recorded_at > now() - interval '10 minutes')::int AS moving,
                      COALESCE(avg(speed_kph) FILTER (WHERE recorded_at > now() - interval '10 minutes'),0)::float AS avg_speed_kph
               FROM vehicle_latest_location""")
        r = cur.fetchone()
        cur.execute("SELECT count(*)::int AS n FROM gps_events WHERE received_at > now() - interval '1 hour'")
        r["events_last_hour"] = cur.fetchone()["n"]
        cur.execute("SELECT count(*)::int AS n FROM gps_events")
        r["events_total"] = cur.fetchone()["n"]
        r["avg_speed_kph"] = round(r["avg_speed_kph"], 1)
        return r
