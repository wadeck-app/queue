# Queue `distribute` plugin: design (QUEUE-25)

> UPDATE 2026-12-25 (user rule: queue knows nothing of machine). Built shape: generic `queue push --origin-id [--replayed]` + `queue plugin <name>` in queue; everything machine-specific is the plugin program `plugins/distribute.cjs` (`apply push`, `manifest`, `alias`, `launcher`). The command texts are `<@queue> apply push <e:name(dot)> --stdin --apply-schema 1 --cli-foreground` (no `--from-machine-log`, the flag is gone). Replay limits: replayMaxAge 1h..6d (default 6d), futureTolerance 1m..1h (default 5m). The current spec is `docs/distribute.md`; the sections below are the original design.

Status: DESIGN ONLY, nothing built. Waits for the coordinator's go once `machine distribute run` is verified. Sources: machine `tool-applier-contract.md` section 9 (D-LOG-12, proposed, not built), `command-aliases.md`, queue `docs/remote.md`, `docs/push-protocol.md` ("Exactly-once for a relayed event"). Everything about machine's future verbs is as that proposal states it; UNVERIFIED until built.

## 1. Shape

- New package `packages/plugin-distribute`, sibling of `plugin-remote`. Same contract: an `ActionPlugin` (`action: distribute`, `with: { event, payload }`, no `to`: the whole network) registered in `builtinActions.ts`; a `DistributeRunner` seam (like `MachineRunner`) that calls `machine distribute run <alias command> --stdin`. Tests use a fake `machine`.
- It also PRINTS what the admin applies, and runs nothing: `queue distribute alias` (the alias definitions of this node) and `queue distribute manifest` (the allow set, manifest v1 of `machine batch-allow`, same grammar as `queue remote manifest`). machine reads nothing from queue.
- Queue's receiving side is an ordinary CLI command, run by machine on every node: no daemon port, no new protocol.
- Out of scope here: `wait`. It reads a state, replicates nothing: it stays `queue wait --remote` (plugin-remote).

## 2. Typed command catalogue (starts with `push`)

| Command text (replicated, typed values only) | Stdin body | Effect on every node | Idempotent |
|---|---|---|---|
| `<@queue> push <e:name(dot)> --stdin --from-machine-log --cli-foreground` | the payload JSON | pushes the event into the local queue | yes (section 4) |

- `--from-machine-log` is new: `queue push` reads `MACHINE_LOG_PROPOSAL_ID` and uses it as the `originId` (and `MACHINE_LOG_PROPOSER`, authenticated, as the event's origin). It fails loudly (exit 4, says which variable is missing) when run outside `distribute`, never a push without id.
- `--cli-foreground` stays: `machine` starts the command with pipes and the shim discards output and stdin without it.
- The event name is typed (`<e:name(dot)>`, at most 64 characters, not `queue.*`): a payload never chooses it. One entry covers every event.
- Exit code is the result (0 done, non-zero failed with the first stderr line). A `duplicate: true` answer is exit 0.
- A new operation is a new row, a new entry, a new signed set: said before it is added.

## 3. Alias definitions per OS and the allow set

`<@queue>` is defined by each node's admin, one text per OS, printed by `queue distribute alias` (applied with machine's alias verb, `machine admin cmd-alias set`, syntax in `command-aliases.md`):

| OS | `<@queue>` expands to |
|---|---|
| Windows | `C:/App/nodejs/node.exe C:/Users/<user>/.config/queue/launcher/queue-launch.js` (as measured on this machine) |
| Linux / macOS | `<node path> <home>/.config/queue/launcher/queue-launch.js` |

