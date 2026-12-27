# Commands

Reference of the `queue` commands (moved out of the README).

```
queue <command> [options]
```

| Command | Description |
|---------|-------------|
| `push <event> <json> [--project <p>] [--direction to-parents\|to-children] [--timeout <dur>]` | Publish an event |
| `retry --event <id>` | Re-enqueue a failed event |
| `replay <eventId> [--cwd <dir>]` | Resubmit a past event's payload as a new event tagged `replayOf` (manual testing) |
| `history [--event <name>] [--subscriber <id>] [--project <p>] [--status success\|failed\|dlq\|filtered] [--since <-Nd\|-Nh\|-Nm>] [--limit\|-n <N>] [--offset <N>] [--follow\|-f] [--json]` | List past events and how each subscriber ended |
| `history --event-id <id> [--json]` | Show one entry (payload and outcomes) by its eventId; exit 1 when the history no longer holds it |
| `status [--json]` | Show daemon and queue status (and the events recorded as replayed in the last 7 days, when there are some) |
| `list-subscribers [event] [--json]` | List registered subscribers |
| `dlq list` | List dead-letter entries |
| `dlq replay --id <id>` | Replay a dead-letter entry |
| `dlq clear [--id <id>]` | Clear one entry, or the whole DLQ without `--id` (the count is printed); `--id` without a value or an unknown id exits 1 |
| `wait <event> [--when <expr>] [--since <d>] [--name <who>.<what>]` | Block until a queue event is recorded |
| `wait ci [<sha>] [--workflow <name>] [--timeout <dur>] [--name <who>.<what>] [--json]` | Block until the GitHub CI of a commit is done |
| `waiters [--history [--since <d>] [--name <glob>] [--outcome <o>] [--limit N]] [--json]` | Who is waiting now (`queue push` counts them), or who waited, from when to when and how it ended |
| `events list [--source S] [--prefix P] [--match PAT] [--declared-only] [--terminal] [--json]` | List the declared events and what was seen |
| `events show <name> [--json]` | Schema, example, `--when` paths and a ready `wait` command |
| `events register --source S --file <events.json>` | Declare the events of a non-Node program |
| `sub list\|add\|remove\|edit ...` | Manage `subscribers.yml` entries (`cli`, `http`, `action`); `queue sub --help` |
| `relay start\|stop\|status [--json]` | Webhook relay client (`relay.yml`); `relay webhook list\|history` query the remote relay |
| `start` / `stop` | Start or stop the daemon manually |
| `logs [--follow]` | Tail daemon logs (`cli logs` is the same) |
| `cli self-check` | Validate installation |
| `cli update` | Apply a pending update immediately |

The daemon auto-starts on any command that needs it; `queue start` is only needed to pre-warm it. `QUEUE_PROJECT` is the default project of `push`; `history`, `status` and `dlq list` are global views and filter on an explicit `--project` only.