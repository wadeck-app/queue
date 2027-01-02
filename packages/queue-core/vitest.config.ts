import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The `source` condition of the `#` imports in package.json: tests run the sources, never a stale dist
  resolve: { conditions: ['source'] },
  ssr: { resolve: { conditions: ['source'] } },
  test: {
    // A local run must not take every core of the desktop; CI keeps the default
    maxWorkers: process.env.CI ? undefined : 2,
    globals: true,
    environment: 'node',
    restoreMocks: true,
    // The tests of the leak guard every package uses (test-support/) run with this package: the CI job of queue-core runs on the three platforms
    include: ['src/**/*.test.ts', '../../test-support/**/*.test.ts'],
    // Replaces the real orch lookup by a guard that fails a test reaching it (see the file)
    setupFiles: ['../../test-support/noRealWscript.setup.ts', './vitest.setup.ts'],
    // Timeouts are guards against a test that HANGS, never a performance limit: no test may fail because the machine is slow.
    // Normal runs end long before these.
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // Gives the run a private temp dir and fails it when a test leaves a queue-* entry in it (test-support/tempLeakGuard.ts)
    globalSetup: ['../../test-support/leakGuard.globalSetup.ts'],
  },
});
