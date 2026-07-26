import type { Feature, FeatureCollection, Geometry } from "geojson";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import L from "leaflet";
import {
  GeoJSON,
  MapContainer,
  TileLayer,
  useMap,
} from "react-leaflet";
import { useSearchParams } from "react-router-dom";
import {
  api,
  formatDate,
  isAbortError,
  type SearchItem,
} from "../api";
import { downloadCsv, downloadGeoJson } from "../download";
import ErrorBoundary from "../ErrorBoundary";

type LayerFeature = {
  attributes: Record<string, unknown>;
  geometry: Geometry | null;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pointToLayer(_feature: Feature, latlng: L.LatLng) {
  // Circle markers avoid Leaflet's default pin images (broken under Vite).
  return L.circleMarker(latlng, {
    radius: 7,
    color: "#007ac2",
    weight: 2,
    fillColor: "#007ac2",
    fillOpacity: 0.65,
  });
}

function onEachFeature(feature: Feature, layer: L.Layer) {
  const props = feature.properties ?? {};
  const prefer = ["place", "mag", "title", "name", "NAME", "Title"];
  const bits: string[] = [];
  for (const key of prefer) {
    if (props[key] != null && String(props[key]).trim()) {
      bits.push(`${escapeHtml(key)}: ${escapeHtml(String(props[key]))}`);
    }
  }
  if (bits.length === 0) {
    for (const [key, value] of Object.entries(props).slice(0, 3)) {
      bits.push(`${escapeHtml(key)}: ${escapeHtml(String(value))}`);
    }
  }
  if (bits.length > 0) {
    layer.bindPopup(bits.join("<br/>"));
  }
}

function FitGeoJson({ data }: { data: FeatureCollection | null }) {
  const map = useMap();
  useEffect(() => {
    if (!data || data.features.length === 0) return;
    const layer = L.geoJSON(data);
    try {
      const bounds = layer.getBounds();
      if (bounds.isValid()) {
        map.fitBounds(bounds.pad(0.15));
      }
    } finally {
      layer.remove();
    }
  }, [data, map]);
  return null;
}

export default function LayerQuery() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("earthquake");
  const [results, setResults] = useState<SearchItem[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [layerIndex, setLayerIndex] = useState(0);
  const [layerCount, setLayerCount] = useState(1);
  const [layerName, setLayerName] = useState("");
  const [describeSummary, setDescribeSummary] = useState<string | null>(null);
  const [fields, setFields] = useState<
    Array<{ name: string; alias: string; type: string }>
  >([]);
  const [where, setWhere] = useState("1=1");
  const [maxFeatures, setMaxFeatures] = useState(20);
  const [features, setFeatures] = useState<LayerFeature[]>([]);
  const [mapEpoch, setMapEpoch] = useState(0);
  const [searching, setSearching] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [querying, setQuerying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const searchGen = useRef(0);
  const queryGen = useRef(0);
  const describeGen = useRef(0);
  const selectedIdRef = useRef("");
  const layerIndexRef = useRef(0);
  const searchAbort = useRef<AbortController | null>(null);
  const queryAbort = useRef<AbortController | null>(null);
  const describeAbort = useRef<AbortController | null>(null);
  const demoKeyRef = useRef<string | null>(null);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    layerIndexRef.current = layerIndex;
  }, [layerIndex]);

  useEffect(() => {
    return () => {
      searchAbort.current?.abort();
      queryAbort.current?.abort();
      describeAbort.current?.abort();
      searchGen.current += 1;
      queryGen.current += 1;
      describeGen.current += 1;
    };
  }, []);

  function invalidateQuery() {
    queryAbort.current?.abort();
    queryGen.current += 1;
    setFeatures([]);
    setQuerying(false);
  }

  function clearDescribeChrome(resetIndex = false) {
    setLayerName("");
    setFields([]);
    setLayerCount(1);
    if (resetIndex) setLayerIndex(0);
    setDescribeSummary(null);
  }

  async function loadDescribe(itemId: string, index = 0) {
    describeAbort.current?.abort();
    const controller = new AbortController();
    describeAbort.current = controller;
    const myGen = ++describeGen.current;

    setDescribing(true);
    try {
      const meta = await api.describeLayer(itemId, index, controller.signal);
      if (myGen !== describeGen.current) return;
      if (itemId !== selectedIdRef.current) return;
      setLayerName(meta.layer_name);
      setFields(meta.fields);
      setLayerCount(Math.max(1, meta.layer_count || 1));
      setLayerIndex(meta.layer_index);
      const summary = `${meta.item_title} · ${meta.layer_name} · ${meta.geometry_type ?? "geometry"}`;
      setDescribeSummary(summary);
      setInfo(summary);
    } catch (err) {
      if (isAbortError(err) || myGen !== describeGen.current) return;
      invalidateQuery();
      clearDescribeChrome(false);
      setError(err instanceof Error ? err.message : "Failed to describe layer");
    } finally {
      if (myGen === describeGen.current) setDescribing(false);
    }
  }

  async function runLayerQuery(opts: {
    itemId: string;
    layerIndex: number;
    summary: string;
    where?: string;
    maxFeatures?: number;
  }) {
    queryAbort.current?.abort();
    const controller = new AbortController();
    queryAbort.current = controller;
    const myGen = ++queryGen.current;
    const itemId = opts.itemId;
    const index = opts.layerIndex;
    const whereClause = (opts.where ?? where).trim().slice(0, 300) || "1=1";
    const max = opts.maxFeatures ?? maxFeatures;

    setQuerying(true);
    setError(null);

    try {
      const data = await api.queryLayer(
        {
          item_id: itemId,
          where: whereClause,
          max_features: max,
          layer_index: index,
        },
        controller.signal,
      );
      if (myGen !== queryGen.current) return;
      if (
        itemId !== selectedIdRef.current ||
        index !== layerIndexRef.current ||
        data.item_id !== itemId
      ) {
        return;
      }
      const rows: LayerFeature[] = data.features.map((f) => ({
        attributes: f.attributes ?? {},
        geometry: (f.geometry as Geometry | null) ?? null,
      }));
      setFeatures(rows);
      setMapEpoch((n) => n + 1);
      if (data.count === 0) {
        setInfo("Query returned no features. Try where = 1=1.");
      } else {
        setInfo(`${opts.summary} · ${data.count} feature(s)`);
      }
    } catch (err) {
      if (isAbortError(err) || myGen !== queryGen.current) return;
      setFeatures([]);
      setInfo(opts.summary);
      setError(err instanceof Error ? err.message : "Query failed");
    } finally {
      if (myGen === queryGen.current) setQuerying(false);
    }
  }

  async function runSearch(opts?: {
    query?: string;
    thenQuery?: boolean;
  }) {
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const myGen = ++searchGen.current;

    invalidateQuery();
    describeAbort.current?.abort();
    describeGen.current += 1;
    setDescribing(false);

    const nextQuery = (opts?.query ?? query).trim().slice(0, 200) || "feature";
    setQuery(nextQuery);
    setSearching(true);
    setError(null);
    setInfo(null);
    setResults([]);
    setSelectedId("");
    clearDescribeChrome(true);

    try {
      const data = await api.search(
        nextQuery,
        "Feature Service",
        10,
        controller.signal,
      );
      if (myGen !== searchGen.current) return;
      invalidateQuery();
      setResults(data.results);
      if (data.results.length === 0) {
        setInfo("No Feature Services found. Try another search term.");
        return;
      }
      const first = data.results[0];
      if (!first) return;

      setSelectedId(first.id);
      selectedIdRef.current = first.id;

      describeAbort.current?.abort();
      const describeController = new AbortController();
      describeAbort.current = describeController;
      const describeMyGen = ++describeGen.current;
      setDescribing(true);

      try {
        const meta = await api.describeLayer(
          first.id,
          0,
          describeController.signal,
        );
        if (describeMyGen !== describeGen.current) return;
        if (first.id !== selectedIdRef.current) return;
        setLayerName(meta.layer_name);
        setFields(meta.fields);
        setLayerCount(Math.max(1, meta.layer_count || 1));
        setLayerIndex(meta.layer_index);
        layerIndexRef.current = meta.layer_index;
        const summary = `${meta.item_title} · ${meta.layer_name} · ${meta.geometry_type ?? "geometry"}`;
        setDescribeSummary(summary);
        setInfo(summary);

        if (opts?.thenQuery) {
          await runLayerQuery({
            itemId: first.id,
            layerIndex: meta.layer_index,
            summary,
            where: "1=1",
          });
        }
      } catch (err) {
        if (isAbortError(err) || describeMyGen !== describeGen.current) return;
        invalidateQuery();
        clearDescribeChrome(false);
        setError(
          err instanceof Error ? err.message : "Failed to describe layer",
        );
      } finally {
        if (describeMyGen === describeGen.current) setDescribing(false);
      }
    } catch (err) {
      if (isAbortError(err) || myGen !== searchGen.current) return;
      setResults([]);
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      if (myGen === searchGen.current) setSearching(false);
    }
  }

  async function onSearch(e?: FormEvent) {
    e?.preventDefault();
    await runSearch();
  }

  useEffect(() => {
    const qParam = searchParams.get("q");
    const shouldRun = searchParams.get("run") === "1";

    if (qParam != null) setQuery(qParam.slice(0, 200));

    if (!shouldRun) return;

    const demoKey = searchParams.toString();
    if (demoKeyRef.current === demoKey) return;
    demoKeyRef.current = demoKey;

    const nextQuery = (qParam ?? "earthquake").trim().slice(0, 200);
    const next = new URLSearchParams(searchParams);
    next.delete("run");
    setSearchParams(next, { replace: true });

    void runSearch({ query: nextQuery, thenQuery: true });
    // Intentionally only react to URL changes for one-click demos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, setSearchParams]);

  async function onSelectItem(itemId: string) {
    // Allow re-clicking the same row to retry a failed describe.
    invalidateQuery();
    setSelectedId(itemId);
    setError(null);
    clearDescribeChrome(true);
    setInfo(null);
    await loadDescribe(itemId, 0);
  }

  async function onLayerIndexChange(nextIndex: number) {
    if (!selectedId || nextIndex === layerIndex) return;
    invalidateQuery();
    setLayerIndex(nextIndex);
    setError(null);
    setInfo(null);
    setDescribeSummary(null);
    setLayerName("");
    setFields([]);
    await loadDescribe(selectedId, nextIndex);
  }

  async function onQuery(e?: FormEvent) {
    e?.preventDefault();
    if (!selectedId || searching || describing || !describeSummary) {
      setError("Select a Feature Service and wait for layer metadata first.");
      return;
    }
    await runLayerQuery({
      itemId: selectedId,
      layerIndex,
      summary: describeSummary,
    });
  }

  const displayFields = useMemo(() => {
    if (fields.length > 0) return fields.slice(0, 5).map((f) => f.name);
    const first = features[0];
    if (!first) return [] as string[];
    return Object.keys(first.attributes).slice(0, 5);
  }, [fields, features]);

  const geoJson = useMemo<FeatureCollection | null>(() => {
    const withGeom = features.filter((f) => f.geometry);
    if (withGeom.length === 0) return null;
    return {
      type: "FeatureCollection",
      features: withGeom.map((f, index) => ({
        type: "Feature" as const,
        id: index,
        properties: f.attributes,
        geometry: f.geometry as Geometry,
      })),
    };
  }, [features]);

  const mapKey = `${selectedId}-${layerIndex}-${mapEpoch}`;
  const busy = searching || describing || querying;
  const canQuery = Boolean(selectedId && describeSummary && !searching);

  return (
    <section className="page">
      <h1>Layer Query</h1>
      <p className="lede">
        Search public Feature Services and run{" "}
        <code>FeatureLayer.query()</code> — results appear in a table and on the
        map.
      </p>

      <form className="toolbar" onSubmit={onSearch}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value.slice(0, 200))}
          placeholder="Search Feature Services (e.g. earthquake, parks)"
          aria-label="Feature service search"
          maxLength={200}
        />
        <button type="submit" disabled={searching}>
          {searching ? "Searching…" : "Find layers"}
        </button>
      </form>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {info && (
        <div className="alert info" role="status">
          {info}
        </div>
      )}

      {results.length > 0 && (
        <div className="table-wrap">
          <table className="results-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Owner</th>
                <th>Modified</th>
              </tr>
            </thead>
            <tbody>
              {results.map((item) => (
                <tr
                  key={item.id}
                  className={item.id === selectedId ? "selected" : ""}
                  onClick={() => {
                    if (!searching) void onSelectItem(item.id);
                  }}
                  onKeyDown={(e) => {
                    if (searching) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void onSelectItem(item.id);
                    }
                  }}
                  tabIndex={searching ? -1 : 0}
                  role="button"
                  aria-pressed={item.id === selectedId}
                  aria-disabled={searching}
                >
                  <td>{item.title}</td>
                  <td>{item.owner}</td>
                  <td>{formatDate(item.modified)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {describing && selectedId && !searching && (
        <div className="alert info" role="status">
          Loading layer metadata…
        </div>
      )}

      {canQuery && (
        <form className="toolbar stacked" onSubmit={onQuery}>
          {layerCount > 1 && (
            <label className="slider-label">
              Layer index: {layerIndex} / {layerCount - 1}
              <input
                type="range"
                min={0}
                max={layerCount - 1}
                value={layerIndex}
                disabled={busy}
                onChange={(e) =>
                  void onLayerIndexChange(Number(e.target.value))
                }
              />
            </label>
          )}
          <label className="slider-label">
            SQL where clause
            <input
              value={where}
              onChange={(e) => setWhere(e.target.value.slice(0, 300))}
              placeholder="e.g. 1=1 or STATE = &apos;CA&apos;"
              maxLength={300}
              disabled={busy}
            />
          </label>
          <label className="slider-label">
            Max features: {maxFeatures}
            <input
              type="range"
              min={5}
              max={50}
              value={maxFeatures}
              disabled={busy}
              onChange={(e) => setMaxFeatures(Number(e.target.value))}
            />
          </label>
          <button type="submit" disabled={busy}>
            {querying ? "Querying…" : `Query ${layerName || "layer"}`}
          </button>
        </form>
      )}

      {features.length > 0 && (
        <>
          <div className="export-actions">
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  "layer-query-features.csv",
                  features.map((f) => f.attributes),
                )
              }
            >
              Download CSV
            </button>
            <button
              type="button"
              disabled={!geoJson}
              title={
                geoJson
                  ? "Download features with geometry as GeoJSON"
                  : "No geometries to export"
              }
              onClick={() => {
                if (geoJson) {
                  downloadGeoJson("layer-query-features.geojson", geoJson);
                }
              }}
            >
              Download GeoJSON
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {displayFields.map((name) => (
                    <th key={name}>{name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {features.map((feature, index) => (
                  <tr key={index}>
                    {displayFields.map((name) => (
                      <td key={name}>
                        {String(feature.attributes[name] ?? "—")}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {geoJson ? (
            <div className="panel">
              <h2>
                Result map ({geoJson.features.length} of {features.length} with
                geometry)
              </h2>
              <div className="leaflet-wrap">
                <ErrorBoundary
                  resetKeys={[mapKey]}
                  onReset={() => {
                    setFeatures([]);
                    setMapEpoch((n) => n + 1);
                  }}
                >
                  <MapContainer
                    key={mapKey}
                    center={[20, 0]}
                    zoom={2}
                    style={{ height: "100%", width: "100%" }}
                    scrollWheelZoom
                  >
                    <TileLayer
                      attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                      url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                    />
                    <FitGeoJson data={geoJson} />
                    <GeoJSON
                      key={mapKey}
                      data={geoJson}
                      pointToLayer={pointToLayer}
                      onEachFeature={onEachFeature}
                      style={{
                        color: "#007ac2",
                        weight: 2,
                        fillOpacity: 0.25,
                      }}
                    />
                  </MapContainer>
                </ErrorBoundary>
              </div>
            </div>
          ) : (
            <div className="alert info" role="status">
              Query returned {features.length} feature(s) without drawable
              geometry.
            </div>
          )}
        </>
      )}
    </section>
  );
}
