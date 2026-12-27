# src

`queue-relay-client`: connects to the webhook relay and pushes events into the queue daemon, source-agnostic.

The files at this level are consumed by other packages as `@wadeck-app/queue-relay-client/dist/<file>.js`, so they stay here.

- `index.ts`: package public exports.
- `relayClient.ts`: daemon client of the relay daemon (`relayStateDir`, `createRelayClient`).
- `relayApi.ts`: HTTP client of the relay service (webhooks, deliveries).
- `config.ts`: `relay.yml` schema and loader.
- `onDemand.ts`: on-demand start by `queue wait`: waiter files, pin, idle watchdog.
- `relay-daemon-entry.ts`: entry of the relay daemon process.
- `connection/`: the WebSocket link to the relay.
- `daemon/`: the daemon lifecycle, logger, last-resort handlers.
- `push/`: pushing events into the queue daemon.
- `plugins/`: source-plugin contract and registry.
- `identity/`: client id and secrets.
- `testing/`: test helpers.
