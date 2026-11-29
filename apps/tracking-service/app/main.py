from __future__ import annotations

import json
import logging
import os
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel, Field, model_validator

from . import service
from .db import close_pool, conn

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("tracking-service")
METRICS = {"events_accepted": 0, "events_duplicate": 0, "events_rejected": 0, "events_late": 0}


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    close_pool()  # graceful shutdown


app = FastAPI(title="RouteSphere Tracking Service", version="1.0.0", lifespan=lifespan,
              description="GPS ingestion, latest-position projection, ETA and fleet reporting. Internal service: authorisation is enforced by the Express API.")


def require_key(x_internal_key: str | None = Header(default=None)):
    if x_internal_key != os.environ.get("INTERNAL_SERVICE_KEY", "dev-internal-key"):
        raise HTTPException(status_code=401, detail={"code": "UNAUTHORIZED", "message": "invalid internal key"})


class EventIn(BaseModel):
    event_id: str = Field(min_length=1, max_length=100)
    vehicle_id: UUID
    driver_id: UUID | None = None
    shipment_id: UUID | None = None
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    lng: float = Field(ge=-180, le=180, allow_inf_nan=False)
    speed_kph: float | None = Field(default=None, ge=0, lt=300, allow_inf_nan=False)
    recorded_at: datetime
    source: Literal["device", "simulator"] = "device"

    @model_validator(mode="after")
    def _tz(self):
        if self.recorded_at.tzinfo is None:
            raise ValueError("recorded_at must include a timezone")
        self.recorded_at = self.recorded_at.astimezone(timezone.utc)
        return self


class Stop(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class EtaIn(BaseModel):
    shipment_id: UUID
    vehicle_id: UUID
    stops: list[Stop] = Field(min_length=1, max_length=50)
    window_end: datetime | None = None


@app.middleware("http")
async def request_log(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    resp = await call_next(request)
    resp.headers["x-request-id"] = rid
    if request.url.path not in ("/health", "/ready"):
        log.info(json.dumps({"service": "tracking", "requestId": rid, "method": request.method, "path": request.url.path, "status": resp.status_code}))
    return resp


@app.exception_handler(RequestValidationError)
async def invalid(_: Request, e: RequestValidationError):
    # Only loc/msg/type: echoing `input` can contain NaN/Inf, which is not JSON serialisable (found by test).
    return JSONResponse(status_code=422, content={"detail": [{"loc": list(x["loc"]), "msg": x["msg"], "type": x["type"]} for x in e.errors()]})


@app.exception_handler(service.Rejected)
async def rejected(_: Request, e: service.Rejected):
    return JSONResponse(status_code=e.status, content={"detail": {"code": e.code, "message": e.message}})


@app.exception_handler(Exception)
async def unhandled(_: Request, exc: Exception):
    log.exception("unhandled")
    return JSONResponse(status_code=500, content={"detail": {"code": "INTERNAL", "message": "internal error"}})


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    try:
        with conn() as c:
            c.execute("SELECT 1")
        return {"status": "ready", "db": "up"}
    except Exception:
        return JSONResponse(status_code=503, content={"status": "not_ready", "db": "down"})


@app.get("/metrics", response_class=PlainTextResponse)
def metrics():
    return "\n".join(f"routesphere_tracking_{k} {v}" for k, v in METRICS.items()) + "\n"


@app.post("/v1/events", dependencies=[Depends(require_key)])
def post_event(e: EventIn):
    try:
        out = service.ingest({**e.model_dump(), "vehicle_id": str(e.vehicle_id), "driver_id": str(e.driver_id) if e.driver_id else None,
                              "shipment_id": str(e.shipment_id) if e.shipment_id else None})
    except service.Rejected:
        METRICS["events_rejected"] += 1
        raise
    if out["status"] == "duplicate":
        METRICS["events_duplicate"] += 1
    else:
        METRICS["events_accepted"] += 1
        if out.get("late"):
            METRICS["events_late"] += 1
    return out


@app.get("/v1/latest", dependencies=[Depends(require_key)])
def latest():
    return {"items": service.latest_all()}


@app.get("/v1/latest/{vehicle_id}", dependencies=[Depends(require_key)])
def latest_one(vehicle_id: UUID):
    r = service.latest_one(str(vehicle_id))
    if not r:
        raise HTTPException(status_code=404, detail={"code": "no_location", "message": "no GPS fix for vehicle"})
    return r


@app.get("/v1/history", dependencies=[Depends(require_key)])
def history(vehicle_id: UUID | None = None, shipment_id: UUID | None = None, limit: int = Query(500, ge=1, le=2000)):
    if bool(vehicle_id) == bool(shipment_id):
        raise HTTPException(status_code=422, detail={"code": "bad_query", "message": "provide exactly one of vehicle_id or shipment_id"})
    return {"items": service.history(str(vehicle_id) if vehicle_id else None, str(shipment_id) if shipment_id else None, limit)}


@app.post("/v1/eta", dependencies=[Depends(require_key)])
def post_eta(b: EtaIn):
    return service.eta(str(b.shipment_id), str(b.vehicle_id), [s.model_dump() for s in b.stops], b.window_end)


@app.get("/v1/reports/fleet", dependencies=[Depends(require_key)])
def fleet():
    return service.fleet_report()
