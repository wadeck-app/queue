# distribute: queue events replicated by `machine distribute`

`machine` is the network layer (ordered, replicated log); queue only runs, exactly once, what the log decides. queue itself knows nothing of `machine`: everything specific lives in the plugin `packages/plugin-distribute`, shipped as `plugins/distribute.cjs` and started by `queue plugin distribute <args>`. Design and open points: `.claude/plans/2026-12-25_distribute-plugin-design.md`.

## State

| Part | State |
|---|---|
| Generic in queue: `queue push --origin-id <id> [--replayed]`, `queue plugin <name>` | built |
| Plugin: `apply push` (reads `MACHINE_LOG_*`), `manifest`, `alias`, `missed` | built, tested with simulated `MACHINE_LOG_*` |
| `distribute` action + `DistributeRunner` seam (propose side) | built and registered (`builtinActions.ts`); the runner starts `machine distribute --stdin -- <words>` (payload on stdin) and reads exit 0 (`done (entry n)` or `queued as <id>`), 1 failed (cause and Fix on stderr), 2 usage. Tested with a fake runner and a fixture `.cmd` shim; **never run against a real `machine` network yet** |
| Network-wide `distribute-allow` document, real two-node run | not done (machine) |

## Apply side

`machine` runs `<@queue> apply push <event> --stdin --apply-schema 1 --cli-foreground` on every node with `MACHINE_LOG_*` set. The plugin:

- refuses an unknown or missing `--apply-schema` (cause, and `queue cli update`: the command stays in the log until this node is updated);
- takes the origin id from `MACHINE_LOG_PROPOSAL_ID` (same on every node: the daemon runs it once, 7 days) and the age from `MACHINE_LOG_AT`; a missing variable is refused naming it;
- an entry dated more than `futureTolerance` (default 5 min) in the future is refused naming `MACHINE_LOG_AT`;
- an entry older than `replayMaxAge` is pushed with `--replayed`: recorded, no subscriber runs, no wait released, and a `[warn]` line says so (if the entry was live, the clock of the proposer is behind);
- calls `queue push <event> --stdin --origin-id <id> [--replayed]` and ends with its exit code.
- exit codes read by machine: `0` done, `10` refused by this node's own rule (unlisted event, bad flags, missing `MACHINE_LOG_*`, far-future date, empty or non-JSON or over-6000-byte body: not a failure), `75` apply schema newer than this queue (update queue here), anything else failed. The first stderr line of an exit-0 run is kept by machine as a note: a replay's `[warn]` comes first.

`<configDir>/distribute.yml` (unknown key or bad value refused, naming the file and the fix):

| Key | Default | Bounds | Why |
|---|---|---|---|
| `replayMaxAge` | 6d | 1h to 6d | Max = dedupe TTL (7d) minus 1 day: the memory runs from the moment this node claimed the id, the age from the proposer's date, so a proposer clock ahead by up to a day must not open a gap. Min 1h: a proposer clock a little behind must not turn live entries into replays |
| `futureTolerance` | 5m | 1m to 1h | A far-future date would stay "live" and run again after the dedupe memory forgot it |
| `events` | none | list of event names | The announced events. `manifest` prints ONE literal allow entry per name (machine's templates cannot hold a literal prefix plus a typed name, so there is no typed-name entry); `apply push` refuses any name not listed on this node, loudly (the command stays in the log). Empty or absent: `manifest` fails with the fix |

**Apply schema.** The number is part of the signed command text. A new format is a new number, a new entry, a new signature. Upgrade rule: update queue on EVERY node before any proposer emits a higher number; a lower one stays valid while this queue knows it.

**Limits.** Payload at most 6000 bytes (machine's `log.maxCommandBytes` default), refused loudly, never cut. The non-atomic dedupe window of push-protocol.md stays (a daemon killed between the WAL write and the id write may run a retried entry twice).

## Entries that ran nothing

An entry recorded as replayed is in the history and ran no subscriber. `queue plugin distribute missed` lists them for the last 7 days (age, event, eventId); `queue status` shows a `replayed:` line with their count when it is not 0 (`replayedCount` in `--json`, always present). Run one with `queue replay <eventId>`.

## What the admin of each node applies

```
queue plugin distribute alias --machine <this-node> --cli-foreground    # prints: machine admin cmd-alias set <node> queue "<node> <global install>/bin/queue.js plugin distribute"
queue plugin distribute alias --check "<signed text>" --cli-foreground  # after an install moved: does the signed alias still match?
queue plugin distribute manifest --cli-foreground | machine batch-allow <peer> --manifest -
```

- The alias is signed and points at the GLOBAL npm install of queue (`<node> <install>/bin/queue.js plugin distribute`, like the `<@mver>` alias of machine-cli). No generated file, no rewrite after `queue cli update`: an update keeps the path. If the install moves (another Node version folder or npm prefix) the old alias fails before queue starts; the only fix is to sign the new text again, which `alias --check "<signed text>"` prints.
- Paths hold only `[A-Za-z0-9._/:@+-]`: no space. A Node or install path with a version number is refused unless `--allow-versioned-node` (it moves at the next upgrade). The real global path often holds the Node version (nvm): give the stable link of the Node folder instead, with `--node <link>/node.exe --bin <link>/node_modules/@wadeck-app/queue-cli/bin/queue.js` (yoga6: `C:/App/nodejs`, a junction to `C:/App/nvm/v24.13.0`).
- Nothing here signs or grants: the admin picks the entries.

## Propose side (not usable yet)

`action: distribute` with `with: { event, payload }` (no `to`: every node) proposes `<@queue> apply push <event> --stdin --apply-schema 1 --cli-foreground`, the payload on stdin. Proposing is at-least-once (a retry after a lost answer is a new proposal id: the event can run twice, the consumer dedupes on a payload field); each proposal is exactly-once per node.
