"""FastAPI backend exposing ArcGIS Python API features to the React frontend."""

from __future__ import annotations

import logging
import os
import queue
import re
import sys
import threading
import time
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import SettingsError, get_settings, reload_settings
from src.gis_service import (
    GISPoolExhaustedError,
    GISService,
    GISTimeoutError,
    ItemNotFoundError,
)

logger = logging.getLogger("arcgis_demo")

ItemType = Literal[
    "All",
    "Web Map",
    "Feature Service",
    "Web Mapping Application",
    "Dashboard",
]

ITEM_ID_RE = re.compile(r"^[a-zA-Z0-9]{8,64}$")


def _env_int(name: str, default: int, low: int, high: int) -> int:
    try:
        value = int(os.getenv(name, str(default)))
    except ValueError:
        return default
    return max(low, min(high, value))


def _env_flag(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


POOL_SIZE = _env_int("GIS_POOL_SIZE", 3, 1, 8)
POOL_WAIT_SECONDS = _env_int("GIS_POOL_WAIT_SECONDS", 20, 1, 120)
RATE_LIMIT_PER_MINUTE = _env_int("RATE_LIMIT_PER_MINUTE", 60, 0, 10_000)
GLOBAL_RATE_LIMIT_PER_MINUTE = _env_int("GLOBAL_RATE_LIMIT_PER_MINUTE", 600, 0, 100_000)


class ServiceBusyError(RuntimeError):
    """Raised when every pooled ArcGIS session stays busy for too long."""


class ServicePool:
    """A small pool of independent GISService sessions.

    Each GISService serializes its own calls (an ArcGIS ``GIS`` object is not
    thread-safe), so a pool lets a few requests run at once: one slow layer
    query no longer blocks every other visitor. Sessions connect lazily.
    """

    def __init__(self, size: int, wait_seconds: float) -> None:
        self._size = size
        self._wait = wait_seconds
        self._lock = threading.Lock()
        self._queue: queue.Queue[GISService] | None = None

    def _build(self) -> queue.Queue[GISService]:
        settings = get_settings()
        pool: queue.Queue[GISService] = queue.Queue()
        for _ in range(self._size):
            pool.put(GISService(settings))
        return pool

    @contextmanager
    def lease(self) -> Iterator[GISService]:
        with self._lock:
            if self._queue is None:
                self._queue = self._build()
            pool = self._queue
        try:
            service = pool.get(timeout=self._wait)
        except queue.Empty as exc:
            raise ServiceBusyError(
                "All ArcGIS sessions are busy. Please retry in a moment."
            ) from exc
        try:
            yield service
        finally:
            # After a refresh this returns the session to the retired queue,
            # which is then simply garbage-collected.
            pool.put(service)

    def refresh(self) -> None:
        with self._lock:
            reload_settings()
            self._queue = self._build()


_pool = ServicePool(POOL_SIZE, POOL_WAIT_SECONDS)


class RateLimiter:
    """Sliding one-minute window per client, plus a global backstop."""

    def __init__(self, per_client: int, global_limit: int) -> None:
        self.per_client = per_client
        self.global_limit = global_limit
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}
        self._all: deque[float] = deque()

    @staticmethod
    def _trim(window: deque[float], now: float) -> None:
        while window and now - window[0] >= 60:
            window.popleft()

    def check(self, key: str, now: float | None = None) -> float | None:
        """Record a hit; return the seconds to wait if it must be refused."""
        now = time.monotonic() if now is None else now
        with self._lock:
            self._trim(self._all, now)
            if self.global_limit and len(self._all) >= self.global_limit:
                return max(1.0, 60 - (now - self._all[0]))
            window = self._hits.setdefault(key, deque())
            self._trim(window, now)
            if self.per_client and len(window) >= self.per_client:
                return max(1.0, 60 - (now - window[0]))
            window.append(now)
            self._all.append(now)
            if len(self._hits) > 10_000:
                for stale in [k for k, v in self._hits.items() if not v]:
                    del self._hits[stale]
            return None


_limiter = RateLimiter(RATE_LIMIT_PER_MINUTE, GLOBAL_RATE_LIMIT_PER_MINUTE)
_UNLIMITED_PATHS = {"/api/health"}


def _client_ip(request: Request) -> str:
    """Client address; behind a trusted proxy (Render) use X-Forwarded-For."""
    # Render sets RENDER=true and always sits behind its own proxy.
    if _env_flag("TRUST_PROXY_HEADERS") or _env_flag("RENDER"):
        first = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if first:
            return first[:64]
    return request.client.host if request.client else "unknown"


