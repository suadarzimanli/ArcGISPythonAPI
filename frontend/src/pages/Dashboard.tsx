import { Link } from "react-router-dom";
import { formatPortalHost } from "../api";
import { useConnection } from "../ConnectionContext";

export default function Dashboard() {
  const { info, status, error, refresh, busy } = useConnection();

  return (
    <section className="page">
      <h1>ArcGIS Python API Demo</h1>
      <p className="lede">
        Explore portal content, geocode addresses, and preview web maps — powered
        by the ArcGIS API for Python on the backend.
      </p>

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

      {error && info && (
        <div className="alert error" role="alert">
          Refresh failed: {error}
          <div className="alert-actions">
            <button type="button" onClick={() => void refresh()} disabled={busy}>
              Retry refresh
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
        <h3>Try these samples</h3>
        <ul>
          <li>
            <code>wildfire</code> (Web Map)
          </li>
          <li>
            <code>USA cities</code> (Feature Layer)
          </li>
          <li>
            <code>380 New York Street, Redlands, CA</code> (Geocoding)
          </li>
        </ul>
      </div>
    </section>
  );
}
