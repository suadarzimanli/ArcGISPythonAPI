import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  api,
  formatDate,
  isAbortError,
  isSafeArcGisUrl,
  isSafeExternalLink,
  isSafeThumbnailUrl,
  type ItemDetails,
  type SearchItem,
} from "../api";
import { useConnection } from "../ConnectionContext";

const ITEM_TYPES = [
  "All",
  "Web Map",
  "Feature Service",
  "Web Mapping Application",
  "Dashboard",
] as const;

type ItemTypeOption = (typeof ITEM_TYPES)[number];

function isItemTypeOption(value: string): value is ItemTypeOption {
  return (ITEM_TYPES as readonly string[]).includes(value);
}

function clampMaxResults(value: number): number {
  if (!Number.isFinite(value)) return 12;
  return Math.min(50, Math.max(1, Math.round(value)));
}

export default function PortalSearch() {
  const { info } = useConnection();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("wildfire");
  const [itemType, setItemType] = useState<ItemTypeOption>("Web Map");
  const [maxResults, setMaxResults] = useState(12);
  const [results, setResults] = useState<SearchItem[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [details, setDetails] = useState<ItemDetails | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thumbBroken, setThumbBroken] = useState(false);

  const searchAbort = useRef<AbortController | null>(null);
  const detailAbort = useRef<AbortController | null>(null);
  const searchGen = useRef(0);
  const detailGen = useRef(0);
  const demoKeyRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      searchAbort.current?.abort();
      detailAbort.current?.abort();
      searchGen.current += 1;
      detailGen.current += 1;
    };
  }, []);

  async function loadDetails(id: string) {
    detailAbort.current?.abort();
    const controller = new AbortController();
    detailAbort.current = controller;
    const myGen = ++detailGen.current;

    setSelectedId(id);
    setDetails(null);
    setLoadingDetails(true);
    setThumbBroken(false);
    setError(null);

    try {
      const item = await api.getItem(id, controller.signal);
      if (myGen !== detailGen.current) return;
      setDetails(item);
    } catch (err) {
      if (isAbortError(err) || myGen !== detailGen.current) return;
      setDetails(null);
      setError(err instanceof Error ? err.message : "Failed to load item");
    } finally {
      if (myGen === detailGen.current) {
        setLoadingDetails(false);
      }
    }
  }

  async function runSearch(opts?: {
    query?: string;
    itemType?: ItemTypeOption;
    maxResults?: number;
  }) {
    searchAbort.current?.abort();
    detailAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const myGen = ++searchGen.current;
    detailGen.current += 1;

    const nextQuery = (opts?.query ?? query).trim().slice(0, 200);
    const nextType = opts?.itemType ?? itemType;
    const capped = clampMaxResults(opts?.maxResults ?? maxResults);

    setQuery(nextQuery);
    setItemType(nextType);
    setMaxResults(capped);
    setSearching(true);
    setHasSearched(true);
    setError(null);
    setResults([]);
    setDetails(null);
    setSelectedId("");
    setThumbBroken(false);

    try {
      const data = await api.search(
        nextQuery,
        nextType,
        capped,
        controller.signal,
      );
      if (myGen !== searchGen.current) return;
      setResults(data.results);
      setSearching(false);
      if (data.results.length > 0) {
        const first = data.results[0];
        if (first) await loadDetails(first.id);
      }
    } catch (err) {
      if (isAbortError(err) || myGen !== searchGen.current) return;
      setResults([]);
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      if (myGen === searchGen.current) {
        setSearching(false);
      }
    }
  }

  async function onSearch(e?: FormEvent) {
    e?.preventDefault();
    await runSearch();
  }

  useEffect(() => {
    const qParam = searchParams.get("q");
    const typeParam = searchParams.get("type");
    const maxParam = searchParams.get("max");
    const shouldRun = searchParams.get("run") === "1";

    if (qParam != null) setQuery(qParam.slice(0, 200));
    if (typeParam && isItemTypeOption(typeParam)) setItemType(typeParam);
    if (maxParam != null) {
      const n = Number(maxParam);
      if (Number.isFinite(n)) setMaxResults(clampMaxResults(n));
    }

    if (!shouldRun) return;

    const demoKey = searchParams.toString();
    if (demoKeyRef.current === demoKey) return;
    demoKeyRef.current = demoKey;

    const nextType =
      typeParam && isItemTypeOption(typeParam) ? typeParam : "Web Map";
    const nextMax =
      maxParam != null && Number.isFinite(Number(maxParam))
        ? clampMaxResults(Number(maxParam))
        : 12;
    const nextQuery = (qParam ?? "wildfire").trim().slice(0, 200);

    const next = new URLSearchParams(searchParams);
    next.delete("run");
    setSearchParams(next, { replace: true });

    void runSearch({
      query: nextQuery,
      itemType: nextType,
      maxResults: nextMax,
    });
    // Intentionally only react to URL changes for one-click demos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, setSearchParams]);

  function onRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, id: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void loadDetails(id);
    }
  }

  const portalUrl = info?.portal_url;
  const safeUrl =
    details?.url && isSafeExternalLink(details.url, portalUrl)
      ? details.url
      : null;
  const safeEmbed =
    details?.embed_url && isSafeArcGisUrl(details.embed_url, portalUrl)
      ? details.embed_url
      : null;
  const safeThumb =
    details?.thumbnail && isSafeThumbnailUrl(details.thumbnail, portalUrl)
      ? details.thumbnail
      : null;

  return (
    <section className="page">
      <h1>Portal Search</h1>
      <p className="lede">
        Search ArcGIS Online for maps, layers, and apps using{" "}
        <code>GIS.content.search()</code>.
      </p>

      <form className="toolbar" onSubmit={onSearch}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. parks, population, wildfire"
          aria-label="Search query"
        />
        <select
          value={itemType}
          onChange={(e) => setItemType(e.target.value as ItemTypeOption)}
          aria-label="Item type"
        >
          {ITEM_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={1}
          max={50}
          value={maxResults}
          onChange={(e) => {
            const n = Number(e.target.value);
            setMaxResults(Number.isFinite(n) ? clampMaxResults(n) : 1);
          }}
          title="Max results"
          aria-label="Max results"
        />
        <button type="submit" disabled={searching}>
          {searching ? "Searching…" : "Search"}
        </button>
      </form>

      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}

      {!hasSearched && !searching && (
        <div className="alert info" role="status">
          Run a search to see results. Try <code>wildfire</code> as a Web Map.
        </div>
      )}

      {hasSearched && !searching && results.length === 0 && !error && (
        <div className="alert info" role="status">
          No items found. Try a broader query or change the item type.
        </div>
      )}

      {results.length > 0 && (
        <>
          <div className="table-wrap">
            <table className="results-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Type</th>
                  <th>Owner</th>
                  <th>Modified</th>
                </tr>
              </thead>
              <tbody>
                {results.map((item) => (
                  <tr
                    key={item.id}
                    className={item.id === selectedId ? "selected" : ""}
                    onClick={() => void loadDetails(item.id)}
                    onKeyDown={(e) => onRowKeyDown(e, item.id)}
                    tabIndex={0}
                    role="button"
                    aria-pressed={item.id === selectedId}
                  >
                    <td>{item.title}</td>
                    <td>{item.type_label}</td>
                    <td>{item.owner}</td>
                    <td>{formatDate(item.modified)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {loadingDetails && !details && (
            <div className="alert info" role="status">
              Loading item details…
            </div>
          )}

          {details && (
            <div
              className={`detail-grid ${loadingDetails ? "is-busy" : ""}`}
              aria-busy={loadingDetails}
            >
              <aside className="panel">
                {safeThumb && !thumbBroken ? (
                  <img
                    src={safeThumb}
                    alt={details.title}
                    className="thumb"
                    referrerPolicy="no-referrer"
                    onError={(event) => {
                      if (event.currentTarget.src === safeThumb) {
                        setThumbBroken(true);
                      }
                    }}
                  />
                ) : (
                  <div className="thumb placeholder">No thumbnail</div>
                )}
                <h2>{details.title}</h2>
                <p>
                  <strong>Type:</strong> {details.type_label}{" "}
                  <span className="muted-inline">({details.type})</span>
                </p>
                <p>
                  <strong>Owner:</strong> {details.owner}
                </p>
                <p>
                  <strong>Modified:</strong> {formatDate(details.modified)}
                </p>
                {typeof details.num_views === "number" && (
                  <p>
                    <strong>Views:</strong> {details.num_views}
                  </p>
                )}
                {details.tags.length > 0 && (
                  <p>
                    <strong>Tags:</strong> {details.tags.join(", ")}
                  </p>
                )}
                {safeUrl && (
                  <a
                    className="button-link"
                    href={safeUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open in ArcGIS
                  </a>
                )}
              </aside>
              <div className="panel">
                <h3>Description</h3>
                <p className="desc">{details.description}</p>
                {safeEmbed ? (
                  <>
                    <h3>Map preview</h3>
                    <iframe
                      title="ArcGIS Map Viewer"
                      src={safeEmbed}
                      className="map-frame"
                      loading="lazy"
                      referrerPolicy="no-referrer-when-downgrade"
                      sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
                    />
                  </>
                ) : details.type === "Feature Service" ? (
                  <div className="alert info" role="status">
                    Feature layers can be used in analysis workflows; select a
                    Web Map for an embedded preview.
                  </div>
                ) : details.embed_url ? (
                  <div className="alert info" role="status">
                    Map preview URL was blocked for safety. Use Open in ArcGIS
                    instead.
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
