# daemon

The queue daemon process (`queue-daemon.cjs`).

- `daemon-entry.ts`: entry point.
- `QueueDaemon.ts`: hosts the queue service over HTTP.
- `IdleShutdown.ts`: stops the daemon when idle.
- `AppCoreRegistration.ts`: registers the app-core module.
- `QueueDaemon.integration.test.ts`, `QueueSdk.integration.test.ts`: the daemon end to end, and with the SDK.
