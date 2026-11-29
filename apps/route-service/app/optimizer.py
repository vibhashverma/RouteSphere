"""Route sequencing for ONE vehicle starting (and optionally ending) at a depot.

Algorithm (heuristic, NOT an optimal VRP solver):
  1. Construction: time-window-aware nearest-neighbour. At each step choose the feasible stop with the
     lowest score = travel + wait + 0.1 * slack-to-deadline, so urgent stops are favoured over merely close ones.
  2. Improvement: 2-opt (segment reversal), accepted only if the route stays feasible (time windows are
     re-simulated; capacity is order independent) and total distance strictly drops. A wall-clock budget
     (time_budget_s) bounds the improvement phase; hitting it is reported in `warnings`.
Complexity: construction O(n^2). 2-opt: O(n^2) candidate moves per pass, each checked in O(n) => O(n^3) per
pass worst case; capped by max_passes and time_budget_s. Practical for <= ~200 stops.
Distances: haversine * road_factor (1.3), time = distance / avg_speed. NO live traffic.
Limitations: single vehicle; capacity is one scalar (weight); no multi-trip/pickup-delivery pairing; time
windows are HARD constraints, so stops that cannot be served inside their window are returned as `unserved`
with a reason rather than violating the window; result is not guaranteed optimal.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass
from datetime import datetime, timedelta

ROAD_FACTOR = 1.3
EARTH_KM = 6371.0088


def haversine_km(a_lat: float, a_lng: float, b_lat: float, b_lng: float) -> float:
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dphi = p2 - p1
    dl = math.radians(b_lng - a_lng)
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(h)))


@dataclass
class Stop:
    id: str
    lat: float
    lng: float
    demand_kg: float
    window_start: datetime | None
    window_end: datetime | None
    service_min: float


def optimize(depot, capacity_kg, speed_kph, depart_at: datetime, stops: list[Stop],
             return_to_depot=True, max_passes=20, time_budget_s=3.0):
    t0 = time.perf_counter()
    warnings: list[str] = []
    n = len(stops)
    # node 0 = depot, nodes 1..n = stops. Times are float minutes since depart_at.
    pts = [(depot[0], depot[1])] + [(s.lat, s.lng) for s in stops]
    km = [[0.0] * (n + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        for j in range(i + 1, n + 1):
            d = haversine_km(*pts[i], *pts[j]) * ROAD_FACTOR
            km[i][j] = km[j][i] = d
    mpk = 60.0 / speed_kph  # minutes per km

    def rel(d):
        return None if d is None else (d - depart_at).total_seconds() / 60.0

    ws = [None] + [rel(s.window_start) for s in stops]
    we = [None] + [rel(s.window_end) for s in stops]
    svc = [0.0] + [s.service_min for s in stops]
    dem = [0.0] + [s.demand_kg for s in stops]
    has_windows = any(w is not None for w in ws[1:] + we[1:])

    def run(order):  # order: list of node ids -> (dist, end_min, legs) or None if infeasible
        t, pos, dist, legs = 0.0, 0, 0.0, []
        for k in order:
            d = km[pos][k]
            arr = t + d * mpk
            wait = 0.0
            if ws[k] is not None and arr < ws[k]:
                wait = ws[k] - arr
                arr = ws[k]
            if we[k] is not None and arr > we[k] + 1e-9:
                return None
            dep = arr + svc[k]
            legs.append((k, d, arr, dep, wait))
            dist += d
            t, pos = dep, k
        if return_to_depot and order:
            d = km[pos][0]
            dist += d
            t += d * mpk
        return dist, t, legs

    unserved: list[dict] = []
    candidates: list[int] = []
    for k in range(1, n + 1):
        if dem[k] > capacity_kg:
            unserved.append({"id": stops[k - 1].id, "reason": "exceeds_vehicle_capacity"})
        elif run([k]) is None:
            unserved.append({"id": stops[k - 1].id, "reason": "time_window_unreachable"})
        else:
            candidates.append(k)

    # --- construction
    order: list[int] = []
    remaining = list(candidates)
    load, t, pos = 0.0, 0.0, 0
    while remaining:
        best, best_score, best_arr = None, math.inf, 0.0
        for k in remaining:
            if load + dem[k] > capacity_kg:
                continue
            arr = t + km[pos][k] * mpk
            wait = 0.0
            if ws[k] is not None and arr < ws[k]:
                wait = ws[k] - arr
                arr = ws[k]
            if we[k] is not None and arr > we[k]:
                continue
            slack = (we[k] - arr) if we[k] is not None else 1e4
            score = km[pos][k] * mpk + wait + 0.1 * slack
            if score < best_score:
                best, best_score, best_arr = k, score, arr
        if best is None:
            break
        order.append(best)
        remaining.remove(best)
        load += dem[best]
        t, pos = best_arr + svc[best], best
    for k in remaining:
        reason = "capacity_exhausted" if load + dem[k] > capacity_kg else "time_window_unreachable_in_sequence"
        unserved.append({"id": stops[k - 1].id, "reason": reason})

    # --- 2-opt
    cur = run(order) if order else (0.0, 0.0, [])
    if order and cur and len(order) > 2:
        deadline = t0 + time_budget_s
        out_of_time = False
        for _ in range(max_passes):
            improved = False
            for i in range(len(order) - 1):
                for j in range(i + 1, len(order)):
                    if time.perf_counter() > deadline:
                        out_of_time = True
                        break
                    cand = order[:i] + order[i:j + 1][::-1] + order[j + 1:]
                    r = run(cand)
                    if r and r[0] + 1e-9 < cur[0]:
                        order, cur, improved = cand, r, True
                if out_of_time:
                    break
            if out_of_time or not improved:
                break
        if out_of_time:
            warnings.append(f"improvement phase stopped at the {time_budget_s}s time budget; route may be sub-optimal")
    if order and cur is None:
        warnings.append("internal: constructed order failed re-simulation")
        cur = (0.0, 0.0, [])

    dist, end_min, legs = cur
    sequence = [{
        "id": stops[k - 1].id, "lat": stops[k - 1].lat, "lng": stops[k - 1].lng,
        "arrival": (depart_at + timedelta(minutes=a)).isoformat(),
        "departure": (depart_at + timedelta(minutes=dp)).isoformat(),
        "wait_min": round(w, 1), "distance_from_prev_km": round(d, 2),
    } for k, d, a, dp, w in legs]
    if unserved:
        warnings.append(f"{len(unserved)} stop(s) could not be served within constraints")
    return {
        "sequence": sequence,
        "unserved": unserved,
        "total_distance_km": round(dist, 2),
        "total_duration_min": round(end_min, 1),
        "total_load_kg": round(sum(dem[k] for k in order), 2),
        "algorithm": "time-window nearest-neighbour + 2-opt (heuristic, single vehicle)",
        "assumptions": {"road_factor": ROAD_FACTOR, "avg_speed_kph": speed_kph, "live_traffic": False, "return_to_depot": return_to_depot, "has_time_windows": has_windows},
        "warnings": warnings,
        "computation_ms": round((time.perf_counter() - t0) * 1000, 2),
    }
