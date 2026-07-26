"""ArcGIS Python API service layer."""

from __future__ import annotations

import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeout
from datetime import datetime, timezone
from html import unescape
from typing import Any, Callable, TypeVar
from urllib.parse import urlparse

from arcgis.geocoding import geocode, get_geocoders, reverse_geocode
from arcgis.gis import GIS, Item

from src.config import Settings, get_settings

logger = logging.getLogger("arcgis_demo")

ITEM_TYPE_LABELS = {
    "Web Map": "Web Map",
    "Feature Service": "Feature Layer",
    "Map Service": "Map Service",
    "Web Mapping Application": "Web App",
    "Dashboard": "Dashboard",
    "StoryMap": "StoryMap",
}

_HTML_BLOCK_RE = re.compile(r"(?is)<(script|style).*?>.*?</\1>")
_HTML_TAG_RE = re.compile(r"(?s)<[^>]+>")
_WHITESPACE_RE = re.compile(r"\s+")

DEFAULT_GIS_TIMEOUT_SECONDS = 30

T = TypeVar("T")

# Shared pool — never shut down on the request path. A per-call
# `with ThreadPoolExecutor(...)` would block on shutdown(wait=True) after
# timeout and hold the GIS lock forever while a hung ArcGIS call finishes.
_POOL_WORKERS = 8
_TIMEOUT_POOL = ThreadPoolExecutor(
    max_workers=_POOL_WORKERS, thread_name_prefix="gis-timeout"
)
_abandoned_lock = threading.Lock()
_abandoned_count = 0
_inflight_count = 0


class GISTimeoutError(TimeoutError):
    """Raised when an ArcGIS operation exceeds the timeout."""


class GISPoolExhaustedError(RuntimeError):
    """Raised when timed-out ArcGIS work has saturated the worker pool."""


class ItemNotFoundError(LookupError):
    """Raised when a portal item id does not resolve."""


def _strip_html(value: str | None) -> str:
    if not value:
        return ""
    text = _HTML_BLOCK_RE.sub(" ", value)
    text = _HTML_TAG_RE.sub(" ", text)
    return _WHITESPACE_RE.sub(" ", unescape(text)).strip()


def _iso_from_ms(value: Any) -> str | None:
    if value is None:
        return None
    try:
        return datetime.fromtimestamp(int(value) / 1000, tz=timezone.utc).isoformat()
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def _sanitize_search_query(query: str) -> str:
    """Strip Lucene quote characters so type filters stay intact."""
    cleaned = (query or "").replace('"', " ").strip()
    return cleaned or "*"


def _is_auth_failure(exc: BaseException) -> bool:
    message = str(exc).lower()
    if "invalid username or password" in message or "invalid_credentials" in message:
        return True
    if "token required" in message:
        return True
    return "token" in message and any(
        token in message for token in ("expired", "invalid", "required")
    )


def _release_inflight(_future: Any) -> None:
    global _inflight_count
    with _abandoned_lock:
        _inflight_count = max(0, _inflight_count - 1)


def _release_abandoned(_future: Any) -> None:
    global _abandoned_count
    with _abandoned_lock:
        _abandoned_count = max(0, _abandoned_count - 1)


def _run_with_timeout(
    fn: Callable[[], T],
    seconds: float = DEFAULT_GIS_TIMEOUT_SECONDS,
) -> T:
    """Run a blocking ArcGIS call with a wall-clock timeout.

    Timed-out work keeps running in the background; callers must discard the
    GIS session so a hung thread cannot race with a replacement connection.
    In-flight and abandoned workers are tracked so we refuse new work once the
    pool is full instead of queueing fake timeouts.
    """
    global _abandoned_count, _inflight_count
    with _abandoned_lock:
        if (
            _abandoned_count >= _POOL_WORKERS
            or _inflight_count >= _POOL_WORKERS
        ):
            raise GISPoolExhaustedError(
                "ArcGIS worker pool is saturated by timed-out operations. "
                "Wait a moment and retry, or restart the backend."
            )
        _inflight_count += 1
        try:
            future = _TIMEOUT_POOL.submit(fn)
        except Exception:
            _inflight_count = max(0, _inflight_count - 1)
            raise
        future.add_done_callback(_release_inflight)

    try:
        return future.result(timeout=seconds)
    except FuturesTimeout as exc:
        # cancel() is a no-op for running work; track until the worker finishes.
        with _abandoned_lock:
            _abandoned_count += 1
        future.add_done_callback(_release_abandoned)
        future.cancel()
        raise GISTimeoutError(
            f"ArcGIS operation timed out after {int(seconds)} seconds."
        ) from exc


