# cli

The `queue` command: dispatch, flags and exit codes. Command families live in sub-folders.

- `QueueIndex.ts`: entry point (`queue.cjs`) and command dispatch.
- `commandFlags.ts`, `flagScan.ts`: per-command flag specs and scanning.
- `exitCodes.ts`: the documented exit codes.
- `eventsCli.ts`: `queue events`.
- `ci/`: `queue wait ci`.
- `wait/`: `queue wait`, `queue waiters`.
- `relay/`: `queue relay`.
- `subscribers/`: `queue sub`, `list-subscribers`.
- `daemon/`: the daemon client and start/stop.
- `history/`: `queue history`.
- `push/`: `queue push`, `queue replay`.
- `update/`: self-update.
- `plugins/`: `queue plugin`.

The tests of the whole CLI (`*.integration.test.ts`, `QueueCli.test.ts`) sit here with `QueueIndex.ts`.
