import { Link } from "react-router-dom";

export default function NotFound() {
  return (
    <section className="page">
      <h1>Page not found</h1>
      <p className="lede">
        That route does not exist. Use the sidebar or go back to the dashboard.
      </p>
      <p>
        <Link className="button-link" to="/">
          Back to Dashboard
        </Link>
      </p>
    </section>
  );
}
