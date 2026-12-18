import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development Vite plays the part nginx plays in the deployed demo (infra/nginx.conf):
//   /api  → the copilot
//   /sim  → the mock ERP's simulation endpoints, used only by "Load a situation"
const api = process.env.API_URL ?? 'http://127.0.0.1:4002';
const erp = process.env.ERP_BASE_URL ?? 'http://127.0.0.1:4001';

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number(process.env.CONSOLE_PORT ?? 5173),
    proxy: {
      '/api': { target: api, rewrite: (path) => path.replace(/^\/api/, '') },
      '/sim': { target: erp },
    },
  },
});
