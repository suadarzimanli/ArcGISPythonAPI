"""FastAPI backend exposing ArcGIS Python API features to the React frontend."""

from __future__ import annotations

import logging
import os
import re
import sys
import threading
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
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


class ServiceHolder:
    """Thread-safe holder for a single GISService instance."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._service: GISService | None = None

    def get(self) -> GISService:
        with self._lock:
            if self._service is None:
                self._service = GISService(get_settings())
            return self._service

    def refresh(self) -> GISService:
        with self._lock:
            settings = reload_settings()
            self._service = GISService(settings)
            return self._service


_holder = ServiceHolder()

app = FastAPI(
    title="ArcGIS Python API Demo",
    description="Backend powered by the ArcGIS API for Python",
    version="1.7.0",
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


app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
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
    if isinstance(exc, GISPoolExhaustedError):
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
            detail="ArcGIS session is invalid. Refresh the connection.",
        )
    return HTTPException(status_code=500, detail=fallback)


@app.get("/api/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(status="ok")


@app.get("/api/ready", response_model=HealthResponse)
def ready() -> HealthResponse:
    try:
        _holder.get().connection_info()
        return HealthResponse(status="ready")
    except GISTimeoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Readiness check failed")
        raise HTTPException(status_code=503, detail="ArcGIS portal is unavailable") from exc


@app.get("/api/connection", response_model=ConnectionInfo)
def connection() -> ConnectionInfo:
    try:
        return ConnectionInfo.model_validate(_holder.get().connection_info())
    except Exception as exc:
        raise _map_exception(exc, "Failed to connect to ArcGIS Online") from exc


@app.post("/api/connection/refresh", response_model=ConnectionInfo)
def refresh_connection() -> ConnectionInfo:
    try:
        return ConnectionInfo.model_validate(_holder.refresh().connection_info())
    except Exception as exc:
        raise _map_exception(exc, "Failed to refresh ArcGIS connection") from exc


@app.get("/api/search", response_model=SearchResponse)
def search(
    q: str = Query(default="", max_length=200, description="Search query"),
    item_type: ItemType = Query(default="All"),
    max_results: int = Query(default=12, ge=1, le=50),
) -> SearchResponse:
    try:
        rows = _holder.get().search_items(q, item_type, max_results)
        results = [SearchItem.model_validate(row) for row in rows]
        return SearchResponse(count=len(results), results=results)
    except Exception as exc:
        raise _map_exception(exc, "Portal search failed") from exc


@app.get("/api/items/{item_id}", response_model=ItemDetails)
def item_detail(item_id: str) -> ItemDetails:
    if not ITEM_ID_RE.match(item_id):
        raise HTTPException(status_code=400, detail="Invalid item id format.")
    try:
        details = _holder.get().get_item_details(item_id)
        return ItemDetails.model_validate(details)
    except ItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Item not found") from exc
    except Exception as exc:
        raise _map_exception(exc, "Failed to load item details") from exc


@app.post("/api/geocode", response_model=GeocodeResponse)
def geocode_endpoint(payload: GeocodeRequest) -> GeocodeResponse:
    try:
        results = _holder.get().geocode_address(payload.address, payload.max_locations)
        parsed = [GeocodeResult.model_validate(row) for row in results]
        return GeocodeResponse(count=len(parsed), results=parsed)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Address cannot be empty.") from exc
    except Exception as exc:
        raise _map_exception(exc, "Geocoding failed") from exc


@app.post("/api/geocode/reverse", response_model=ReverseGeocodeResponse)
def reverse_geocode_endpoint(payload: ReverseGeocodeRequest) -> ReverseGeocodeResponse:
    try:
        result = _holder.get().reverse_geocode_point(payload.longitude, payload.latitude)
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
        result = _holder.get().describe_feature_layer(item_id, layer_index)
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
        result = _holder.get().query_feature_layer(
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
