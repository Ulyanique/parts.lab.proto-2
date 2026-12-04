import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
  // manifold-3d находит WASM через new URL('manifold.wasm', import.meta.url): пре-бандлинг
  // dev-сервера перенёс бы модуль в .vite/deps без WASM рядом
  optimizeDeps: {
    exclude: ['manifold-3d'],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
