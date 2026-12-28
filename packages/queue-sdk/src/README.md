# src

`queue-sdk`: how other programs push events. Zero dependencies. Protocol rules: `docs/push-protocol.md`.

The files at this level are package entry points (`exports` of `package.json` map to their `dist` paths), so they stay here.

- `index.ts`: public API of `@wadeck-app/queue-sdk`.
- `protocol.ts`: protocol version and constants (`@wadeck-app/queue-sdk/protocol`).
- `testing.ts`: test helpers (`@wadeck-app/queue-sdk/testing`).
- `start.ts`: starts the daemon on demand (`@wadeck-app/queue-sdk/start`, used by the app-core module).
- `contract.test.ts`, `packageExports.test.ts`: contract file and `exports` checks.
- `daemon/`: finding and starting the daemon.
- `publish/`: the publisher, wire contract, failure reporting.
- `support/`: error and SemVer helpers.
- `testing/`: fakes used by `testing.ts` and the tests.
