import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The API runs on 127.0.0.1:3000; proxying keeps the browser on one origin (cookies stay SameSite=Strict, no CORS).
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: false } } },
  build: { outDir: 'dist', sourcemap: false }
});
