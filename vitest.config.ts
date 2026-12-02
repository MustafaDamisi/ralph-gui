import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Vitest 3+ removed `environmentMatchGlobs`; projects give the same split:
// everything runs in Node, except tests/ui/** which runs in jsdom.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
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
          include: ['tests/ui/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
