# distribute: queue events replicated by `machine distribute`

`machine` is the network layer (ordered, replicated log); queue only runs, exactly once, what the log decides. Design and open points: `.claude/plans/2026-12-25_distribute-plugin-design.md`.

## State

| Part | State |
|---|---|
| `queue push <event> --stdin --from-machine-log --apply-schema 1` (apply side, every node) | built, tested locally with simulated `MACHINE_LOG_*` |
| `queue distribute manifest\|alias\|launcher`, launcher refreshed by `queue cli update` | built |
| `distribute` action + `DistributeRunner` seam (propose side) | built over a fake runner; **not registered** (`builtinActions.ts`): `machine distribute run` does not exist yet, its arguments are not guessed |
| Network-wide `distribute-allow` document, real two-node run | not done (machine) |

## Apply side

`machine` runs the replicated command on every node with `MACHINE_LOG_*` set. `queue push ... --from-machine-log`:

- takes the origin id from `MACHINE_LOG_PROPOSAL_ID` (same on every node: the daemon runs it once, 7 days), the age from `MACHINE_LOG_AT`; a missing variable is refused naming it;
- refuses an unknown or missing `--apply-schema` (cause, and `queue cli update`: the command stays in the log until this node is updated);
- records an entry older than `replayMaxAge` as a replay (no subscriber runs), see [push-protocol.md](push-protocol.md) "Replay of an old event".

**Apply schema.** The number is part of the signed command text. A new format is a new number, a new entry, a new signature. Upgrade rule: update queue on EVERY node before any proposer emits a higher number; a lower one stays valid while this queue knows it.

**Limits.** Payload at most 6000 bytes (machine's `log.maxCommandBytes` default), refused loudly, never cut. The non-atomic dedupe window of push-protocol.md stays (a daemon killed between the WAL write and the id write may run a retried entry twice).

## What the admin of each node applies

```
queue distribute launcher                       # writes <configDir>/launcher/queue-launch.js
queue distribute alias --machine <this-node>    # prints: machine admin cmd-alias set <node> queue "<node.exe> <launcher>"
queue distribute manifest --cli-foreground | machine batch-allow <peer> --manifest -
```

- The alias is signed and names the launcher, which runs the CURRENT `bin/queue.js`: an install that moves (the global folder is named after the Node version) needs no new signature. `queue cli update` rewrites the launcher, `queue cli self-check` checks it.
- Paths hold only `[A-Za-z0-9._/:@+-]`: no space. A Node path with a version number is refused unless `--allow-versioned-node` (it moves at the next upgrade).
- The launcher starts the shim with the same Node, arguments, stdio and environment (`MACHINE_LOG_*` included), no shell; tested with a fake bin.
- Nothing here signs or grants: the admin picks the entries.

## Propose side (not usable yet)

`action: distribute` with `with: { event, payload }` (no `to`: every node) proposes `<@queue> push <event> --stdin --from-machine-log --apply-schema 1 --cli-foreground`, the payload on stdin. Proposing is at-least-once (a retry after a lost answer is a new proposal id: the event can run twice, the consumer dedupes on a payload field); each proposal is exactly-once per node.
