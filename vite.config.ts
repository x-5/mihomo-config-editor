import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

// `base: './'` keeps the build relocatable: GitHub Pages project sites and
// self-hosting under any sub-path both work without rebuilding.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Deep imports into Monaco's ESM tree (its package exports map does not
      // expose CSS files), used by src/components/monacoEntry.ts.
      '@monaco': fileURLToPath(new URL('./node_modules/monaco-editor/esm/vs', import.meta.url)),
    },
  },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 4000 },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // CI runners are several times slower than a laptop; mihomo -t runs add up.
    testTimeout: 30_000,
  },
});
