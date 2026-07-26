export default function About() {
  return (
    <section className="page">
      <h1>About this project</h1>
      <p className="lede">
        Sample web application demonstrating the{" "}
        <a
          href="https://developers.arcgis.com/python/"
          target="_blank"
          rel="noreferrer"
        >
          ArcGIS API for Python
        </a>
        .
      </p>

      <div className="panel">
        <h2>What it demonstrates</h2>
        <ul>
          <li>Connecting to ArcGIS Online (anonymous or authenticated)</li>
          <li>Searching portal items (maps, layers, apps)</li>
          <li>Querying Feature Layers and mapping results</li>
          <li>Forward and reverse geocoding</li>
        </ul>
      </div>

      <div className="panel">
        <h2>Tech stack</h2>
        <ul>
          <li>
            <strong>Backend:</strong> Python + <code>arcgis</code> SDK + FastAPI
          </li>
          <li>
            <strong>Frontend:</strong> React + TypeScript + HTML/CSS + Leaflet
          </li>
        </ul>
      </div>

      <div className="panel muted">
        <h2>How the pieces connect</h2>
        <pre className="flow">
{`Browser (React)
    → Vite proxy /api/*  (dev & preview)
        → FastAPI REST endpoints
            → GISService (src/gis_service.py)
                → ArcGIS Python API
                    → ArcGIS Online`}
        </pre>
        <p className="lede">
          Intended for localhost demos. Do not expose the API publicly without
          authentication — the backend uses the server&apos;s ArcGIS credentials.
        </p>
      </div>
    </section>
  );
}
