# operations

Reads and edits of the queue files shared by every process that works on them (the daemon, the CLI, the app-core module), plus events and info built from them.

- `operations.ts`: queue reads, DLQ clearing, stuck-entry plan, replayed-entry listing.
- `dlqEvents.ts`: builders of `queue.dlq.added` / `queue.dlq.removed`.
- `protocolInfo.ts`: the push protocol version and accepted client range advertised by `GET /version`.
- `orchGuard.ts`: test guard that stops tests from scheduling real `orch` jobs.
- `queueEntries.testUtil.ts`, `waitFor.testUtil.ts`: test helpers (entry builders, polling).
