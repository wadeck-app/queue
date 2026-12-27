# storage

Persistence of the queue: crash-safe file primitives, the queues and the logs.

- `files/`: crash-safe file primitives.
- `queues/`: WAL, DLQ, origin-seen store.
- `logs/`: dispatch log, history, readers, retention.
