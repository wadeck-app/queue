# catalog

Events and subscribers pages' routes.

- `events.ts`: the event catalog, payload validation, test push.
- `recentPushes.ts`: the payloads of the latest pushes of the last 24 h, bounded, every cut marked.
- `subscribers.ts`: the subscribers of a folder.
- `eventsPage.test.ts`, `eventPage.test.ts`, `eventsReserved.test.ts`: the pages and the reserved `queue.*` names.