def _refresh_allowed(request: Request) -> bool:
    """Reconnecting is an operator action: allowed locally or when enabled."""
    if _env_flag("ALLOW_CONNECTION_REFRESH"):
        return True
    host = request.client.host if request.client else ""
    local = host in {"127.0.0.1", "::1", "localhost"}
    return local and not request.headers.get("x-forwarded-for")


app = FastAPI(
    title="ArcGIS Python API Demo",
    description="Backend powered by the ArcGIS API for Python",
    version="2.0.0",
)


def _cors_origins() -> list[str]:
    defaults = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "https://suadarzimanli.github.io",
    ]
    extra = os.getenv("ALLOWED_ORIGINS", "")
    parsed = [origin.strip() for origin in extra.split(",") if origin.strip()]
    seen: set[str] = set()
    origins: list[str] = []
    for origin in [*defaults, *parsed]:
        if origin not in seen:
            seen.add(origin)
            origins.append(origin)
    return origins


@app.middleware("http")
async def rate_limit(request: Request, call_next):  # type: ignore[no-untyped-def]
    path = request.url.path
    if (
        request.method != "OPTIONS"
        and path.startswith("/api/")
        and path not in _UNLIMITED_PATHS
    ):
        retry = _limiter.check(_client_ip(request))
        if retry is not None:
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many requests. Please wait a moment and retry."},
                headers={"Retry-After": str(int(retry))},
            )
    return await call_next(request)


# Added last so it wraps the rate limiter: 429 responses keep CORS headers
# and the browser can show the message.
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
    expose_headers=["Retry-After"],
)


class ConnectionInfo(BaseModel):
    portal_url: str
    authenticated: bool
    credentials_configured: bool
    config_warning: str | None = None
    username: str | None
    full_name: str | None
    org_id: str | None
    org_name: str
    refresh_allowed: bool = False


class SearchItem(BaseModel):
    id: str
    title: str
    type: str
    type_label: str
    owner: str
    modified: str | None
    thumbnail: str | None


class SearchResponse(BaseModel):
    count: int
    results: list[SearchItem]


class ItemDetails(BaseModel):
    id: str
    title: str
    type: str
    type_label: str
    owner: str
    description: str
    tags: list[str]
    url: str | None
    thumbnail: str | None
    created: str | None
    modified: str | None
    num_views: int | None
    embed_url: str | None


