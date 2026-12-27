# publish

Pushing an event: the publisher, the wire contract and failure reporting.

- `publisher.ts`: `createPublisher`, never throws.
- `wire.ts`: the push request and response shapes, parsed defensively.
- `report.ts`: deduplicated failure reporting (`onError`).
