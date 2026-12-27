# testing

Helpers for tests that spawn the bundled CLI (not shipped logic).

- `isolatedCliEnv.ts`: isolated environment, ports and config dir for a spawned CLI.
- `testBundle.ts`, `buildLock.ts`, `staleSweep.ts`: the bundle built once per run and its cleanup.
- `runCli.ts`: runs the bundle.
- `fakeOrch.ts`, `orchGuard.test.ts`: a fake `orch` and the guard against the real one.
- `fakeWaitSession.ts`, `testWaitFor.ts`: wait fakes and polling.
- `freePorts.mjs`: free-port allocation.
