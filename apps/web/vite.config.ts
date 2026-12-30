import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env['API_URL'] ?? 'http://api:8080';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // node_modules is read-only in the development container.
  cacheDir: process.env['VITE_CACHE_DIR'] ?? 'node_modules/.vite',
  define: {
    // Always a literal, so that builds without the flag drop the demo code.
    'import.meta.env.VITE_DEMO': JSON.stringify(process.env['VITE_DEMO'] === '1' ? '1' : ''),
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // The production web image forwards the same paths. The API's health checks have no /api prefix.
    proxy: {
      // `ws`: terminals are WebSockets.
      '/api/v1': { target: api, changeOrigin: true, ws: true },
      '/auth': api,
      // The answer of a connector's authorization server comes back here.
      '/oauth': api,
      '/hooks/': api,
      '/mcp/': api,
      '^/api/(healthz|readyz)$': { target: api, rewrite: (path) => path.replace(/^\/api/, '') },
    },
  },
});
