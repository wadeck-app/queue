# daemon

The CLI's side of the queue daemon.

- `QueueClient.ts`: RPC client of the daemon.
- `spawnDaemon.ts`: finds the daemon script and starts it.
- `daemonStop.ts`: stops it.
- `daemonVersion.ts`: asks the running daemon its version (`GET /version`).
- `daemonStartFailure.ts`: explains a failed start from the daemon log.