class GISService:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._gis: GIS | None = None
        self._lock = threading.RLock()
        self._publish_lock = threading.Lock()
        self._generation = 0

    def _ensure_gis(self) -> GIS:
        # Snapshot generation before connect so a timed-out worker cannot
        # republish a poisoned GIS after abandon_session().
        if self._gis is not None:
            return self._gis
        gen = self._generation
        gis = self._connect()
        with self._publish_lock:
            if gen != self._generation:
                return gis
            if self._gis is None:
                self._gis = gis
            return self._gis

    def _connect(self) -> GIS:
        if self.settings.is_authenticated:
            return GIS(
                self.settings.portal_url,
                self.settings.username,
                self.settings.password,
            )
        return GIS(self.settings.portal_url)

    def abandon_session(self) -> None:
        """Drop the GIS handle (timeout / auth failure / poisoned session)."""
        with self._publish_lock:
            self._generation += 1
            self._gis = None
        logger.warning("Abandoned ArcGIS session (gen=%s)", self._generation)

    def _call(self, fn: Callable[[], T], seconds: float = DEFAULT_GIS_TIMEOUT_SECONDS) -> T:
        """Serialize GIS use; abandon the session on timeout or auth failure."""
        with self._lock:
            try:
                return _run_with_timeout(fn, seconds=seconds)
            except GISTimeoutError:
                self.abandon_session()
                raise
            except GISPoolExhaustedError:
                raise
            except Exception as exc:
                if _is_auth_failure(exc):
                    self.abandon_session()
                raise

    def _thumbnail_url(self, item: Item) -> str | None:
        thumb = getattr(item, "thumbnail", None)
        if not thumb:
            return None
        thumb_str = str(thumb)
        if thumb_str.startswith(("http://", "https://")):
            return thumb_str
        base = self.settings.portal_url.rstrip("/")
        return f"{base}/sharing/rest/content/items/{item.id}/info/{thumb_str.lstrip('/')}"

    def _type_fields(self, item: Item) -> dict[str, str]:
        raw = item.type or "Unknown"
        return {
            "type": raw,
            "type_label": ITEM_TYPE_LABELS.get(raw, raw),
        }

    def connection_info(self) -> dict[str, Any]:
        def _work() -> dict[str, Any]:
            gis = self._ensure_gis()
            user = gis.users.me
            props = getattr(gis, "properties", None) or {}
            credentials_configured = self.settings.is_authenticated
            session_authenticated = bool(credentials_configured and user)
            return {
                "portal_url": self.settings.portal_url,
                "authenticated": session_authenticated,
                "credentials_configured": credentials_configured,
                "config_warning": self.settings.config_warning,
                "username": getattr(user, "username", None) if user else None,
                "full_name": (
                    getattr(user, "fullName", None) if user else "Anonymous"
                ),
                "org_id": (
                    str(props["id"]) if props.get("id") is not None else None
                ),
                "org_name": props.get("name") or "ArcGIS Online",
            }

        return self._call(_work)

    def search_items(
        self,
        query: str,
        item_type: str | None = None,
        max_results: int = 20,
    ) -> list[dict[str, Any]]:
        search_query = _sanitize_search_query(query)
        kwargs: dict[str, Any] = {
            "query": search_query,
            "max_items": max_results,
            "sort_field": "modified",
            "sort_order": "desc",
            # Demo searches public AGOL content even when org credentials are set.
            "outside_org": True,
        }
        if item_type and item_type != "All":
            kwargs["item_type"] = item_type

        def _work() -> list[dict[str, Any]]:
            results = self._ensure_gis().content.search(**kwargs)
            # Snapshot summaries under the GIS lock — Item hydrate is not thread-safe.
            return [self.item_summary(item) for item in (results or [])]

        return self._call(_work)

    def item_summary(self, item: Item) -> dict[str, Any]:
        return {
            "id": item.id,
            "title": item.title or "Untitled",
            **self._type_fields(item),
            "owner": item.owner or "unknown",
            "modified": _iso_from_ms(item.modified),
            "thumbnail": self._thumbnail_url(item),
        }

    def get_item_details(self, item_id: str) -> dict[str, Any]:
        item_id = (item_id or "").strip()
        if not item_id:
            raise ItemNotFoundError("Item not found.")

        def _work() -> dict[str, Any]:
            item = self._ensure_gis().content.get(item_id)
            if not item:
                raise ItemNotFoundError("Item not found.")
            return self.item_details(item)

        return self._call(_work)

    def item_details(self, item: Item) -> dict[str, Any]:
        description = _strip_html(item.description) or "No description provided."
        return {
            "id": item.id,
            "title": item.title or "Untitled",
            **self._type_fields(item),
            "owner": item.owner or "unknown",
            "description": description,
            "tags": list(item.tags or []),
            "url": item.homepage,
            "thumbnail": self._thumbnail_url(item),
            "created": _iso_from_ms(item.created),
            "modified": _iso_from_ms(item.modified),
            "num_views": getattr(item, "numViews", None),
            "embed_url": self.map_embed_url(item),
        }

    def map_embed_url(self, item: Item) -> str | None:
        if item.type != "Web Map" or not item.id:
            return None
        portal = self.settings.portal_url.rstrip("/")
        host = urlparse(portal).hostname or ""
        if host in {"www.arcgis.com", "arcgis.com"} or host.endswith(".arcgis.com"):
            return f"https://www.arcgis.com/apps/mapviewer/index.html?webmap={item.id}"
        return f"{portal}/apps/mapviewer/index.html?webmap={item.id}"

    def geocode_address(self, address: str, max_locations: int = 5) -> list[dict[str, Any]]:
        address = (address or "").strip()
        if not address:
            raise ValueError("Address is required.")

        def _work() -> list[dict[str, Any]]:
            gis = self._ensure_gis()
            geocoders = get_geocoders(gis)
            if not geocoders:
                raise RuntimeError(
                    "No geocoding service is available for this portal connection."
                )

            results = geocode(
                address,
                max_locations=max_locations,
                for_storage=False,
                geocoder=geocoders[0],
            )
            if not results:
                return []

            rows: list[dict[str, Any]] = []
            for result in results:
                location = result.get("location") or {}
                lat = location.get("y")
                lon = location.get("x")
                if lat is None or lon is None:
                    continue
                try:
                    latitude = float(lat)
                    longitude = float(lon)
                except (TypeError, ValueError):
                    continue

                score = result.get("score")
                try:
                    score_value = float(score) if score is not None else None
                except (TypeError, ValueError):
                    score_value = None

                rows.append(
                    {
                        "address": result.get("address") or address,
                        "score": score_value,
                        "latitude": latitude,
                        "longitude": longitude,
                    }
                )
            return rows

        return self._call(_work)

    def reverse_geocode_point(
        self,
        longitude: float,
        latitude: float,
    ) -> dict[str, Any]:
        def _work() -> dict[str, Any]:
            gis = self._ensure_gis()
            geocoders = get_geocoders(gis)
            if not geocoders:
                raise RuntimeError("No geocoding service is available.")
            result = reverse_geocode(
                [longitude, latitude],
                geocoder=geocoders[0],
                for_storage=False,
            )
            address_block = result.get("address") if isinstance(result, dict) else {}
            if isinstance(address_block, dict):
                label = (
                    address_block.get("LongLabel")
                    or address_block.get("Match_addr")
                    or address_block.get("Address")
                    or "Unknown address"
                )
            else:
                label = str(address_block or "Unknown address")
            return {
                "address": label,
                "latitude": float(latitude),
                "longitude": float(longitude),
                "details": address_block if isinstance(address_block, dict) else {},
            }

        return self._call(_work)

    def describe_feature_layer(
        self,
        item_id: str,
        layer_index: int = 0,
    ) -> dict[str, Any]:
        def _work() -> dict[str, Any]:
            item = self._ensure_gis().content.get(item_id)
            if not item:
                raise ItemNotFoundError("Item not found.")
            if item.type != "Feature Service":
                raise ValueError("Item must be a Feature Service.")
            layers = item.layers or []
            if not layers:
                raise ValueError("This Feature Service has no queryable layers.")
            if layer_index < 0 or layer_index >= len(layers):
                raise ValueError("Invalid layer index.")
            layer = layers[layer_index]
            props = layer.properties
            fields = []
            for field in props.get("fields") or []:
                name = field.get("name")
                if not name:
                    continue
                upper = str(name).upper()
                if upper in {"OBJECTID", "FID", "SHAPE", "SHAPE_LENGTH", "SHAPE_AREA"}:
                    continue
                fields.append(
                    {
                        "name": name,
                        "alias": field.get("alias") or name,
                        "type": field.get("type") or "",
                    }
                )
            return {
                "item_id": item.id,
                "item_title": item.title or "Untitled",
                "layer_index": layer_index,
                "layer_name": props.get("name") or f"Layer {layer_index}",
                "geometry_type": props.get("geometryType"),
                "fields": fields[:40],
                "layer_count": len(layers),
            }

        return self._call(_work)

    def query_feature_layer(
        self,
        item_id: str,
        where: str = "1=1",
        max_features: int = 25,
        layer_index: int = 0,
    ) -> dict[str, Any]:
        where_clause = _sanitize_where(where)
        max_features = max(1, min(int(max_features), 50))

        def _work() -> dict[str, Any]:
            item = self._ensure_gis().content.get(item_id)
            if not item:
                raise ItemNotFoundError("Item not found.")
            if item.type != "Feature Service":
                raise ValueError("Item must be a Feature Service.")
            layers = item.layers or []
            if not layers:
                raise ValueError("This Feature Service has no queryable layers.")
            if layer_index < 0 or layer_index >= len(layers):
                raise ValueError("Invalid layer index.")
            layer = layers[layer_index]
            # return_all_records defaults to True and ignores result_record_count.
            feature_set = layer.query(
                where=where_clause,
                out_fields="*",
                return_geometry=True,
                out_sr=4326,
                return_all_records=False,
                result_record_count=max_features,
            )
            features = []
            for feature in feature_set.features or []:
                attrs = dict(feature.attributes or {})
                try:
                    geometry = _arcgis_geometry_to_geojson(feature.geometry)
                except (TypeError, ValueError, KeyError, IndexError):
                    geometry = None
                features.append(
                    {
                        "attributes": attrs,
                        "geometry": geometry,
                    }
                )
            features = features[:max_features]
            return {
                "item_id": item_id,
                "layer_index": layer_index,
                "where": where_clause,
                "count": len(features),
                "features": features,
            }

        return self._call(_work, seconds=45)


