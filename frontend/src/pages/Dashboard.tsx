import { Link } from "react-router-dom";
import { formatPortalHost } from "../api";
import { useConnection } from "../ConnectionContext";

const SAMPLE_DEMOS = [
  {
    to: "/search?q=wildfire&type=Web%20Map&run=1",
    label: "Search wildfire maps",
    hint: "Portal Search · Web Map",
  },
  {
    to: "/layers?q=earthquake&run=1",
    label: "Query earthquake layers",
    hint: "Layer Query · Feature Service",
  },
  {
    to: "/geocode?address=380%20New%20York%20Street%2C%20Redlands%2C%20CA&run=1",
    label: "Geocode Redlands HQ",
    hint: "Geocoding · Esri campus",
  },
] as const;

export default function Dashboard() {
  const { info, status, error, refresh, busy } = useConnection();

  return (
    <section className="page">
      <h1>ArcGIS Python API Demo</h1>
      <p className="lede">
        Explore portal content, geocode addresses, and preview web maps — powered
        by the ArcGIS API for Python on the backend.
      </p>

      {status === "waking" && (
        <div className="alert info" role="status">
          {error ??
            "Waking the API (free hosts can take 30–60s)…"}
          <div className="alert-actions">
            <button type="button" onClick={() => void refresh()} disabled={busy}>
              Retry now
            </button>
          </div>
        </div>
      )}

      {status === "error" && !info && (
        <div className="alert error" role="alert">
          {error}
          <div className="alert-actions">
            <button type="button" onClick={() => void refresh()} disabled={busy}>
              Retry connection
            </button>
          </div>
        </div>
      )}

      {error && info && status !== "waking" && (
        <div className="alert error" role="alert">
          Connection check failed: {error}
          <div className="alert-actions">
            <button type="button" onClick={() => void refresh()} disabled={busy}>
              Retry
            </button>
          </div>
        </div>
      )}
      {info?.config_warning && (
        <div className="alert info" role="status">
          {info.config_warning}
        </div>
      )}

      <div className="metric-grid">
        <div className="metric">
          <span className="metric-label">Connection</span>
          <strong>
            {status === "loading" && !info
              ? "Connecting…"
              : status === "waking"
                ? "Waking API…"
                : status === "error" && !info
                  ? "Unavailable"
                  : info?.authenticated
                    ? "Authenticated"
                    : "Anonymous"}
          </strong>
        </div>
        <div className="metric">
          <span className="metric-label">Credentials</span>
          <strong>
            {info?.credentials_configured ? "Configured in .env" : "Not set"}
          </strong>
        </div>
        <div className="metric">
          <span className="metric-label">Portal</span>
          <strong>{formatPortalHost(info?.portal_url)}</strong>
        </div>
      </div>

      <div className="panel">
        <h2>Quick demo workflow</h2>
        <ol>
          <li>
            <Link to="/search">Portal Search</Link> — find public web maps and
            layers on ArcGIS Online
          </li>
          <li>
            <Link to="/layers">Layer Query</Link> — query a Feature Layer and map
            results
          </li>
          <li>
            <Link to="/geocode">Geocoding</Link> — forward geocode or click the
            map to reverse-geocode
          </li>
        </ol>
      </div>

      <div className="panel muted">
        <h3>One-click samples</h3>
        <p className="caption">
          Prefills the page and runs the demo once — useful for live presentations.
        </p>
        <div className="demo-actions">
          {SAMPLE_DEMOS.map((demo) => (
            <Link key={demo.to} className="demo-chip" to={demo.to}>
              <strong>{demo.label}</strong>
              <span>{demo.hint}</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
