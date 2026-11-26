import { NavLink, Outlet, useLocation } from "react-router-dom";
import { ConnectionProvider, useConnection } from "./ConnectionContext";
import ErrorBoundary from "./ErrorBoundary";

function Shell() {
  const { info, status, error, busy, refresh } = useConnection();
  const location = useLocation();

  return (
    <div className="layout">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand">
          <div>
            <strong>ArcGIS Demo</strong>
            <small>Python API Sample</small>
          </div>
        </div>

        <nav aria-label="Primary">
          <NavLink to="/" end>
            Dashboard
          </NavLink>
          <NavLink to="/search">Portal Search</NavLink>
          <NavLink to="/layers">Layer Query</NavLink>
          <NavLink to="/geocode">Geocoding</NavLink>
          <NavLink to="/about">About</NavLink>
        </nav>

        <div className="sidebar-footer">
          <h4>Connection</h4>
          {status === "loading" && (
            <p className="status anon">Connecting…</p>
          )}
          {status === "waking" && (
            <p className="status anon">Waking API…</p>
          )}
          {status === "error" && !info && (
            <p className="status error">Connection failed</p>
          )}
          {(status === "ready" || (status === "error" && info)) &&
            info?.authenticated && (
              <p className="status ok">Signed in as {info.username}</p>
            )}
          {(status === "ready" || (status === "error" && info)) &&
            info &&
            !info.authenticated && (
              <p className="status anon">Anonymous (public content)</p>
            )}
          {error && (
            <p
              className={`caption ${status === "waking" ? "warn-text" : "error-text"}`}
              role={status === "waking" ? "status" : "alert"}
            >
              {error}
            </p>
          )}
          {info?.config_warning && (
            <p className="caption warn-text" role="status">
              {info.config_warning}
            </p>
          )}
          <p className="caption">{info?.portal_url ?? "—"}</p>
          <p className="caption">{info?.org_name ?? ""}</p>
          <button type="button" onClick={() => void refresh()} disabled={busy}>
            {busy
              ? status === "waking"
                ? "Waking…"
                : info?.refresh_allowed
                  ? "Refreshing…"
                  : "Checking…"
              : info?.refresh_allowed
                ? "Refresh connection"
                : "Check connection"}
          </button>
        </div>
      </aside>

      <main id="main-content" className="content" tabIndex={-1}>
        <ErrorBoundary resetKeys={[location.pathname]}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ConnectionProvider>
      <Shell />
    </ConnectionProvider>
  );
}
