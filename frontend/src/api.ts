export interface ConnectionInfo {
  portal_url: string;
  authenticated: boolean;
  credentials_configured: boolean;
  config_warning: string | null;
  username: string | null;
  full_name: string | null;
  org_id: string | null;
  org_name: string;
  /** Reconnecting is an operator action; the public demo only re-checks. */
  refresh_allowed?: boolean;
}

export interface SearchItem {
  id: string;
  title: string;
  type: string;
  type_label: string;
  owner: string;
  modified: string | null;
  thumbnail: string | null;
}

export interface ItemDetails {
  id: string;
  title: string;
  type: string;
  type_label: string;
  owner: string;
  description: string;
  tags: string[];
  url: string | null;
  thumbnail: string | null;
  created: string | null;
  modified: string | null;
  num_views: number | null;
  embed_url: string | null;
}

export interface GeocodeResult {
  address: string;
  score: number | null;
  latitude: number;
  longitude: number;
}

export class ApiError extends Error {
  status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

function formatErrorDetail(detail: unknown, fallback: string): string {
  if (typeof detail === "string" && detail.trim()) {
    return detail.slice(0, 300);
  }
  if (Array.isArray(detail)) {
    const parts = detail
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && "msg" in entry) {
          return String((entry as { msg: unknown }).msg);
        }
        return null;
      })
      .filter(Boolean) as string[];
    if (parts.length) return parts.join("; ").slice(0, 300);
  }
  return fallback;
}

const ALLOWED_EMBED_HOSTS = [
  "www.arcgis.com",
  "arcgis.com",
  "doc.arcgis.com",
];

/** Outbound links / thumbnails: Esri + ArcGIS CDN hosts. */
const ALLOWED_LINK_HOSTS = ["arcgis.com", "esri.com", "arcgisonline.com"];

export function isSafeHttpUrl(
  url: string,
  allowedHosts?: string[],
): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    if (!allowedHosts || allowedHosts.length === 0) {
      return true;
    }
    return allowedHosts.some(
      (host) =>
        parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
    );
  } catch {
    return false;
  }
}

function matchesPortalHost(url: string, portalUrl?: string | null): boolean {
  if (!portalUrl) return false;
  try {
    const parsed = new URL(url);
    const portalHost = new URL(portalUrl).hostname;
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname === portalHost
    );
  } catch {
    return false;
  }
}

/** Outbound item links: ArcGIS/Esri hosts or the connected portal. */
export function isSafeExternalLink(
  url: string,
  portalUrl?: string | null,
): boolean {
  return (
    isSafeHttpUrl(url, ALLOWED_LINK_HOSTS) || matchesPortalHost(url, portalUrl)
  );
}

/** Item thumbnails: same host policy as outbound links. */
export function isSafeThumbnailUrl(
  url: string,
  portalUrl?: string | null,
): boolean {
  return isSafeExternalLink(url, portalUrl);
}

/**
 * Map Viewer embeds: allowlisted ArcGIS hosts, or the connected portal host.
 * Path-only wildcards are intentionally rejected.
 */
