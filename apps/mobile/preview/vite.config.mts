import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Builds the phone screen gallery: the real React Native screens rendered in a browser through
 * react-native-web, each in its own phone frame with sample data. `npm run preview:build` writes it to
 * preview/dist; it is a design preview, not the app.
 */
const extensions = [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".js", ".jsx", ".mjs", ".json"];

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react()],
  define: {
    __DEV__: "false",
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  resolve: {
    alias: [{ find: /^react-native$/, replacement: "react-native-web" }],
    extensions,
    dedupe: ["react", "react-dom", "react-native-web", "@react-navigation/native"],
  },
  optimizeDeps: { extensions },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
