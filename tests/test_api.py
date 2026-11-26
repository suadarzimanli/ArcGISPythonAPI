"""Offline API tests: every ArcGIS call is replaced by a fake session."""

from __future__ import annotations

import queue
import threading
import time

import pytest
from fastapi.testclient import TestClient

from backend import main
from src.gis_service import GISTimeoutError, ItemNotFoundError


class FakeService:
    def __init__(self, delay: float = 0.0) -> None:
        self.delay = delay
        self.active = 0

    def connection_info(self):
        return {
            "portal_url": "https://www.arcgis.com",
            "authenticated": False,
            "credentials_configured": False,
            "config_warning": None,
            "username": None,
            "full_name": "Anonymous",
            "org_id": None,
            "org_name": "ArcGIS Online",
        }

    def search_items(self, q, item_type, max_results):
        return [
            {
                "id": "abcdef1234567890",
                "title": f"Result for {q}",
                "type": "Web Map",
                "type_label": "Web Map",
                "owner": "esri",
                "modified": None,
                "thumbnail": None,
            }
        ][:max_results]

    def get_item_details(self, item_id):
        raise ItemNotFoundError("Item not found.")

    def geocode_address(self, address, max_locations):
        return [{"address": address, "score": 100.0, "latitude": 51.77, "longitude": 19.46}]

    def reverse_geocode_point(self, longitude, latitude):
        return {"address": "Somewhere", "latitude": latitude, "longitude": longitude, "details": {}}

    def describe_feature_layer(self, item_id, layer_index):
        raise ValueError("Item must be a Feature Service.")

    def query_feature_layer(self, item_id, where, max_features, layer_index):
        if self.delay:
            time.sleep(self.delay)
        raise GISTimeoutError("ArcGIS operation timed out after 45 seconds.")


def _fake_pool(size: int = 2, wait: float = 1.0, delay: float = 0.0) -> main.ServicePool:
    pool = main.ServicePool(size, wait)
    q: queue.Queue = queue.Queue()
    for _ in range(size):
        q.put(FakeService(delay))
    pool._queue = q
    pool._build = lambda: q  # refresh keeps the fakes
    return pool


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(main, "_pool", _fake_pool())
    monkeypatch.setattr(main, "_limiter", main.RateLimiter(1000, 0))
    monkeypatch.setattr(main, "reload_settings", lambda: None)
    monkeypatch.delenv("ALLOW_CONNECTION_REFRESH", raising=False)
    return TestClient(main.app)


def test_health_and_connection(client):
    assert client.get("/api/health").json() == {"status": "ok"}
    info = client.get("/api/connection").json()
    assert info["org_name"] == "ArcGIS Online"
    assert info["refresh_allowed"] is False


def test_refresh_is_blocked_on_public_demo(client):
    response = client.post("/api/connection/refresh")
    assert response.status_code == 403


def test_refresh_allowed_when_enabled(client, monkeypatch):
    monkeypatch.setenv("ALLOW_CONNECTION_REFRESH", "true")
    response = client.post("/api/connection/refresh")
    assert response.status_code == 200
    assert response.json()["refresh_allowed"] is True


def test_search_and_validation(client):
    assert client.get("/api/search", params={"q": "parks"}).json()["count"] == 1
    assert client.get("/api/search", params={"item_type": "Bogus"}).status_code == 422
    assert client.get("/api/search", params={"max_results": 99}).status_code == 422


def test_item_id_format_and_not_found(client):
    assert client.get("/api/items/bad-id!").status_code == 400
    assert client.get("/api/items/abcdef1234567890").status_code == 404


def test_geocode_validation(client):
    assert client.post("/api/geocode", json={"address": "   "}).status_code == 422
    ok = client.post("/api/geocode", json={"address": "Piotrkowska 1, Łódź"})
    assert ok.status_code == 200 and ok.json()["count"] == 1
    bad = client.post("/api/geocode/reverse", json={"longitude": 200, "latitude": 0})
    assert bad.status_code == 422


def test_layer_errors_map_to_status_codes(client):
    assert client.get("/api/layers/abcdef1234567890/describe").status_code == 400
    body = {"item_id": "abcdef1234567890", "where": "1=1"}
    assert client.post("/api/layers/query", json=body).status_code == 504


def test_rate_limit_returns_429(client, monkeypatch):
    monkeypatch.setattr(main, "_limiter", main.RateLimiter(2, 0))
    assert client.get("/api/search").status_code == 200
    assert client.get("/api/search").status_code == 200
    limited = client.get("/api/search")
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) >= 1
    # Health stays reachable for uptime checks.
    assert client.get("/api/health").status_code == 200


def test_rate_limiter_window_and_global_cap():
    limiter = main.RateLimiter(per_client=2, global_limit=3)
    assert limiter.check("a", now=0) is None
    assert limiter.check("a", now=1) is None
    assert limiter.check("a", now=2) is not None  # per-client limit
    assert limiter.check("b", now=3) is None
    assert limiter.check("c", now=4) is not None  # global cap
    assert limiter.check("a", now=61) is None  # window slid


def test_pool_runs_requests_in_parallel():
    pool = _fake_pool(size=2, wait=5, delay=0)
    inside = threading.Barrier(2, timeout=2)

    def worker():
        with pool.lease():
            inside.wait()  # both must hold a session at the same time

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(3)
    assert not inside.broken


def test_pool_busy_returns_503(monkeypatch):
    monkeypatch.setattr(main, "_pool", _fake_pool(size=1, wait=1, delay=0))
    monkeypatch.setattr(main, "_limiter", main.RateLimiter(1000, 0))
    client = TestClient(main.app)
    with main._pool.lease():
        response = client.get("/api/connection")
    assert response.status_code == 503
