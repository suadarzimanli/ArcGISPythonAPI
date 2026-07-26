import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Project Pages: set VITE_BASE=/ArcGISPythonAPI/ in GitHub Actions.
const base = process.env.VITE_BASE || "/";

const apiProxy = {
  "/api": {
    target: "http://127.0.0.1:8010",
    changeOrigin: true,
  },
};

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    port: 5173,
    proxy: apiProxy,
  },
  preview: {
    port: 4173,
    proxy: apiProxy,
  },
});
