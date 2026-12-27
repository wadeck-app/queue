# backend

The module's routes under `/api/modules/queue/` (route list: `registerRoute` in `index.ts`).

- `index.ts`: the backend entry required by app-core, registers every route.
- `vitest.setup.ts`: arms the orch guard for the tests.
- `backend*.test.ts`, `routeFailures.test.ts`, `claudeMdRoutes.test.ts`, `orchGuard.test.ts`: module-wide tests (routes, real server, CLAUDE.md route list).
- `dashboard/`: counters and widgets.
- `history/`: History, Logs, Log files.
- `pending/`: pending events, DLQ and their operations.
- `catalog/`: events and subscribers.
- `relay/`: relay badge and webhooks.
- `waiters/`: waits.
- `projects/`: project module link.
- `daemon/`: daemon client and state.
- `shared/`: shared helpers.
- `views/`: view and manifest tests.
