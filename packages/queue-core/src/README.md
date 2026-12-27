# src

`queue-core`: the queue's storage, configuration, dispatch and daemon service, shared by the CLI, the daemon and the app-core module.

- `index.ts`: package public exports.
- `types.ts`: shared event types.
- `config/`: `subscribers.yml`, config dir, reserved events.
- `operations/`: queue reads and DLQ edits shared by every process.
- `storage-files/`: crash-safe file primitives.
- `storage-queues/`: WAL, DLQ, origin-seen store.
- `storage-logs/`: dispatch log, history, readers, retention.
- `dispatch-dispatchers/`: running subscribers, retry.
- `dispatch-templating/`: matching, filters, command templates.
- `dispatch-transport/`: cli, http and action delivery, output capture.
- `actions/`: action plugins and `emit`.
- `catalog/`: the event catalog.
- `daemon/`: the daemon service and its RPC contract.
- `waiters/`: `queue wait` records and wake.
- `project/`: project resolution.
- `util/`: small helpers.

Category folders are flat (`storage-*`, `dispatch-*`): a folder two levels down would import its neighbours with `../../`, which the `ts/no-deep-relative` rule refuses.
