# ArcGIS Python API — Sample Web App

Interactive **demo application** for the [ArcGIS API for Python](https://developers.arcgis.com/python/): portal search, feature-layer queries on a map, and forward/reverse geocoding — behind a small **React** UI and a **FastAPI** backend.

The app is a **browser over live ArcGIS Online calls** made by the Python API on the server—not a hosted GIS platform, and not a substitute for ArcGIS Pro or full Enterprise workflows.

**Educational / demo project** — anonymous mode uses **public ArcGIS Online content**. Private org items need credentials in `.env`. Esri products, APIs, and portal content remain under Esri’s terms (see [License and citation](#license-and-citation)).

---

## Application

Run locally (see below). UI: **http://localhost:5173** · API docs: **http://localhost:8010/docs**

| Route | What it demonstrates |
|--|--|
| `/` | Dashboard — connection status and demo workflow |
| `/search` | `GIS.content.search()` — maps, layers, apps + Web Map preview |
| `/layers` | `FeatureLayer.query()` — table + Leaflet map |
| `/geocode` | `geocode()` / `reverse_geocode()` — address + map click |
| `/about` | Project overview for presentations |

Works **without credentials** in anonymous mode (public content only).

> This demo needs the **Python FastAPI backend** (ArcGIS API for Python). Run it on your machine — a static host alone cannot serve the API.

**Live UI:** [https://suadarzimanli.github.io/ArcGISPythonAPI/](https://suadarzimanli.github.io/ArcGISPythonAPI/) — works fully only after a hosted backend is linked (see [Deploy](#deploy)).

---

## Deploy

GitHub Pages serves the **frontend only**. Search / layers / geocode need FastAPI + the ArcGIS Python API on a separate host.

### 1. Frontend (GitHub Pages) — already set up

Push to `main` runs [`.github/workflows/pages.yml`](.github/workflows/pages.yml). Site:

**https://suadarzimanli.github.io/ArcGISPythonAPI/**

### 2. Backend (Render free tier)

1. Sign in at [https://render.com](https://render.com) (GitHub login is fine).
2. **New → Blueprint** → connect **`suadarzimanli/ArcGISPythonAPI`** → deploy (`render.yaml`).
3. Wait until the service is live. Copy the URL, e.g. `https://arcgis-python-api-backend.onrender.com` (no trailing slash).
4. Leave ArcGIS username/password empty for **anonymous** public demos, or set them in Render env vars for org content.

### 3. Point Pages at the API

1. GitHub repo → **Settings → Secrets and variables → Actions → Variables**.
2. New variable:
   - **Name:** `VITE_API_BASE`
   - **Value:** your Render URL (no trailing slash)
3. **Actions → Deploy GitHub Pages → Run workflow** (or push any commit).

After that rebuild, the live site calls your hosted API. Free Render services sleep when idle — the first request after sleep can take ~30–60s. The live UI shows a **Waking API…** status and retries automatically during cold start.

A scheduled workflow ([`.github/workflows/keepalive.yml`](.github/workflows/keepalive.yml)) pings `/api/health` every 10 minutes to reduce sleep (best-effort — Render free-tier rules can still spin the service down).

---

## Run locally

### Option A — helper scripts (recommended)

```powershell
# Terminal 1 — FastAPI on port 8010
.\scripts\start-backend.ps1

# Terminal 2 — Vite on port 5173
.\scripts\start-frontend.ps1
```

Open **http://localhost:5173**

### Option B — manual commands

```powershell
# From repo root — backend
python -m venv .venv
.\.venv\Scripts\activate
python -m pip install -r requirements.txt
uvicorn backend.main:app --reload --host 127.0.0.1 --port 8010
```

```powershell
# Second terminal — frontend
cd frontend
npm install
npm run dev
```

Useful URLs:

- UI: **http://localhost:5173**
- API docs: **http://localhost:8010/docs**
- Liveness: **http://localhost:8010/api/health**
- Readiness (checks ArcGIS): **http://localhost:8010/api/ready**

From `frontend/`: `npm run lint`, `npm run build`, `npm run preview`.

### Optional credentials

```powershell
copy .env.example .env
```

Edit `.env` with ArcGIS Online username **and** password (both required) for private org content. Free developer signup: https://developers.arcgis.com/sign-up/

> Intended for **localhost demos**. Do not expose the FastAPI port publicly without auth — it uses the server’s ArcGIS session as a proxy.

---

## Architecture

```text
Browser (React / TypeScript / Leaflet)
        ↓  HTTP /api/*  (Vite proxy → :8010)
FastAPI (backend/main.py)
        ↓
GISService (src/gis_service.py)  — timeouts, session handling
        ↓
ArcGIS API for Python (arcgis)
        ↓
ArcGIS Online
```

---

## Where the ArcGIS API for Python is used

The **`arcgis` package is used only on the Python backend**. The React frontend never imports it; it calls HTTP `/api/*` endpoints.

| Location | Role |
|--|--|
| [`src/gis_service.py`](src/gis_service.py) | **All ArcGIS Python API calls** live here (`GISService`) |
| [`backend/main.py`](backend/main.py) | FastAPI routes that call `GISService` and return JSON |
| [`src/config.py`](src/config.py) | Loads portal URL / credentials for `GIS(...)` |
| [`requirements.txt`](requirements.txt) | Declares the `arcgis` dependency |
| `frontend/` | UI + Leaflet only — **no** ArcGIS Python API |

### APIs used in `src/gis_service.py`

| Python API | Used for |
|--|--|
| `arcgis.gis.GIS` | Portal connection (anonymous or username/password) |
| `GIS.content.search()` | Portal Search + Feature Service discovery |
| `GIS.content.get()` | Item details / layer describe |
| `FeatureLayer.query()` | Layer Query (attributes + geometry → GeoJSON for the map) |
| `arcgis.geocoding.geocode` | Forward geocoding |
| `arcgis.geocoding.reverse_geocode` | Reverse geocoding (map click) |
| `arcgis.geocoding.get_geocoders` | Resolve the portal geocoder |

### HTTP ↔ Python mapping

| UI / API route | `GISService` method |
|--|--|
| `GET /api/connection` | `connection_info()` |
| `GET /api/search` | `search_items()` → `GIS.content.search()` |
| `GET /api/items/{id}` | `get_item_details()` → `content.get()` |
| `GET /api/layers/{id}/describe` | `describe_feature_layer()` |
| `POST /api/layers/query` | `query_feature_layer()` → `FeatureLayer.query()` |
| `POST /api/geocode` | `geocode_address()` |
| `POST /api/geocode/reverse` | `reverse_geocode_point()` |

---

## Application features

- Anonymous or authenticated portal connection (refresh reloads `.env`)
- Portal Search with item details, thumbnails, and allowlisted Map Viewer embed
- Layer Query: Feature Service search, SQL where, max features, attribute table + map; CSV / GeoJSON download
- Geocoding: forward geocode results table; reverse geocode on map click; CSV download
- Shared connection status in the sidebar
- Demo-oriented About page
- Keep-alive ping workflow for the hosted backend (best-effort)

---

## Project structure

```
ArcGISPythonAPI/
  README.md
  LICENSE
  CITATION.cff
  requirements.txt
  .env.example
  backend/
    main.py                 FastAPI REST API
  src/
    config.py               Portal / credential settings
    gis_service.py          ArcGIS Python API wrapper
  frontend/                 Vite + React + TypeScript + Leaflet
  scripts/
    start-backend.ps1
    start-frontend.ps1
```

Stack: **Python** (ArcGIS API for Python · FastAPI) · **Vite / React / TypeScript** · **Leaflet**.

---

## Demo script (5 minutes)

On the live site (or local Dashboard), use **One-click samples** — or follow manually:

1. **Dashboard** — wait for anonymous ArcGIS Online connection (cold start may show “Waking API…”).
2. **Search wildfire maps** — Portal Search runs `wildfire` as Web Map and opens the first preview.
3. **Query earthquake layers** — Layer Query finds a Feature Service, describes it, and queries `where = 1=1` (optional: download CSV / GeoJSON).
4. **Geocode Redlands HQ** — forward geocode Esri campus, then click the map to reverse-geocode (optional: download CSV).
5. **About** — architecture overview.

Deep links (same as the Dashboard buttons):

- `/search?q=wildfire&type=Web%20Map&run=1`
- `/layers?q=earthquake&run=1`
- `/geocode?address=380%20New%20York%20Street%2C%20Redlands%2C%20CA&run=1`

---

## License and citation

This repository is intended for **academic, educational, and demonstration use**.

It is licensed under **Creative Commons Attribution 4.0 International (CC BY 4.0)** — see [LICENSE](LICENSE).

If you use or reference this work, **please cite the author** (see [CITATION.cff](CITATION.cff) for machine-readable metadata).

Esri, ArcGIS, and related APIs/products are trademarks of Esri. Use of the ArcGIS API for Python and ArcGIS Online remains subject to [Esri’s terms](https://www.esri.com/en-us/legal/terms/full-master-agreement) and developer agreements. Public portal items keep their own item licenses and attribution.

> © 2026 — Demo project by *Suad Arzimanli*

---

## Resources

- [ArcGIS API for Python](https://developers.arcgis.com/python/)
- [FastAPI](https://fastapi.tiangolo.com/)
- [React](https://react.dev/)
- [Leaflet](https://leafletjs.com/)
- [Free ArcGIS developer account](https://developers.arcgis.com/sign-up/)