export function isSafeArcGisUrl(
  url: string,
  portalUrl?: string | null,
): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const isMapViewer = parsed.pathname.includes("/apps/mapviewer");
    if (!isMapViewer) {
      return false;
    }
    if (isSafeHttpUrl(url, ALLOWED_EMBED_HOSTS)) {
      return true;
    }
    if (portalUrl) {
      const portalHost = new URL(portalUrl).hostname;
      if (parsed.hostname === portalHost) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function getApiBase(): string {
  return String(import.meta.env.VITE_API_BASE || "").replace(/\/$/, "");
}

/** True when the static GitHub Pages build has no hosted API URL baked in. */
export function isGithubPagesWithoutApi(): boolean {
  if (getApiBase()) return false;
  if (typeof window === "undefined") return false;
  return window.location.hostname.endsWith("github.io");
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Local dev: relative /api (Vite proxy). Pages: set VITE_API_BASE to your hosted API.
  const apiRoot = getApiBase();
  const url = path.startsWith("http") ? path : `${apiRoot}${path}`;

  if (isGithubPagesWithoutApi()) {
    throw new ApiError(
      "GitHub Pages hosts the UI only. Deploy the FastAPI backend (README → Deploy), set repo Variable VITE_API_BASE to that URL, then re-run the Pages workflow.",
      0,
    );
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(
      apiRoot
        ? `Cannot reach the API at ${apiRoot}. The host may be waking from sleep (30–60s), or CORS may block this site.`
        : "Cannot reach the API. Make sure the FastAPI backend is running on port 8010.",
      0,
    );
  }

  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    if (!apiRoot && (response.status === 404 || response.status === 405)) {
      detail =
        "No API on this host. Run the backend locally, or set VITE_API_BASE for the Pages build.";
    } else {
      try {
        const body: unknown = await response.json();
        if (body && typeof body === "object" && "detail" in body) {
          detail = formatErrorDetail(
            (body as { detail: unknown }).detail,
            detail,
          );
        }
      } catch {
        // ignore parse errors
      }
    }
    throw new ApiError(detail, response.status);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError("Invalid JSON from API", response.status);
  }
}

export const api = {
  getConnection: (signal?: AbortSignal) =>
    request<ConnectionInfo>("/api/connection", { signal }),
  refreshConnection: (signal?: AbortSignal) =>
    request<ConnectionInfo>("/api/connection/refresh", {
      method: "POST",
      signal,
    }),
  search: (
    q: string,
    itemType: string,
    maxResults: number,
    signal?: AbortSignal,
  ) => {
    const params = new URLSearchParams({
      q,
      item_type: itemType,
      max_results: String(maxResults),
    });
    return request<{ count: number; results: SearchItem[] }>(
      `/api/search?${params.toString()}`,
      { signal },
    );
  },
  getItem: (id: string, signal?: AbortSignal) =>
    request<ItemDetails>(`/api/items/${encodeURIComponent(id)}`, { signal }),
  geocode: (address: string, maxLocations: number, signal?: AbortSignal) =>
    request<{ count: number; results: GeocodeResult[] }>("/api/geocode", {
      method: "POST",
      body: JSON.stringify({ address, max_locations: maxLocations }),
      signal,
    }),
  reverseGeocode: (
    longitude: number,
    latitude: number,
    signal?: AbortSignal,
  ) =>
    request<{
      address: string;
      latitude: number;
      longitude: number;
      details: Record<string, unknown>;
    }>("/api/geocode/reverse", {
      method: "POST",
      body: JSON.stringify({ longitude, latitude }),
      signal,
    }),
  describeLayer: (itemId: string, layerIndex = 0, signal?: AbortSignal) =>
    request<{
      item_id: string;
      item_title: string;
      layer_index: number;
      layer_name: string;
      geometry_type: string | null;
      fields: Array<{ name: string; alias: string; type: string }>;
      layer_count: number;
    }>(
      `/api/layers/${encodeURIComponent(itemId)}/describe?layer_index=${layerIndex}`,
      { signal },
    ),
  queryLayer: (
    payload: {
      item_id: string;
      where: string;
      max_features: number;
      layer_index: number;
    },
    signal?: AbortSignal,
  ) =>
    request<{
      item_id: string;
      layer_index: number;
      where: string;
      count: number;
      features: Array<{
        attributes: Record<string, unknown>;
        geometry: {
          type: string;
          coordinates: unknown;
        } | null;
      }>;
    }>("/api/layers/query", {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    }),
};

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString();
}

export function formatPortalHost(portalUrl: string | null | undefined): string {
  if (!portalUrl) return "—";
  try {
    return new URL(portalUrl).host;
  } catch {
    return portalUrl.replace(/^https?:\/\//i, "");
  }
}
