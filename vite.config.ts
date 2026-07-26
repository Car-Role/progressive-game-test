import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// `base: './'` keeps the build portable to a GitHub Pages project subpath
// (https://user.github.io/repo/) without hardcoding the repo name.
export default defineConfig({
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 3000,
    open: true,
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: true,
    // Phaser is ~1.2 MB minified; it is expected to be the largest chunk and
    // splitting it out lets it cache independently of game code.
    rollupOptions: {
      output: {
        manualChunks: {
          phaser: ['phaser'],
        },
      },
    },
    chunkSizeWarningLimit: 1600,
  },
});