def _sanitize_where(where: str) -> str:
    cleaned = (where or "1=1").strip() or "1=1"
    if len(cleaned) > 300:
        raise ValueError("Where clause is too long.")
    if ";" in cleaned or "--" in cleaned or "/*" in cleaned:
        raise ValueError("Where clause contains unsupported characters.")
    return cleaned


def _as_float(value: Any) -> float:
    return float(value)


def _coords_pair(pair: Any) -> list[float]:
    if not isinstance(pair, (list, tuple)) or len(pair) < 2:
        raise ValueError("Invalid coordinate pair")
    return [_as_float(pair[0]), _as_float(pair[1])]


def _line_coords(path: Any) -> list[list[float]]:
    if not isinstance(path, (list, tuple)) or len(path) < 2:
        raise ValueError("Invalid path")
    coords = [_coords_pair(pt) for pt in path]
    if len(coords) < 2:
        raise ValueError("Line requires at least 2 points")
    return coords


def _ring_coords(ring: Any) -> list[list[float]]:
    if not isinstance(ring, (list, tuple)) or len(ring) < 3:
        raise ValueError("Invalid ring")
    coords = [_coords_pair(pt) for pt in ring]
    if len(coords) < 3:
        raise ValueError("Ring requires at least 3 points")
    # Close the ring if needed for GeoJSON.
    if coords[0] != coords[-1]:
        coords = [*coords, coords[0]]
    return coords