class GeocodeRequest(BaseModel):
    address: str = Field(..., min_length=1, max_length=500)
    max_locations: int = Field(default=3, ge=1, le=10)

    @field_validator("address")
    @classmethod
    def normalize_address(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Address cannot be empty.")
        return cleaned


class GeocodeResult(BaseModel):
    address: str
    score: float | None
    latitude: float
    longitude: float


class GeocodeResponse(BaseModel):
    count: int
    results: list[GeocodeResult]


class ReverseGeocodeRequest(BaseModel):
    longitude: float = Field(..., ge=-180, le=180)
    latitude: float = Field(..., ge=-90, le=90)


class ReverseGeocodeResponse(BaseModel):
    address: str
    latitude: float
    longitude: float
    details: dict[str, Any] = Field(default_factory=dict)


class LayerDescribeResponse(BaseModel):
    item_id: str
    item_title: str
    layer_index: int
    layer_name: str
    geometry_type: str | None
    fields: list[dict[str, Any]]
    layer_count: int


class LayerQueryRequest(BaseModel):
    item_id: str = Field(..., min_length=8, max_length=64)
    where: str = Field(default="1=1", max_length=300)
    max_features: int = Field(default=25, ge=1, le=50)
    layer_index: int = Field(default=0, ge=0, le=50)


class LayerQueryResponse(BaseModel):
    item_id: str
    layer_index: int
    where: str
    count: int
    features: list[dict[str, Any]]


class HealthResponse(BaseModel):
    status: str


def _map_exception(exc: Exception, fallback: str) -> HTTPException:
    logger.exception(fallback)
    message = str(exc).lower()

    if isinstance(exc, GISTimeoutError):
        return HTTPException(status_code=504, detail=str(exc))
    if isinstance(exc, (GISPoolExhaustedError, ServiceBusyError)):
        return HTTPException(status_code=503, detail=str(exc))
    if isinstance(exc, ItemNotFoundError):
        return HTTPException(status_code=404, detail="Item not found")
    if isinstance(exc, SettingsError):
        return HTTPException(status_code=500, detail=str(exc))
    if "invalid username or password" in message or "invalid_credentials" in message:
        return HTTPException(
            status_code=401,
            detail="ArcGIS login failed. Check username and password in .env.",
        )
    if "token required" in message or (
        "token" in message
        and any(token in message for token in ("expired", "invalid", "required"))
    ):
        return HTTPException(
            status_code=401,
            detail="ArcGIS session is invalid. Please retry.",
        )
    return HTTPException(status_code=500, detail=fallback)


@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok")


@app.get("/api/ready", response_model=HealthResponse)
def ready() -> HealthResponse:
    try:
        with _pool.lease() as service:
            service.connection_info()
        return HealthResponse(status="ready")
    except (GISTimeoutError, ServiceBusyError) as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Readiness check failed")
        raise HTTPException(status_code=503, detail="ArcGIS portal is unavailable") from exc


@app.get("/api/connection", response_model=ConnectionInfo)
def connection(request: Request) -> ConnectionInfo:
    try:
        with _pool.lease() as service:
            info = service.connection_info()
        return ConnectionInfo.model_validate(
            {**info, "refresh_allowed": _refresh_allowed(request)}
        )
    except Exception as exc:
        raise _map_exception(exc, "Failed to connect to ArcGIS Online") from exc


@app.post("/api/connection/refresh", response_model=ConnectionInfo)
def refresh_connection(request: Request) -> ConnectionInfo:
    if not _refresh_allowed(request):
        raise HTTPException(
            status_code=403,
            detail="Refreshing the shared connection is disabled on the public demo.",
        )
    try:
        _pool.refresh()
        with _pool.lease() as service:
            info = service.connection_info()
        return ConnectionInfo.model_validate({**info, "refresh_allowed": True})
    except Exception as exc:
        raise _map_exception(exc, "Failed to refresh ArcGIS connection") from exc


@app.get("/api/search", response_model=SearchResponse)
def search(
    q: str = Query(default="", max_length=200, description="Search query"),
    item_type: ItemType = Query(default="All"),
    max_results: int = Query(default=12, ge=1, le=50),
) -> SearchResponse:
    try:
        with _pool.lease() as service:
            rows = service.search_items(q, item_type, max_results)
        results = [SearchItem.model_validate(row) for row in rows]
        return SearchResponse(count=len(results), results=results)
    except Exception as exc:
        raise _map_exception(exc, "Portal search failed") from exc


@app.get("/api/items/{item_id}", response_model=ItemDetails)
def item_detail(item_id: str) -> ItemDetails:
    if not ITEM_ID_RE.match(item_id):
        raise HTTPException(status_code=400, detail="Invalid item id format.")
    try:
        with _pool.lease() as service:
            details = service.get_item_details(item_id)
        return ItemDetails.model_validate(details)
    except ItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Item not found") from exc
    except Exception as exc:
        raise _map_exception(exc, "Failed to load item details") from exc


@app.post("/api/geocode", response_model=GeocodeResponse)
def geocode_endpoint(payload: GeocodeRequest) -> GeocodeResponse:
    try:
        with _pool.lease() as service:
            results = service.geocode_address(payload.address, payload.max_locations)
        parsed = [GeocodeResult.model_validate(row) for row in results]
        return GeocodeResponse(count=len(parsed), results=parsed)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Address cannot be empty.") from exc
    except Exception as exc:
        raise _map_exception(exc, "Geocoding failed") from exc


@app.post("/api/geocode/reverse", response_model=ReverseGeocodeResponse)
def reverse_geocode_endpoint(payload: ReverseGeocodeRequest) -> ReverseGeocodeResponse:
    try:
        with _pool.lease() as service:
            result = service.reverse_geocode_point(payload.longitude, payload.latitude)
        return ReverseGeocodeResponse.model_validate(result)
    except Exception as exc:
        raise _map_exception(exc, "Reverse geocoding failed") from exc


@app.get("/api/layers/{item_id}/describe", response_model=LayerDescribeResponse)
def describe_layer(
    item_id: str,
    layer_index: int = Query(default=0, ge=0, le=50),
) -> LayerDescribeResponse:
    if not ITEM_ID_RE.match(item_id):
        raise HTTPException(status_code=400, detail="Invalid item id format.")
    try:
        with _pool.lease() as service:
            result = service.describe_feature_layer(item_id, layer_index)
        return LayerDescribeResponse.model_validate(result)
    except ItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Item not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise _map_exception(exc, "Failed to describe feature layer") from exc


@app.post("/api/layers/query", response_model=LayerQueryResponse)
def query_layer(payload: LayerQueryRequest) -> LayerQueryResponse:
    if not ITEM_ID_RE.match(payload.item_id):
        raise HTTPException(status_code=400, detail="Invalid item id format.")
    try:
        with _pool.lease() as service:
            result = service.query_feature_layer(
                payload.item_id,
                payload.where,
                payload.max_features,
                payload.layer_index,
            )
        return LayerQueryResponse.model_validate(result)
    except ItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Item not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise _map_exception(exc, "Feature layer query failed") from exc
