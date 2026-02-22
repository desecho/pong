import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const serverOrigin = process.env.VITE_SERVER_ORIGIN ?? "http://localhost:8000";
const rootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: rootDir,
  resolve: {
    alias: {
      "@shared": resolve(rootDir, "../shared")
    }
  },
  server: {
    port: 5173,
    proxy: {
      "/socket.io": {
        target: serverOrigin,
        ws: true
      }
    }
  },
  build: {
    outDir: resolve(rootDir, "../dist/client"),
    emptyOutDir: true
  }
});
