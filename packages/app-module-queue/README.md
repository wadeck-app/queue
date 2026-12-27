# app-module-queue

The queue's app-core module (`manifest.json`, id `queue`). Build and check: `npm run check`, `npm run bundle`.

app-core's module check allows no README directly under `src/` or in `src/dsl-views/`, so they are described here.

- `src/backend/`: the routes (own README).
- `src/dsl-views/`: YAML views referenced from `manifest.json`: `*-page.yaml` (overview, history, events, event, pending, dlq, subscribers, waiters, webhooks, logs, log-files), `*-widget.yaml` (status, activity, outcomes, top-events), `relay-badge.yaml`.