- Constraint: alias text and typed entries only accept `[A-Za-z0-9._/:@+-]` words, split on single spaces: no space in either path (`C:/Program Files/...` is refused). The printer checks it and says what to change.
- Allow set = the one entry of section 2 (stdin rule: none; the body is the replicated stdin). Entries must be signed on EVERY node for EVERY proposer (N x (N-1), machine says no shortcut exists). Alias, allow entries and message rights must exist before a node's first catch-up, else its entries are recorded failed/skipped and never retried.
- `queue distribute manifest --check` validates offline with `machine batch-allow --check`.

## 4. Idempotence on `MACHINE_LOG_PROPOSAL_ID`

- The alias entry declares `idempotent: true`; a re-run after a machine crash pushes with the same `originId` and queue answers `duplicate: true` (dedupe set, 7 days, survives restart).
- Residual window (documented in push-protocol.md): a daemon killed between the WAL write and the id write forgets the id; a re-run then pushes twice. Closing it needs the id written atomically with the WAL record: queue work, listed as a prerequisite, not done.
- DECIDED (coordinator, QUEUE-26, built): replay rule. An entry whose `MACHINE_LOG_AT` is older than `replayMaxAge` (`distribute.yml`, default and maximum = dedupe TTL 7 d) is pushed with `replayed: true` (protocol 1.9.0): history and dedupe updated, no subscriber, audit line on stderr. Younger entries run normally, so a node that was off still fires. The age decides; `MACHINE_LOG_CATCHUP` is a hint quoted in the audit only. Spec: `docs/push-protocol.md` "Replay of an old event".
- ACCEPTED for v1: the non-atomic window above stays, no storage change.
- Apply-schema number (TO BUILD with the `distribute` action): every catalogue command carries a schema number; apply refuses an unknown one loudly (cause + fix: update queue on this node). Upgrade rule: a node is updated BEFORE any proposer emits a command of a higher number; a command of a lower number stays valid.

## 5. Size: 64 KiB vs 16 KiB

- Today `queue push --stdin` and the `remote` action accept 64 KiB. `distribute` is bound by machine: 16 KiB before sealing, `log.maxCommandBytes` (default 6000, applies to what exactly: UNVERIFIED), stdin 32 KiB, 30 s.
- The plugin refuses an over-size payload at config validation when it is static and at run time otherwise, permanently (dead letter, no retry), with the limit and the fix ("send an id, not the document"). One constant, set from machine's confirmed limit; until confirmed, 6000 bytes of payload. No by-reference mode (machine: undesigned).

## 6. A launcher path that survives `queue cli update`

- Today the bundle path moves: the global install lives under the node version (`.../nvm/v24.13.0/node_modules/@wadeck-app/queue-cli/`), so a Node upgrade moves it, and a signed alias would be stale on every node (new passphrase each time).
- Design: a one-line launcher `<configDir>/launcher/queue-launch.js` that `require`s the current `bin/queue.js`. `queue cli update` and `queue cli self-check` rewrite/check it (the updater already runs after each install). The alias points at the launcher, so a bundle move needs no new signature; only a move of the node binary or of the config dir does.
- The node binary: this machine's `C:/App/nodejs/node.exe` is a stable link; elsewhere `queue distribute alias` prints what it finds and refuses a version-numbered path with a warning.
- UNVERIFIED: that machine launches `node.exe launcher.js ...` with the env vars intact on Windows (no shell); to test with a fake first.

## 7. Build order (each test first, after the go)

1. `--from-machine-log` in `queue push` (+ failure when the variable is absent).
2. Launcher file + updater/self-check hook.
3. `queue distribute alias` / `manifest` (pure printers, offline-testable).
4. `plugin-distribute` action over a fake `DistributeRunner`.
5. Real run against `machine distribute run` on two nodes, then docs (`docs/distribute.md`) and the product-vision gap table.

## 8. Decisions needed

- Network-wide `distribute-allow` document: built by machine-owner (one admin-signed document per tool); `queue distribute manifest` prints its body (QUEUE-28).
- Size: keep refusing a payload over 6000 B loudly.
- ssh transport: not covered; machine's ssh model is not known to queue.
