# ArcGIS Python API — Sample Web App

[![CI](https://github.com/suadarzimanli/ArcGISPythonAPI/actions/workflows/ci.yml/badge.svg)](https://github.com/suadarzimanli/ArcGISPythonAPI/actions/workflows/ci.yml)

A **demo application** for the [ArcGIS API for Python](https://developers.arcgis.com/python/): portal search, feature-layer queries on a map, and forward/reverse geocoding, behind a small **React** UI and a **FastAPI** backend.

The app is a browser over live ArcGIS Online calls made by the Python API on the server. It is not a hosted GIS platform and not a substitute for ArcGIS Pro or Enterprise workflows. Anonymous mode uses **public ArcGIS Online content**; private organisation items need credentials.

| Link | URL |
|--|--|
| **Live UI** | https://suadarzimanli.github.io/ArcGISPythonAPI/ |
| **API (Render free tier)** | https://arcgis-python-api-backend.onrender.com/docs |

The hosted API sleeps when idle; the first request after a pause can take 30–60 s. The UI shows **Waking API…** and retries on its own.

---

## Application

| Route | What it demonstrates |
|--|--|
| `/` | Dashboard: connection status and one-click samples |
| `/search` | `GIS.content.search()`: maps, layers and apps, with a Web Map preview |
| `/layers` | `FeatureLayer.query()`: attribute table and Leaflet map, CSV / GeoJSON download |
| `/geocode` | `geocode()` / `reverse_geocode()`: address search and map click |
| `/about` | Project overview |

Direct links such as `/search?q=wildfire&type=Web%20Map&run=1`, `/layers?q=earthquake&run=1` and `/geocode?address=380%20New%20York%20Street%2C%20Redlands%2C%20CA&run=1` open a page and run the sample.

**Geocoding results are for display only.** Requests use `for_storage=False`, and Esri's terms do not allow storing such results, so the geocoding page has no export.

---

## How the backend behaves under load

- **Session pool.** An ArcGIS `GIS` object is not thread-safe, so each session handles one call at a time. The backend keeps a small pool of sessions (`GIS_POOL_SIZE`, default 3). A slow layer query occupies one session while other visitors use the rest. When every session stays busy for `GIS_POOL_WAIT_SECONDS` (default 20), the API answers **503**.
- **Timeouts.** Calls time out after 30 s (layer queries after 45 s) with **504**. A session that timed out or lost authentication is discarded and reconnects on next use.
- **Rate limits.** At most 60 requests per minute per client (`RATE_LIMIT_PER_MINUTE`) and 600 in total (`GLOBAL_RATE_LIMIT_PER_MINUTE`), answered with **429** and `Retry-After`. `/api/health` is not limited.
- **Reconnecting is an operator action.** `POST /api/connection/refresh` rebuilds all sessions and reloads settings. It only works from localhost or with `ALLOW_CONNECTION_REFRESH=true`; on the public demo the sidebar button only re-checks the connection.
- **Input checks.** Item ids must be alphanumeric (8–64), where clauses are limited to 300 characters without `;`, `--` or `/*`, and result sizes are capped (50 items / 50 features).

| Variable | Default | Purpose |
|--|--|--|
| `ARCGIS_PORTAL_URL` | `https://www.arcgis.com` | Portal to connect to |
| `ARCGIS_USERNAME`, `ARCGIS_PASSWORD` | empty | Optional; both required for org content |
| `ALLOWED_ORIGINS` | — | Extra CORS origins, comma-separated |
| `GIS_POOL_SIZE` / `GIS_POOL_WAIT_SECONDS` | 3 / 20 | Session pool |
| `RATE_LIMIT_PER_MINUTE` / `GLOBAL_RATE_LIMIT_PER_MINUTE` | 60 / 600 | Rate limits (0 disables) |
| `TRUST_PROXY_HEADERS` | off (on when Render sets `RENDER`) | Use `X-Forwarded-For` for the client address |
| `ALLOW_CONNECTION_REFRESH` | off | Allow the refresh endpoint from anywhere |

---

## Run locally

```powershell
# Terminal 1: FastAPI on port 8010
.\scripts\start-backend.ps1

# Terminal 2: Vite on port 5173
.\scripts\start-frontend.ps1
```

Or manually:

```powershell
python -m venv .venv
.\.venv\Scripts\activate
python -m pip install -r requirements.txt
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8010

cd frontend
npm ci
npm run dev
```

- UI: http://localhost:5173 · API docs: http://localhost:8010/docs
- Liveness: `/api/health` · Readiness (checks ArcGIS): `/api/ready`

Optional credentials: `copy .env.example .env` and set the ArcGIS Online username **and** password. A free developer account: https://developers.arcgis.com/sign-up/. Do not expose a backend with credentials publicly: it acts with that account.

### Tests

```powershell
pip install pytest httpx
python -m pytest -q          # offline: ArcGIS sessions are faked
cd frontend; npm run lint; npm run build
```

[`ci.yml`](.github/workflows/ci.yml) runs both on every push.

---

## Deploy

- **Frontend (GitHub Pages).** A push to `main` runs [`pages.yml`](.github/workflows/pages.yml). The build reads the repository variable `VITE_API_BASE` (the backend URL, no trailing slash). Every route gets its own `index.html`, so direct links answer 200.
- **Backend (Render free tier).** In Render, choose **New → Blueprint** and connect this repository ([`render.yaml`](render.yaml)). Leave the credentials empty for an anonymous public demo.

---

## Architecture

```text
Browser (React / TypeScript / Leaflet)
        ↓  HTTP /api/*
FastAPI (backend/main.py): validation, rate limits, session pool
        ↓
GISService (src/gis_service.py): ArcGIS calls, timeouts, session handling
        ↓
ArcGIS API for Python (arcgis) → ArcGIS Online
```

The `arcgis` package is used only on the backend; the frontend calls the HTTP API.

| UI / API route | `GISService` method | ArcGIS API for Python |
|--|--|--|
| `GET /api/connection` | `connection_info()` | `GIS(...)`, `gis.users.me` |
| `GET /api/search` | `search_items()` | `GIS.content.search()` |
| `GET /api/items/{id}` | `get_item_details()` | `GIS.content.get()` |
| `GET /api/layers/{id}/describe` | `describe_feature_layer()` | `Item.layers`, layer properties |
| `POST /api/layers/query` | `query_feature_layer()` | `FeatureLayer.query()` → GeoJSON |
| `POST /api/geocode` | `geocode_address()` | `geocode()`, `get_geocoders()` |
| `POST /api/geocode/reverse` | `reverse_geocode_point()` | `reverse_geocode()` |

```
backend/main.py        FastAPI routes, pool, rate limiter
src/config.py          Portal and credential settings
src/gis_service.py     ArcGIS API for Python wrapper
tests/                 Offline API and geometry tests
frontend/              Vite + React + TypeScript + Leaflet
scripts/               Local start scripts (PowerShell)
```

---

## Licence and citation

Code: **MIT** ([LICENSE](LICENSE)). Cite with [CITATION.cff](CITATION.cff).

Esri, ArcGIS and related products are trademarks of Esri. Use of the ArcGIS API for Python, ArcGIS Online and its geocoding service is subject to [Esri's terms](https://www.esri.com/en-us/legal/terms/full-master-agreement); public portal items keep their own licences and attribution.
