# src

The `remote` action and `queue wait --remote`: an event pushed into another machine's queue through `machine` (docs: `docs/remote.md`).

- `entry.ts`: program entry (`plugins/remote.cjs`, `queue plugin remote`).
- `index.ts`: package exports.
- `remoteMain.ts`: the `manifest` subcommand.
- `remoteCommand.ts`: command text and allow entries.
- `remoteAction.ts`: the `remote` `ActionPlugin`.
- `machineRunner.ts`: runs `machine` commands.
- `followRemote.ts`: the loop behind `queue wait --remote`.
