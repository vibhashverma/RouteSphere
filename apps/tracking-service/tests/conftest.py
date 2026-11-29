import os
import sys
import uuid
from pathlib import Path

os.environ["TRACKING_TEST"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import conn  # noqa: E402
from app.main import app  # noqa: E402

H = {"x-internal-key": "dev-internal-key"}


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture()
def vehicle():
    """A fresh vehicle row; tracking tables are cleaned around each test."""
    vid = str(uuid.uuid4())
    with conn() as c:
        c.execute("DELETE FROM eta_records")
        c.execute("DELETE FROM vehicle_latest_location")
        c.execute("DELETE FROM gps_events")
        c.execute("INSERT INTO vehicles(id,plate,type,capacity_kg) VALUES (%s,%s,'van',500)", (vid, "T" + vid[:8]))
    yield vid
    with conn() as c:
        c.execute("DELETE FROM eta_records")
        c.execute("DELETE FROM vehicle_latest_location WHERE vehicle_id=%s", (vid,))
        c.execute("DELETE FROM gps_events WHERE vehicle_id=%s", (vid,))
        c.execute("DELETE FROM vehicles WHERE id=%s", (vid,))
