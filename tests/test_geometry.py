"""Geometry conversion and where-clause checks (pure functions, no network)."""

from __future__ import annotations

import pytest

from src.gis_service import (
    _arcgis_geometry_to_geojson,
    _ring_signed_area,
    _sanitize_search_query,
    _sanitize_where,
    _strip_html,
)


def test_point_and_multipoint():
    assert _arcgis_geometry_to_geojson({"x": 1, "y": 2}) == {
        "type": "Point",
        "coordinates": [1.0, 2.0],
    }
    multi = _arcgis_geometry_to_geojson({"points": [[0, 0], [1, 1]]})
    assert multi["type"] == "MultiPoint"


def test_lines():
    line = _arcgis_geometry_to_geojson({"paths": [[[0, 0], [1, 1]]]})
    assert line == {"type": "LineString", "coordinates": [[0.0, 0.0], [1.0, 1.0]]}
    multi = _arcgis_geometry_to_geojson({"paths": [[[0, 0], [1, 1]], [[2, 2], [3, 3]]]})
    assert multi["type"] == "MultiLineString"


def test_polygon_with_hole_gets_geojson_winding():
    exterior_cw = [[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]]
    hole_ccw = [[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]]
    geom = _arcgis_geometry_to_geojson({"rings": [exterior_cw, hole_ccw]})
    assert geom["type"] == "Polygon"
    outer, inner = geom["coordinates"]
    assert _ring_signed_area(outer) > 0  # exterior counter-clockwise
    assert _ring_signed_area(inner) < 0  # hole clockwise


def test_two_exteriors_make_multipolygon_and_rings_close():
    a = [[0, 0], [0, 1], [1, 1], [1, 0]]  # unclosed, clockwise
    b = [[5, 5], [5, 6], [6, 6], [6, 5]]
    geom = _arcgis_geometry_to_geojson({"rings": [a, b]})
    assert geom["type"] == "MultiPolygon"
    for polygon in geom["coordinates"]:
        assert polygon[0][0] == polygon[0][-1]


def test_unusable_geometry():
    assert _arcgis_geometry_to_geojson(None) is None
    assert _arcgis_geometry_to_geojson({"xmin": 0, "ymin": 0}) is None
    assert _arcgis_geometry_to_geojson({"rings": [[[0, 0], [1, 1]]]}) is None


@pytest.mark.parametrize("where", ["1=1; DROP TABLE x", "a=1 -- c", "a=1 /* c */", "x" * 301])
def test_where_rejects_unsafe_input(where):
    with pytest.raises(ValueError):
        _sanitize_where(where)


def test_where_defaults_and_search_quotes():
    assert _sanitize_where("  ") == "1=1"
    assert _sanitize_where("POP > 1000") == "POP > 1000"
    assert _sanitize_search_query('"parks"') == "parks"
    assert _sanitize_search_query("") == "*"


def test_strip_html():
    assert _strip_html("<p>Hi <script>x()</script><b>there</b> &amp; you</p>") == "Hi there & you"
