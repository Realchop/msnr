import { defineConfig } from "vite";

const apiTarget = process.env.UNDERLEAF_API ?? "http://127.0.0.1:3001";

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      "/api": apiTarget,
    },
  },
  build: {
    target: "es2022",
    // The optional Vim plugin is a sizable chunk; it's worth the size here.
    chunkSizeWarningLimit: 700,
  },
});
