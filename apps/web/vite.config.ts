import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs on :8080; set VITE_API_URL to point the pages at a deployed API.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
