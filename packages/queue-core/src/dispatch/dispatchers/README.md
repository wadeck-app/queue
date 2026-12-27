# dispatchers

Running the subscribers of one event and retrying the failures.

- `AsyncDispatcher.ts`: dispatch after the push is accepted (WAL, retry, DLQ).
- `SyncDispatcher.ts`: dispatch of `before*` events, answered inside the push.
- `RetryScheduler.ts`: backoff and the `orch` retry job.
- `runSubscriber.ts`: runs one subscriber through its transport.
- `DispatchResult.ts`: result type of one dispatch.
- `LogGuard.ts`: a failed log write never decides a delivery.
- `formatDuration.ts`: duration text for messages.
