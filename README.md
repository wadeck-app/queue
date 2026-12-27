# @wadeck-app/queue-cli

Local event-queue daemon and CLI - publish events, dispatch to subscribers, inspect the dead-letter queue.

## Install

```
npm install -g @wadeck-app/queue-cli
```

## Usage

`queue <command> [options]`. Every command and flag: [docs/commands.md](docs/commands.md). The daemon auto-starts on any command that needs it.

## Waiting instead of polling

`queue wait <event>` and `queue wait ci` block until an event or a commit's CI is done, so an agent does not poll. An agent finds the event names and payload paths with `queue events list|show` (output kept even without a TTY); an undeclared name still waits but warns, `--strict` refuses it (exit 4). `<event>` may be a quoted pattern (`queue wait "dep.published.*"`; `*` one segment, `>` the rest; always double-quote, unquoted `>` is a shell redirect). Name each wait with `--name <who>.<what>` (an unnamed one is `anon.<pid>` and warns; a name will become mandatory): `queue push` then says `1 waiting: <name>` and `queue waiters` lists it. See [docs/wait.md](docs/wait.md).

## Subscribers

A `cli` subscriber command may template payload values with `{{ payload.field }}`; such a command runs without a shell. Rules, load-time errors and Windows `.cmd` limits: [docs/subscribers.md](docs/subscribers.md).

## Pushing events from your own program

Use [`@wadeck-app/queue-sdk`](packages/queue-sdk/README.md): it finds and starts the daemon, never throws and reports every failure. The wire contract and its versioning rules are in [docs/push-protocol.md](docs/push-protocol.md).

## Configuration and updates

Config dir: `QUEUE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/queue`, else `~/.config/queue/`. The `bin/queue.js` shim and the Node side resolve it the same way (the old `--config <dir>` flag of the Go launcher is gone; use the variable).

Ports: the queue daemon asks for `QUEUE_DAEMON_PORT` (default 47910), the relay daemon for `QUEUE_RELAY_PORT` (default 47911); integer 1024-65535, anything else makes the daemon and `queue start` / `queue relay start` exit 1 naming the variable and the value. If the port is taken the daemon takes the next free one (up to +10). Commands never use these variables to locate a daemon: they read `config.port` of their own config dir, so an isolated `QUEUE_CONFIG_DIR` finds its own daemon. `queue status` and `queue relay status` show the port in use. `queue start` on a running daemon warns when `QUEUE_DAEMON_PORT` differs from the real port.

Start wait: a command that spawns the daemon waits `QUEUE_DAEMON_START_TIMEOUT_MS` (default 5000; integer 1000-600000, anything else exits 1 with the fix).

Auto-updates in background on every invocation. Manual: `queue cli update`; `queue cli rollback` goes back to the version installed before the last update and keeps that newer version from being installed again (blocked-versions.json)
