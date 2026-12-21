import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs, so the same build works at a domain root and under the
  // GitHub Pages project path (/counter-battery/).
  base: './',
  server: {
    port: 5173,
  },
});
