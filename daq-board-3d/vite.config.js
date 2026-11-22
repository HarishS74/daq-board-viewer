import { defineConfig } from 'vite';

// base './' makes the build work from any sub-path (GitHub Pages, Netlify, Vercel, any static host).
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 900 },
});
