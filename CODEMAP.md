# CODEMAP

Where things are. Every folder under `packages/*/src` has a README with one line per file.

## Concept -> place

| Concept | Where |
|---|---|
| Push protocol constants, SDK for other programs | `packages/queue-sdk/src` (`protocol.ts`, `publish/`, `daemon/`); rules in `docs/push-protocol.md` |
| `subscribers.yml` loading, config dir | `packages/queue-core/src/config` |
| WAL, DLQ, history, logs | `packages/queue-core/src/storage/{queues,logs,files}` |
| Delivery to subscribers (cli, http), retry | `packages/queue-core/src/dispatch/*` |
| Action plugins, `emit`, hop cap | `packages/queue-core/src/actions` |
| Daemon service, RPC contract | `packages/queue-core/src/daemon` |
| Event catalog | `packages/queue-core/src/catalog` |
| `queue wait` records and wake | `packages/queue-core/src/waiters`, `packages/queue-cli/src/cli/wait` |
| Queue reads and DLQ edits shared by processes | `packages/queue-core/src/operations` |
| `queue` command dispatch, flags, exit codes | `packages/queue-cli/src/cli` (`QueueIndex.ts`, `commandFlags.ts`, `exitCodes.ts`) |
| `queue wait ci` | `packages/queue-cli/src/cli/ci` |
| `queue sub`, `list-subscribers` | `packages/queue-cli/src/cli/subscribers` |
| `queue push`, `queue replay` | `packages/queue-cli/src/cli/push` |
| Self-update, `cli self-check` | `packages/queue-cli/src/cli/update` |
| `queue plugin <name>` | `packages/queue-cli/src/cli/plugins` |
| Built-in action registration | `packages/queue-cli/src/actions/builtinActions.ts` |
| Daemon and relay daemon processes | `packages/queue-cli/src/daemon`, `packages/queue-cli/src/relay` |
| Bundling (`queue.cjs`, daemons, plugins) | `packages/queue-cli/ci/scripts/bundle.ts` |
| Webhook relay client | `packages/queue-relay-client/src` (`connection/`, `daemon/`, `push/`) |
| Source plugins | `packages/plugin-github`, `packages/plugin-gitlab` |
| `agent-wake` action | `packages/plugin-agent-wake` |
| `remote` action, `queue wait --remote` | `packages/plugin-remote` |
| `machine distribute` transport | `packages/plugin-distribute/src` (`command/`, `apply/`, `action/`); docs `docs/distribute.md` |
| Dashboard module (routes, views) | `packages/app-module-queue` (`src/backend/*`, `src/dsl-views`) |
| Shared test guards | `test-support/` |

## Entry points

| Program | Source |
|---|---|
| `queue` | `packages/queue-cli/src/cli/QueueIndex.ts` |
| Updater | `packages/queue-cli/src/cli/update/queue-updater-entry.ts` |
| Queue daemon | `packages/queue-cli/src/daemon/daemon-entry.ts` |
| Relay daemon | `packages/queue-cli/src/relay/relay-daemon-entry.ts` |
| `plugins/distribute.cjs`, `plugins/remote.cjs` | `packages/plugin-*/src/entry.ts` |
| Dashboard module backend | `packages/app-module-queue/src/backend/index.ts` |

## Key types

- `ActionPlugin` (`queue-core/src/actions`), `RelayPlugin` (`queue-relay-client/src/plugins`), `QueueService` (`queue-core/src/daemon`), `Wal`, `DlqStore`, `HistoryReader` (`queue-core/src/storage`).
- Files other packages import by path stay at the package `src` root: queue-relay-client (`relayClient`, `relayApi`, `config`, `onDemand`, `relay-daemon-entry`), queue-sdk (`index`, `protocol`, `testing`).
