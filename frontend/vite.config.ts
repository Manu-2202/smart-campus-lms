import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 2200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("@tensorflow")) return "tfjs";
          if (id.includes("recharts")) return "charts";
          if (id.includes("xlsx")) return "xlsx";
          if (id.includes("monaco")) return "monaco";
          if (id.includes("framer-motion")) return "motion";
          if (id.includes("hls.js")) return "hls";
          if (id.includes("lucide-react")) return "icons";
          if (id.includes("react-router") || id.includes("react-dom") || id.includes("/react/")) return "react-vendor";
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:4000",
      "/socket.io": { target: "http://localhost:4000", ws: true },
    },
  },
});
