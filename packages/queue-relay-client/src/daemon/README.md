# daemon

The relay daemon process: lifecycle, logging, last-resort error handling.

- `RelayDaemon.ts`: `startRelayDaemon`, status and commands, port.
- `RelayLogger.ts`: the daemon's log file writer.
- `lastResort.ts`: last-resort handlers for uncaught errors.
