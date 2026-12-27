# src

`queue-cli`: the `queue` command, the daemon and relay entry points, and the built-in plugin wiring.

- `cli/`: the command (entry `cli/QueueIndex.ts`), flags, exit codes, and one sub-folder per command family (wait, ci, relay, subscribers, daemon, history, push, update, plugins).
- `daemon/`: the daemon process.
- `relay/`: the relay daemon process.
- `actions/`: built-in action plugins.
- `testing/`: test helpers.

Cross-folder imports use `#<folder>/<file>.js` (`imports` of package.json, `source` condition for tsc and vitest), never `../../`.
