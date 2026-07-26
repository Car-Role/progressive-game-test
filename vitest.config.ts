import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// The bulk of the suite is pure logic and runs in `node` — no DOM shim, so a
// stray `document` reference in a system fails loudly instead of silently
// working. Only the DOM panel tests get jsdom, selected by path.
//
// `environmentMatchGlobs` rather than the inline workspace array: the workspace
// array is Vitest 3+, and this project is pinned to Vitest 1.6.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    environmentMatchGlobs: [['tests/ui/**', 'jsdom']],
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // Windows paths in this project contain a space ("opus forger"), which has
    // historically tripped tinypool's worker spawning. `forks` is immune.
    pool: 'forks',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'src/core/**',
        'src/state/**',
        'src/data/**',
        'src/net/**',
        'src/world/**',
        'src/systems/**',
      ],
      exclude: ['src/**/*.test.ts', 'src/generated/**'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 70,
        statements: 80,
      },
    },
  },
});
