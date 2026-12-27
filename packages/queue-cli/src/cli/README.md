# cli

The `queue` command: dispatch, flags and exit codes. The command families sit next to this folder under `src/` (flat, so their imports stay one `../` deep).

- `QueueIndex.ts`: entry point (`queue.cjs`) and command dispatch.
- `commandFlags.ts`, `flagScan.ts`: per-command flag specs and scanning.
- `exitCodes.ts`: the documented exit codes.
- `eventsCli.ts`: `queue events`.

The tests of the whole CLI (`*.integration.test.ts`, `QueueCli.test.ts`) sit here with `QueueIndex.ts`.
