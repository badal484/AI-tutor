import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The click-through preview with sample data: `npx vite build -c vite.demo.config.ts` writes dist-demo/.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist-demo",
    chunkSizeWarningLimit: 700,
    rollupOptions: { input: "demo.html" },
  },
});
