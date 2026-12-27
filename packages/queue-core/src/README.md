# src

`queue-core`: the queue's storage, configuration, dispatch and daemon service, shared by the CLI, the daemon and the app-core module.

- `index.ts`: package public exports.
- `types.ts`: shared event types.
- `config/`: `subscribers.yml`, config dir, reserved events.
- `operations/`: queue reads and DLQ edits shared by every process.
- `storage/`: crash-safe files, WAL, DLQ, logs and history.
- `dispatch/`: matching, templating, delivery, running subscribers.
- `actions/`: action plugins and `emit`.
- `catalog/`: the event catalog.
- `daemon/`: the daemon service and its RPC contract.
- `waiters/`: `queue wait` records and wake.
- `project/`: project resolution.
- `util/`: small helpers.

Cross-folder imports use `#<folder>/<file>.js` (`imports` of package.json, `source` condition for tsc and vitest, `dist` otherwise), never `../../`.
