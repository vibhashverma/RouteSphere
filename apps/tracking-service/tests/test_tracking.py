import random
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from conftest import H

BASE = datetime.now(UTC) - timedelta(hours=1)


def ev(vehicle, i, minutes, lat=12.97, lng=77.59, **kw):
    lat = lat + i * 0.001  # ~110 m per step: plausible at 1 event / minute
    return {"event_id": f"e{i}", "vehicle_id": vehicle, "lat": lat, "lng": lng, "speed_kph": 30,
            "recorded_at": (BASE + timedelta(minutes=minutes)).isoformat(), "source": "simulator", **kw}


def post(client, body):
    return client.post("/v1/events", json=body, headers=H)


def latest(client, vehicle):
    return client.get(f"/v1/latest/{vehicle}", headers=H).json()


def test_accept_and_project(client, vehicle):
    r = post(client, ev(vehicle, 1, 1))
    assert r.status_code == 200 and r.json()["status"] == "accepted" and r.json()["projection_updated"]
    assert latest(client, vehicle)["lat"] == pytest.approx(12.971)


def test_duplicate_event_is_noop(client, vehicle):
    post(client, ev(vehicle, 1, 1))
    r = post(client, ev(vehicle, 1, 1))
    assert r.json()["status"] == "duplicate"
    h = client.get(f"/v1/history?vehicle_id={vehicle}", headers=H).json()["items"]
    assert len(h) == 1


def test_duplicate_with_different_payload_does_not_overwrite(client, vehicle):
    post(client, ev(vehicle, 1, 1))
    changed = ev(vehicle, 1, 1)
    changed["lat"] = 12.5
    assert post(client, changed).json()["status"] == "duplicate"
    assert latest(client, vehicle)["lat"] == pytest.approx(12.971)


def test_out_of_order_does_not_regress_latest(client, vehicle):
    post(client, ev(vehicle, 5, 5))
    r = post(client, ev(vehicle, 2, 2))          # late: older device time arrives after newer
    assert r.json()["status"] == "accepted" and r.json()["projection_updated"] is False and r.json()["late"] is True
    assert latest(client, vehicle)["lat"] == pytest.approx(12.975)
    assert len(client.get(f"/v1/history?vehicle_id={vehicle}", headers=H).json()["items"]) == 2  # history preserved


def test_history_is_ordered_by_device_time_not_arrival(client, vehicle):
    for i in (3, 1, 2):
        post(client, ev(vehicle, i, i))
    ids = [x["event_id"] for x in client.get(f"/v1/history?vehicle_id={vehicle}", headers=H).json()["items"]]
    assert ids == ["e1", "e2", "e3"]


def test_shuffled_arrival_converges_to_newest(client, vehicle):
    events = [ev(vehicle, i, i) for i in range(1, 21)]
    random.Random(7).shuffle(events)
    for e in events:
        post(client, e)
    assert latest(client, vehicle)["lat"] == pytest.approx(12.97 + 20 * 0.001)


def test_concurrent_duplicates_only_one_stored(client, vehicle):
    with ThreadPoolExecutor(10) as ex:
        res = list(ex.map(lambda _: post(client, ev(vehicle, 1, 1)).json()["status"], range(10)))
    assert res.count("accepted") == 1 and res.count("duplicate") == 9


def test_concurrent_out_of_order_projection_is_max(client, vehicle):
    events = [ev(vehicle, i, i) for i in range(1, 31)]
    random.Random(3).shuffle(events)
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(lambda e: post(client, e), events))
    assert latest(client, vehicle)["lat"] == pytest.approx(12.97 + 30 * 0.001)
    assert len(client.get(f"/v1/history?vehicle_id={vehicle}", headers=H).json()["items"]) == 30


@pytest.mark.parametrize("lat,lng", [(91, 0), (-91, 10), (10, 181), (10, -181)])
def test_out_of_range_coordinates_rejected(client, vehicle, lat, lng):
    assert post(client, ev(vehicle, 1, 1, lat=lat - 0.001, lng=lng)).status_code == 422


def test_null_island_and_nan_rejected(client, vehicle):
    b = ev(vehicle, 0, 1)
    b.update(lat=0.0, lng=0.0)
    r = post(client, b)
    assert r.status_code == 422 and r.json()["detail"]["code"] == "null_island"
    bad = ev(vehicle, 1, 1)
    assert client.post("/v1/events", content=str(bad).replace("'", '"').replace("12.971", "NaN"), headers={**H, "content-type": "application/json"}).status_code == 422


def test_future_timestamp_rejected(client, vehicle):
    b = ev(vehicle, 1, 0)
    b["recorded_at"] = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
    r = post(client, b)
    assert r.status_code == 422 and r.json()["detail"]["code"] == "future_timestamp"


