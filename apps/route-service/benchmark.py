"""Benchmark: nearest-neighbour only vs NN + 2-opt on random synthetic stops (fixed seed)."""
import random
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from app.optimizer import Stop, optimize  # noqa: E402

T0 = datetime(2026, 1, 1, 8, tzinfo=timezone.utc)
print(f"{'n':>5} {'nn_km':>9} {'2opt_km':>9} {'gain%':>7} {'ms(2opt)':>10}")
for n in (10, 25, 50, 100):
    random.seed(n)
    stops = [Stop(str(i), 12.9 + random.random() * 0.2, 77.5 + random.random() * 0.2, 1, None, None, 5) for i in range(n)]
    nn = optimize((12.97, 77.59), 10000, 35, T0, stops, max_passes=0)
    two = optimize((12.97, 77.59), 10000, 35, T0, stops, max_passes=20)
    gain = (nn["total_distance_km"] - two["total_distance_km"]) / nn["total_distance_km"] * 100
    print(f"{n:>5} {nn['total_distance_km']:>9} {two['total_distance_km']:>9} {gain:>7.1f} {two['computation_ms']:>10}")
