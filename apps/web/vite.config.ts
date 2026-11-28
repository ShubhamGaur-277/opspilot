import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    // In dev, /api calls go to the Node API so the browser sees one origin.
    proxy: { "/api": { target: "http://127.0.0.1:3002", changeOrigin: false } },
  },
});
