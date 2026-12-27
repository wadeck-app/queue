# storage

Everything the queue keeps on disk.

- `files/`: crash-safe file primitives.
- `queues/`: WAL, DLQ, origin-seen store.
- `logs/`: dispatch log, history, readers, retention.
