import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the page runs on 5173 and talks to the server on 8080.
const api = process.env.API_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': api, '/ws': { target: api, ws: true } } },
});
