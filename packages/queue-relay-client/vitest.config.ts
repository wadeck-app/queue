import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // A local run must not take every core of the desktop; CI keeps the default
    maxWorkers: process.env.CI ? undefined : 2,
    globals: true,
    environment: 'node',
    restoreMocks: true,
    include: ['src/**/*.test.ts'],
    // Timeouts are guards against a test that HANGS, never a performance limit: no test may fail because the machine is slow
    // (starting daemons or sockets takes seconds on a loaded Windows machine). Normal runs end long before these.
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // Gives the run a private temp dir and fails it when a test leaves a queue-* entry in it (test-support/tempLeakGuard.ts)
    globalSetup: ['../../test-support/leakGuard.globalSetup.ts']
  }
});