def _ring_signed_area(ring: list[list[float]]) -> float:
    """Shoelace area; negative ≈ clockwise (ArcGIS exterior convention)."""
    area = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        area += x1 * y2 - x2 * y1
    return area / 2.0


def _orient_ring(ring: list[list[float]], *, clockwise: bool) -> list[list[float]]:
    """Return a closed ring with the requested winding (GeoJSON: exterior CCW)."""
    area = _ring_signed_area(ring)
    is_clockwise = area < 0
    if is_clockwise == clockwise:
        return ring
    # Reverse interior points; keep start/end closed.
    flipped = list(reversed(ring[:-1]))
    return [*flipped, flipped[0]]


def _rings_to_geojson(rings: list[Any]) -> dict[str, Any] | None:
    converted: list[list[list[float]]] = []
    for ring in rings:
        try:
            converted.append(_ring_coords(ring))
        except (TypeError, ValueError):
            continue
    if not converted:
        return None

    # Group ArcGIS rings: clockwise ≈ exterior, counter-clockwise ≈ hole.
    # Emit GeoJSON winding: exterior CCW, holes CW.
    polygons: list[list[list[list[float]]]] = []
    current: list[list[list[float]]] | None = None
    for ring in converted:
        is_exterior = _ring_signed_area(ring) < 0
        oriented = _orient_ring(ring, clockwise=not is_exterior)
        if current is None or is_exterior:
            if current is not None:
                polygons.append(current)
            current = [oriented]
        else:
            current.append(oriented)
    if current is not None:
        polygons.append(current)

    if len(polygons) == 1:
        return {"type": "Polygon", "coordinates": polygons[0]}
    return {"type": "MultiPolygon", "coordinates": polygons}


def _arcgis_geometry_to_geojson(geometry: Any) -> dict[str, Any] | None:
    if not geometry or not isinstance(geometry, dict):
        return None

    if "x" in geometry and "y" in geometry:
        return {
            "type": "Point",
            "coordinates": [_as_float(geometry["x"]), _as_float(geometry["y"])],
        }

    if "points" in geometry:
        points = geometry["points"] or []
        if not points:
            return None
        coords = [_coords_pair(pt) for pt in points]
        if len(coords) == 1:
            return {"type": "Point", "coordinates": coords[0]}
        return {"type": "MultiPoint", "coordinates": coords}

    if "paths" in geometry:
        paths = geometry["paths"] or []
        if not paths:
            return None
        lines: list[list[list[float]]] = []
        for path in paths:
            try:
                lines.append(_line_coords(path))
            except (TypeError, ValueError):
                continue
        if not lines:
            return None
        if len(lines) == 1:
            return {"type": "LineString", "coordinates": lines[0]}
        return {"type": "MultiLineString", "coordinates": lines}

    if "rings" in geometry:
        rings = geometry["rings"] or []
        if not rings:
            return None
        return _rings_to_geojson(rings)

    # Extent / envelope — not drawable as a feature geometry here.
    return None
