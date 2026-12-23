import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Em desenvolvimento, a interface roda no Vite (recarga automática) e pede a API ao
// servidor de DEV. Os dois só escutam neste PC.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8471',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
