# src

`queue-cli`: the `queue` command, the daemon and relay entry points, and the built-in plugin wiring.

- `cli/`: the command (entry `cli/QueueIndex.ts`), flags, exit codes.
- `ci/`: `queue wait ci`.
- `wait/`: `queue wait`, `queue waiters`.
- `relay-commands/`: `queue relay` commands.
- `subscribers/`: `queue sub`, `list-subscribers`.
- `daemon-client/`: the CLI's side of the daemon (client, start, stop).
- `history/`: `queue history`.
- `push/`: `queue push`, `queue replay`.
- `update/`: self-update.
- `plugins/`: `queue plugin`.
- `daemon/`: the daemon process.
- `relay/`: the relay daemon process.
- `actions/`: built-in action plugins.
- `testing/`: test helpers.
