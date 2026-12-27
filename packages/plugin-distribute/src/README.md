# src

`plugin-distribute`: the transport plugin for `machine distribute` (docs: `docs/distribute.md`).

- `entry.ts`: program entry (`plugins/distribute.cjs`), wires real stdin, history and `queue push`.
- `index.ts`: package public exports.
- `distributeMain.ts`: the subcommands `manifest`, `alias`, `missed`, `apply push`.
- `command/`: allow entries, alias, config, missed text.
- `apply/`: `MACHINE_LOG_*` and the replay decision.
- `action/`: the `distribute` action and the machine runner.
