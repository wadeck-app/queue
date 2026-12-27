# queues

The three stores of events waiting or settled.

- `Wal.ts`: the write-ahead log of pending events.
- `DlqStore.ts`: the dead-letter queue.
- `OriginSeenStore.ts`: remembered origin ids of replayed entries (7-day dedupe).
