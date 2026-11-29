from __future__ import annotations

import json
import logging
import os
import uuid
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator, model_validator

from .optimizer import Stop, optimize

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("route-service")
MAX_STOPS = 200

app = FastAPI(title="RouteSphere Route Service", version="1.0.0", description="Stateless route sequencing heuristic. Internal service.")


def require_key(x_internal_key: str | None = Header(default=None)):
    if x_internal_key != os.environ.get("INTERNAL_SERVICE_KEY", "dev-internal-key"):
        raise HTTPException(status_code=401, detail={"code": "UNAUTHORIZED", "message": "invalid internal key"})


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class VehicleIn(BaseModel):
    capacity_kg: float = Field(gt=0, le=100000)
    avg_speed_kph: float = Field(default=35, ge=5, le=120)


class StopIn(Point):
    id: str = Field(min_length=1, max_length=64)
    demand_kg: float = Field(ge=0, le=100000)
    window_start: datetime | None = None
    window_end: datetime | None = None
    service_min: float = Field(default=5, ge=0, le=240)

    @model_validator(mode="after")
    def _window(self):
        if self.window_start and self.window_end and self.window_end <= self.window_start:
            raise ValueError("window_end must be after window_start")
        return self


class OptimizeIn(BaseModel):
    depot: Point
    vehicle: VehicleIn
    depart_at: datetime | None = None
    return_to_depot: bool = True
    stops: list[StopIn] = Field(min_length=1, max_length=MAX_STOPS)

    @field_validator("stops")
    @classmethod
    def _unique(cls, v):
        ids = [s.id for s in v]
        if len(set(ids)) != len(ids):
            raise ValueError("stop ids must be unique")
        return v


def _aware(d: datetime | None) -> datetime | None:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


@app.middleware("http")
async def request_log(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    resp = await call_next(request)
    resp.headers["x-request-id"] = rid
    log.info(json.dumps({"service": "route", "requestId": rid, "method": request.method, "path": request.url.path, "status": resp.status_code}))
    return resp


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    log.exception("unhandled")
    return JSONResponse(status_code=500, content={"detail": {"code": "INTERNAL", "message": "internal error"}})


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    return {"status": "ready"}


@app.post("/v1/optimize", dependencies=[Depends(require_key)])
def optimize_route(body: OptimizeIn):
    depart = _aware(body.depart_at) or datetime.now(timezone.utc)
    stops = [Stop(s.id, s.lat, s.lng, s.demand_kg, _aware(s.window_start), _aware(s.window_end), s.service_min) for s in body.stops]
    return optimize((body.depot.lat, body.depot.lng), body.vehicle.capacity_kg, body.vehicle.avg_speed_kph, depart, stops, body.return_to_depot)
