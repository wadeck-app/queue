# command

Pure logic of the `distribute` plugin: what is allowed, what is signed, what is missed. No process, no network.

- `distributeCommand.ts`: allow entries, manifest, alias text, event and payload checks.
- `distributeConfig.ts`: loads and validates `distribute.yml` (`replayMaxAge`, `futureTolerance`, `events`).
- `missed.ts`: text of `queue plugin distribute missed` (replayed entries).
