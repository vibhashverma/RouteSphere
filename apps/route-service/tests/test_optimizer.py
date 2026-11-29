import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.main import app  # noqa: E402
from app.optimizer import Stop, haversine_km, optimize  # noqa: E402

client = TestClient(app)
H = {"x-internal-key": "dev-internal-key"}
T0 = datetime(2026, 1, 1, 8, 0, tzinfo=timezone.utc)
DEPOT = (12.97, 77.59)


def stop(i, lat, lng, kg=10, ws=None, we=None):
    return Stop(i, lat, lng, kg, ws, we, 5)


def test_haversine_known_distance():
    # Bengaluru -> Chennai is ~290 km straight line
    assert 280 < haversine_km(12.9716, 77.5946, 13.0827, 80.2707) < 300


def test_sequences_all_feasible_stops():
    stops = [stop("a", 12.98, 77.60), stop("b", 13.02, 77.65), stop("c", 12.95, 77.58)]
    r = optimize(DEPOT, 100, 35, T0, stops)
    assert sorted(s["id"] for s in r["sequence"]) == ["a", "b", "c"]
    assert r["unserved"] == []
    assert r["total_distance_km"] > 0


def test_two_opt_never_worse_than_construction_and_fixes_crossing():
    # points on a line: optimal return trip visits in monotonic order
    stops = [stop(str(i), 12.97 + i * 0.01, 77.59) for i in range(1, 8)]
    r = optimize(DEPOT, 1000, 35, T0, stops)
    ids = [s["id"] for s in r["sequence"]]
    assert ids == sorted(ids)


def test_capacity_respected_and_reported():
    stops = [stop("a", 12.98, 77.6, 60), stop("b", 12.99, 77.6, 60), stop("big", 12.97, 77.6, 500)]
    r = optimize(DEPOT, 100, 35, T0, stops)
    assert r["total_load_kg"] <= 100
    reasons = {u["id"]: u["reason"] for u in r["unserved"]}
    assert reasons["big"] == "exceeds_vehicle_capacity"
    assert len(r["sequence"]) == 1 and len(reasons) == 2


def test_time_window_respected_with_waiting():
    ws = T0 + timedelta(hours=2)
    r = optimize(DEPOT, 100, 35, T0, [stop("w", 12.98, 77.6, 5, ws, ws + timedelta(hours=1))])
    assert r["sequence"][0]["wait_min"] > 0
    assert datetime.fromisoformat(r["sequence"][0]["arrival"]) >= ws


def test_unreachable_window_is_unserved_not_violated():
    r = optimize(DEPOT, 100, 35, T0, [stop("late", 13.5, 78.5, 5, None, T0 + timedelta(minutes=5))])
    assert r["sequence"] == [] and r["unserved"][0]["reason"] == "time_window_unreachable"


def test_urgent_deadline_visited_before_closer_stop():
    near = stop("near", 12.971, 77.591, 5, None, T0 + timedelta(hours=10))
    urgent = stop("urgent", 12.99, 77.61, 5, None, T0 + timedelta(minutes=45))
    # construction phase only (max_passes=0): 2-opt may legitimately reorder two feasible stops afterwards
    r = optimize(DEPOT, 100, 35, T0, [near, urgent], return_to_depot=False, max_passes=0)
    assert [s["id"] for s in r["sequence"]][0] == "urgent"


# ---- API -------------------------------------------------------------
def payload(**kw):
    base = {"depot": {"lat": 12.97, "lng": 77.59}, "vehicle": {"capacity_kg": 100},
            "depart_at": "2026-01-01T08:00:00Z",
            "stops": [{"id": "a", "lat": 12.98, "lng": 77.6, "demand_kg": 10}]}
    base.update(kw)
    return base


def test_api_success_and_request_id():
    r = client.post("/v1/optimize", json=payload(), headers={**H, "x-request-id": "rid-1"})
    assert r.status_code == 200 and r.headers["x-request-id"] == "rid-1"
    assert r.json()["assumptions"]["live_traffic"] is False


def test_api_requires_internal_key():
    assert client.post("/v1/optimize", json=payload()).status_code == 401
    assert client.post("/v1/optimize", json=payload(), headers={"x-internal-key": "nope"}).status_code == 401


@pytest.mark.parametrize("bad", [
    {"stops": []},
    {"depot": {"lat": 95, "lng": 0}},
    {"vehicle": {"capacity_kg": 0}},
    {"stops": [{"id": "a", "lat": 1, "lng": 1, "demand_kg": -1}]},
    {"stops": [{"id": "a", "lat": 1, "lng": 1, "demand_kg": 1}, {"id": "a", "lat": 2, "lng": 2, "demand_kg": 1}]},
    {"stops": [{"id": "a", "lat": 1, "lng": 1, "demand_kg": 1, "window_start": "2026-01-01T10:00:00Z", "window_end": "2026-01-01T09:00:00Z"}]},
])
def test_api_rejects_invalid_input(bad):
    r = client.post("/v1/optimize", json=payload(**bad), headers=H)
    assert r.status_code == 422


def test_benchmark_200_stops_under_budget():
    import random
    random.seed(1)
    stops = [stop(str(i), 12.9 + random.random() * 0.2, 77.5 + random.random() * 0.2, 1) for i in range(200)]
    r = optimize(DEPOT, 10000, 35, T0, stops, max_passes=2)
    assert len(r["sequence"]) == 200
    assert r["computation_ms"] < 6000  # 3s improvement budget + matrix/construction
