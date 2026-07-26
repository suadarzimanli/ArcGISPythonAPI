import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import App from "./App";
import About from "./pages/About";
import Dashboard from "./pages/Dashboard";
import Geocoding from "./pages/Geocoding";
import LayerQuery from "./pages/LayerQuery";
import NotFound from "./pages/NotFound";
import PortalSearch from "./pages/PortalSearch";
import "./leafletSetup";
import "./index.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error('Missing root element: add <div id="root"></div> to index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, "") || "/"}>
      <Routes>
        <Route path="/" element={<App />}>
          <Route index element={<Dashboard />} />
          <Route path="search" element={<PortalSearch />} />
          <Route path="layers" element={<LayerQuery />} />
          <Route path="geocode" element={<Geocoding />} />
          <Route path="about" element={<About />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
