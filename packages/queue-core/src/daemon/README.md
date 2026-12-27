# daemon

The queue daemon's service and its contract.

- `QueueService.ts`: push, replay, retry, DLQ and history, hosted by the daemon.
- `QueueCommands.ts`: RPC contract between the daemon and its clients (types only).
- `daemonPorts.ts`: the ports asked for at start.
- `spawnDetachedProcess.ts`: starts a detached, hidden process.
- `*.test.ts`: the service by concern (reliability, replayed, waiters, DLQ...) and the push and register-events contracts.
