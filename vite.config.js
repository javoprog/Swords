import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    // three.js alone is ~700 kB minified; that is expected for this project.
    chunkSizeWarningLimit: 1200,
  },
});
