import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import L from "leaflet";
import {
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { useSearchParams } from "react-router-dom";
import { api, isAbortError, type GeocodeResult } from "../api";
import { downloadCsv } from "../download";
import ErrorBoundary from "../ErrorBoundary";

function isValidCoord(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function FitBounds({ results }: { results: GeocodeResult[] }) {
  const map = useMap();
  useEffect(() => {
    const points = results.filter(
      (r) => isValidCoord(r.latitude) && isValidCoord(r.longitude),
    );
    if (points.length === 0) return;
    const first = points[0];
    if (!first) return;
    if (points.length === 1) {
      map.setView([first.latitude, first.longitude], 13);
      return;
    }
    const bounds = L.latLngBounds(
      points.map((r) => [r.latitude, r.longitude] as [number, number]),
    );
    map.fitBounds(bounds.pad(0.25));
  }, [results, map]);
  return null;
}

function PanTo({ lat, lon }: { lat: number; lon: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView([lat, lon], Math.max(map.getZoom(), 12));
  }, [lat, lon, map]);
  return null;
}

function ClickReverse({
  enabled,
  onPick,
}: {
  enabled: boolean;
  onPick: (lat: number, lon: number) => void;
}) {
  useMapEvents({
    click(event) {
      if (!enabled) return;
      onPick(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

export default function Geocoding() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [address, setAddress] = useState("380 New York Street, Redlands, CA");
  const [maxLocations, setMaxLocations] = useState(3);
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [reverseResult, setReverseResult] = useState<{
    address: string;
    latitude: number;
    longitude: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [reverseLoading, setReverseLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(
    "Tip: click the map to reverse-geocode a location.",
  );
  const abortRef = useRef<AbortController | null>(null);
  const reverseAbort = useRef<AbortController | null>(null);
  const genRef = useRef(0);
  const reverseGen = useRef(0);
  const demoKeyRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      reverseAbort.current?.abort();
      genRef.current += 1;
      reverseGen.current += 1;
    };
  }, []);

  async function runGeocode(addressOverride?: string) {
    const cleaned = (addressOverride ?? address).trim().slice(0, 500);
    if (!cleaned) {
      setError("Please enter an address.");
      setInfo(null);
      setResults([]);
      return;
    }

    setAddress(cleaned);

    // Cancel any in-flight reverse so it cannot overwrite forward results.
    reverseAbort.current?.abort();
    reverseGen.current += 1;
    setReverseResult(null);
    setReverseLoading(false);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const myGen = ++genRef.current;

    setLoading(true);
    setError(null);
    setInfo(null);
    setResults([]);

    try {
      const data = await api.geocode(cleaned, maxLocations, controller.signal);
      if (myGen !== genRef.current) return;

      const valid = data.results.filter(
        (row) => isValidCoord(row.latitude) && isValidCoord(row.longitude),
      );
      setResults(valid);

      if (data.results.length > 0 && valid.length === 0) {
        setInfo("Geocoder returned results without usable coordinates.");
      } else if (valid.length === 0) {
        setInfo("No geocoding results found for that address.");
      } else {
        setInfo("Click the map to reverse-geocode any location.");
      }
    } catch (err) {
      if (isAbortError(err) || myGen !== genRef.current) return;
      setError(err instanceof Error ? err.message : "Geocoding failed");
      setResults([]);
    } finally {
      if (myGen === genRef.current) setLoading(false);
    }
  }

  async function onGeocode(e: FormEvent) {
    e.preventDefault();
    await runGeocode();
  }

  useEffect(() => {
    const addressParam = searchParams.get("address");
    const shouldRun = searchParams.get("run") === "1";

    if (addressParam != null) setAddress(addressParam.slice(0, 500));

    if (!shouldRun) return;

    const demoKey = searchParams.toString();
    if (demoKeyRef.current === demoKey) return;
    demoKeyRef.current = demoKey;

    const nextAddress = (
      addressParam ?? "380 New York Street, Redlands, CA"
    ).slice(0, 500);

    const next = new URLSearchParams(searchParams);
    next.delete("run");
    setSearchParams(next, { replace: true });

    void runGeocode(nextAddress);
    // Intentionally only react to URL changes for one-click demos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, setSearchParams]);

  async function onMapClick(lat: number, lon: number) {
    // Cancel forward geocode so a late response cannot clear the reverse marker.
    abortRef.current?.abort();
    genRef.current += 1;
    setLoading(false);

    reverseAbort.current?.abort();
    const controller = new AbortController();
    reverseAbort.current = controller;
    const myGen = ++reverseGen.current;

    setReverseLoading(true);
    setReverseResult(null);
    setError(null);
    setInfo(null);

    try {
      const data = await api.reverseGeocode(lon, lat, controller.signal);
      if (myGen !== reverseGen.current) return;
      setReverseResult({
        address: data.address,
        latitude: data.latitude,
        longitude: data.longitude,
      });
      setInfo(`Reverse geocode: ${data.address}`);
    } catch (err) {
      if (isAbortError(err) || myGen !== reverseGen.current) return;
      setReverseResult(null);
      setError(err instanceof Error ? err.message : "Reverse geocoding failed");
    } finally {
      if (myGen === reverseGen.current) setReverseLoading(false);
    }
  }

  // Remount only when forward result set identity changes — not on reverse clicks.
  const mapKey = useMemo(() => {
    if (results.length === 0) return "base-map";
    return results
      .map((r) => `${r.latitude.toFixed(5)},${r.longitude.toFixed(5)}`)
      .join("|");
  }, [results]);

  const firstResult = results[0];
  const center: [number, number] = firstResult
    ? [firstResult.latitude, firstResult.longitude]
    : [34.0572, -117.1957];

  return (
    <section className="page">
      <h1>Geocoding</h1>
      <p className="lede">
        Forward geocode with <code>geocode()</code>, or click the map to
        reverse-geocode with <code>reverse_geocode()</code>.
      </p>

      <form className="toolbar stacked" onSubmit={onGeocode}>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value.slice(0, 500))}
          placeholder="Enter a street address, city, or place name"
          aria-label="Address"
          maxLength={500}
        />
        <label className="slider-label">
          Maximum results: {maxLocations}
          <input
            type="range"
            min={1}
            max={10}
            value={maxLocations}
            onChange={(e) => setMaxLocations(Number(e.target.value))}
            aria-valuetext={`${maxLocations} results`}
          />
        </label>
        <button type="submit" disabled={loading || !address.trim()}>
          {loading ? "Geocoding…" : "Geocode"}
        </button>
      </form>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {reverseLoading ? (
        <div className="alert info" role="status">
          Looking up clicked location…
        </div>
      ) : (
        info && (
          <div className="alert info" role="status">
            {info}
          </div>
        )
      )}

      {results.length > 0 && (
        <>
          <div className="export-actions">
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  "geocode-results.csv",
                  results.map((row) => ({
                    address: row.address,
                    score: row.score ?? "",
                    latitude: row.latitude,
                    longitude: row.longitude,
                  })),
                )
              }
            >
              Download CSV
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Address</th>
                  <th>Score</th>
                  <th>Latitude</th>
                  <th>Longitude</th>
                </tr>
              </thead>
              <tbody>
                {results.map((row, i) => (
                  <tr
                    key={`${row.address}-${row.latitude}-${row.longitude}-${i}`}
                  >
                    <td>{row.address}</td>
                    <td>{row.score ?? "—"}</td>
                    <td>{row.latitude.toFixed(6)}</td>
                    <td>{row.longitude.toFixed(6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="panel">
        <h2>Map</h2>
        <div className="leaflet-wrap">
          <ErrorBoundary
            resetKeys={[mapKey]}
            onReset={() => {
              setReverseResult(null);
              setResults([]);
            }}
          >
            <MapContainer
              key={mapKey}
              center={center}
              zoom={13}
              style={{ height: "100%", width: "100%" }}
              scrollWheelZoom
            >
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <ClickReverse enabled={!reverseLoading} onPick={onMapClick} />
              {results.length > 0 && <FitBounds results={results} />}
              {reverseResult && (
                <PanTo
                  lat={reverseResult.latitude}
                  lon={reverseResult.longitude}
                />
              )}
              {results.map((row, i) => (
                <Marker
                  key={`${row.latitude}-${row.longitude}-${i}`}
                  position={[row.latitude, row.longitude]}
                >
                  <Popup>{row.address}</Popup>
                </Marker>
              ))}
              {reverseResult && (
                <Marker
                  position={[reverseResult.latitude, reverseResult.longitude]}
                >
                  <Popup>{reverseResult.address}</Popup>
                </Marker>
              )}
            </MapContainer>
          </ErrorBoundary>
        </div>
      </div>
    </section>
  );
}