def test_naive_timestamp_rejected(client, vehicle):
    b = ev(vehicle, 1, 1)
    b["recorded_at"] = "2026-01-01T10:00:00"
    assert post(client, b).status_code == 422


def test_teleport_rejected_and_not_stored(client, vehicle):
    post(client, ev(vehicle, 1, 1))
    far = ev(vehicle, 2, 2, lat=20.0, lng=80.0)       # ~1000 km in 1 minute
    r = post(client, far)
    assert r.status_code == 422 and r.json()["detail"]["code"] == "implausible_jump"
    assert len(client.get(f"/v1/history?vehicle_id={vehicle}", headers=H).json()["items"]) == 1
    assert latest(client, vehicle)["lat"] == pytest.approx(12.971)


def test_unknown_vehicle_404(client, vehicle):
    b = ev("00000000-0000-4000-8000-000000000000", 1, 1)
    assert post(client, b).status_code == 404


def test_requires_internal_key(client, vehicle):
    assert client.post("/v1/events", json=ev(vehicle, 1, 1)).status_code == 401
    assert client.get("/v1/latest").status_code == 401


def test_no_location_is_404(client, vehicle):
    assert client.get(f"/v1/latest/{vehicle}", headers=H).status_code == 404


def test_eta_basic_and_late_flag(client, vehicle):
    now = datetime.now(UTC)
    post(client, {**ev(vehicle, 1, 0), "recorded_at": now.isoformat()})
    stop = {"lat": 12.97 + 0.09, "lng": 77.59}   # ~10 km north
    body = {"shipment_id": "11111111-1111-4111-8111-111111111111", "vehicle_id": vehicle, "stops": [stop]}
    r = client.post("/v1/eta", json={**body, "window_end": (now + timedelta(hours=3)).isoformat()}, headers=H).json()
    assert 9 < r["remaining_km"] < 20 and r["confidence"] == "high" and r["late"] is False
    r2 = client.post("/v1/eta", json={**body, "window_end": (now + timedelta(minutes=1)).isoformat()}, headers=H).json()
    assert r2["late"] is True


def test_eta_stale_fix_lowers_confidence(client, vehicle):
    post(client, ev(vehicle, 1, 0))  # 1 hour old
    r = client.post("/v1/eta", json={"shipment_id": "11111111-1111-4111-8111-111111111111", "vehicle_id": vehicle, "stops": [{"lat": 13.0, "lng": 77.6}]}, headers=H).json()
    assert r["confidence"] == "low"


def test_eta_without_location_404(client, vehicle):
    r = client.post("/v1/eta", json={"shipment_id": "11111111-1111-4111-8111-111111111111", "vehicle_id": vehicle, "stops": [{"lat": 13, "lng": 77}]}, headers=H)
    assert r.status_code == 404


def test_fleet_report(client, vehicle):
    post(client, {**ev(vehicle, 1, 0), "recorded_at": datetime.now(UTC).isoformat()})
    r = client.get("/v1/reports/fleet", headers=H).json()
    assert r["vehicles_reporting"] >= 1 and r["live"] >= 1 and r["events_total"] >= 1


def test_benchmark_ingest_throughput(client, vehicle):
    import time
    t = time.perf_counter()
    n = 100
    for i in range(1, n + 1):
        assert post(client, ev(vehicle, i, i * 0.4)).status_code == 200
    per = (time.perf_counter() - t) / n * 1000
    print(f"ingest: {per:.1f} ms/event ({1000 / per:.0f} events/s, sequential)")
    assert per < 200


# ---- INCIDENT 1 regression: swapped lat/lng on a vehicle's FIRST fix (no neighbour for the jump check) ----
def test_regression_incident1_swapped_first_fix_rejected(client, vehicle, monkeypatch):
    monkeypatch.setenv("SERVICE_AREA", "6.0,68.0,36.0,98.0")
    swapped = ev(vehicle, 1, 1, lat=77.59 - 0.001, lng=12.97)   # valid ranges, wrong hemisphere/region
    r = post(client, swapped)
    assert r.status_code == 422 and r.json()["detail"]["code"] == "outside_service_area"
    assert client.get(f"/v1/latest/{vehicle}", headers=H).status_code == 404       # nothing stored, no projection
    assert post(client, ev(vehicle, 2, 2)).status_code == 200                      # correct data still accepted


def test_service_area_disabled_by_default(client, vehicle, monkeypatch):
    monkeypatch.delenv("SERVICE_AREA", raising=False)
    assert post(client, ev(vehicle, 1, 1, lat=60.0, lng=10.0)).status_code == 200
