# ArcGIS Python API — Sample Web App

Interactive **demo application** for the [ArcGIS API for Python](https://developers.arcgis.com/python/): portal search, feature-layer queries on a map, and forward/reverse geocoding — behind a small **React** UI and a **FastAPI** backend.

The app is a **browser over live ArcGIS Online calls** made by the Python API on the server—not a hosted GIS platform, and not a substitute for ArcGIS Pro or full Enterprise workflows.

**Educational / demo project** — anonymous mode uses **public ArcGIS Online content**. Private org items need credentials in `.env`. Esri products, APIs, and portal content remain under Esri’s terms (see [License and citation](#license-and-citation)).

---

## Application

**Live UI (GitHub Pages):** https://suadarzimanli.github.io/ArcGISPythonAPI/

> GitHub Pages hosts the **React frontend only**. The ArcGIS Python API runs on a separate **backend** host (see [Deploy](#deploy)). Until `VITE_API_BASE` points at a live API, the Pages site loads but portal calls will fail.

Run locally (see below). UI: **http://localhost:5173** · API docs: **http://localhost:8010/docs**

| Route | What it demonstrates |
|--|--|
| `/` | Dashboard — connection status and demo workflow |
| `/search` | `GIS.content.search()` — maps, layers, apps + Web Map preview |
| `/layers` | `FeatureLayer.query()` — table + Leaflet map |
| `/geocode` | `geocode()` / `reverse_geocode()` — address + map click |
| `/about` | Project overview for presentations |

Works **without credentials** in anonymous mode (public content only).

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
- Layer Query: Feature Service search, SQL where, max features, attribute table + map
- Geocoding: forward geocode results table; reverse geocode on map click
- Shared connection status in the sidebar
- Demo-oriented About page

---

## Project structure

```
ArcGISPythonAPI/
  README.md
  LICENSE
  CITATION.cff
  requirements.txt
  render.yaml               Optional Render backend blueprint
  .env.example
  .github/workflows/pages.yml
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

1. **Dashboard** — anonymous ArcGIS Online connection.
2. **Portal Search** — search `wildfire`, open a Web Map preview.
3. **Layer Query** — search `earthquake`, query with `where = 1=1`, show map.
4. **Geocoding** — `380 New York Street, Redlands, CA`, then click the map to reverse-geocode.
5. **About** — architecture overview.

---

## Deploy

### How the live `.io` link works

| Piece | Host | Why |
|--|--|--|
| React UI | **GitHub Pages** | Static files only |
| FastAPI + `arcgis` | **Render** (or similar) | Needs a Python process |

Live URL after setup: **https://suadarzimanli.github.io/ArcGISPythonAPI/**

### 1. Push this repo to GitHub

```powershell
cd c:\Users\Administrator\Desktop\ArcGISPythonAPI
git init
git add .
git commit -m "Initial commit: ArcGIS Python API sample web app"
git branch -M main
git remote add origin https://github.com/suadarzimanli/ArcGISPythonAPI.git
git push -u origin main
```

(Create the empty GitHub repo first if it does not exist yet.)

### 2. Enable GitHub Pages (Actions)

1. Repo → **Settings → Pages**
2. **Source:** GitHub Actions
3. Push to `main` (or run workflow **Deploy GitHub Pages** manually under **Actions**)
4. Wait for the green check → open https://suadarzimanli.github.io/ArcGISPythonAPI/

The workflow is [`.github/workflows/pages.yml`](.github/workflows/pages.yml). It builds `frontend/` with `VITE_BASE=/ArcGISPythonAPI/`.

### 3. Host the backend (required for a working demo)

GitHub Pages **cannot** run ArcGIS Python API. Use [Render](https://render.com) (free web service) or similar:

1. New → **Blueprint** → connect this repo (`render.yaml` included), **or** New Web Service:
   - **Build:** `pip install -r requirements.txt`
   - **Start:** `uvicorn backend.main:app --host 0.0.0.0 --port $PORT`
2. Set env vars on the host (optional credentials):
   - `ARCGIS_PORTAL_URL=https://www.arcgis.com`
   - `ARCGIS_USERNAME` / `ARCGIS_PASSWORD` (or leave empty for anonymous)
   - `ALLOWED_ORIGINS=https://suadarzimanli.github.io`
3. Copy the public URL, e.g. `https://arcgis-python-api-backend.onrender.com`

### 4. Point the Pages frontend at the API

1. Repo → **Settings → Secrets and variables → Actions → Variables**
2. New variable:
   - **Name:** `VITE_API_BASE`
   - **Value:** `https://YOUR-SERVICE.onrender.com` (no trailing slash)
3. Re-run **Deploy GitHub Pages** (Actions → workflow → Run workflow)

After rebuild, the `.io` site calls your hosted API (CORS already allows `https://suadarzimanli.github.io`).

### Local production build check

```powershell
cd frontend
$env:VITE_BASE="/ArcGISPythonAPI/"
$env:VITE_API_BASE="https://YOUR-SERVICE.onrender.com"
npm run build
npm run preview
```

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
