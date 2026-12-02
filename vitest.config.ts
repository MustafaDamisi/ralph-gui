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
