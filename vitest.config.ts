import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import os from 'node:os';
import path from 'node:path';

// Tests must never write to the developer's real ~/.ralph-gui (recent repos list).
const env = { RALPH_GUI_HOME: path.join(os.tmpdir(), 'ralph-gui-test-home') };

// Vitest 3+ removed `environmentMatchGlobs`; projects give the same split:
// everything runs in Node, except tests/ui/** which runs in jsdom.
export default defineConfig({
  test: {
    // `npm run test:coverage`: server and core code only (the web UI is covered by its own tests, not measured yet).
    coverage: {
      provider: 'v8',
      include: ['src/core/**', 'src/server/**'],
      reporter: ['text-summary', 'text'],
      // The floor CI enforces (measured baseline on 2026-12-03: lines 94%, functions 93%, branches 84%).
      thresholds: { lines: 70, functions: 70, branches: 60 },
    },
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          env,
          // Review/isolation tests drive real git repos; on Windows that can exceed the 5s default.
          testTimeout: 30_000,
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/ui/**'],
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'ui',
          environment: 'jsdom',
          env,
          include: ['tests/ui/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
