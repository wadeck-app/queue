# Relay mode: design note (QUEUE-10)

Status: proposal. Points 1-3 await the user's decision. Everything marked "assumed" is unverified. Context: `docs/remote.md`, `docs/subscribers.md` (Loop guards), QUEUE-9 report.

## Fixed by the user

Per-machine config; fan-out to the whole network; mandatory dedupe; wake sleeping targets.

## Shared mechanism (reversible choices, mine)

- **Config**: `relay: { events: [<patterns>], peers: all | [<names>] }` on the relaying machine. Off by default; `events` is explicit (no implicit forwarding), `queue.*` never forwarded.
- **Forwarding**: superseded by "Full mesh, roles, duplicates, authorizations" below (the user wants a full mesh with relay-only and consumer machines).
- **Marker**: `relay: { origin: <machine>, eventId: <origin first-push id>, hops }`, set by the receiving daemon only, never read from a push body (same rule as `meta.origin`).
- **Transport**: a new command `queue relay receive --stdin` (envelope JSON: event, payload, marker) instead of overloading `queue push --stdin`. Its own admin entry, so the policy can say "this peer may relay to me" without allowing arbitrary `queue push`. Needs a new allow entry in `queue remote manifest`.
- **Dedupe**: receiver keeps a persistent set of `origin:eventId` with a TTL (7 d); a repeat is acknowledged (exit 0) and dropped. This also absorbs the at-least-once retry of `machine run`.
- **Delivery**: a synthesized `relay` action subscriber per interested peer, so retry, DLQ and `queue dlq replay` come for free.
- **Wake**: `machine run` already wakes a Wake-on-LAN-configured peer (about 8 s). Nothing to build, but only interested peers are sent to, so only they are woken.
- **Event name**: unchanged on the receiver (existing waits and subscribers match). The marker tells it apart.
- **Caller identity** (machine-owner, read from code, not run live; machine commit b15f130): the target command gets `MACHINE_CALLER_ID` (peer uuid) and `MACHINE_CALLER` (name), set by the daemon from the authenticated session. `relay receive` binds the marker origin to `MACHINE_CALLER_ID` (name for display only) and refuses a body claiming another origin. To confirm live: a child process may scrub the env. Each receiver allows `relay receive` only to the peers it trusts.

## Full mesh, roles, duplicates, authorizations (user feedback)

Wanted: full mesh, machines split into relay-only and consumers, relay everything, few duplicates, few authorizations, consume only what interests.

### Roles (proposal)

User correction: roles are cumulative, no pure leaf. Every machine that is awake may forward AND consume; a late-woken sleeper forwards too. So there is one behavior for all, switched by config (`relay.enabled`, `relay.accept` patterns, `relay.trust` list); "relay-only" is just a machine with no `accept-relayed` subscriber, and a machine that never ingests simply never originates. Every machine is therefore both a possible sender and a possible receiver towards every other.

### A. Anti-duplicate

Correctness never depends on the mechanism: every receiver keeps the persistent `origin:eventId` set (7 d) and drops a repeat with exit 0. The options only reduce traffic.

| Option | Pro | Con |
|---|---|---|
| A1. Origin-only fan-out: the ingress machine sends to all, nobody forwards | Zero duplicates but retries; simplest | Not a mesh: a peer the ingress cannot reach never gets the event |
| **A2. Seen-by list in the marker: a relay forwards on first receipt to the peers not in `seen`, adding the targets of this very fan-out to `seen` before sending** | Mesh (a reachable relay covers for an unreachable one); in the normal case each peer gets one copy; concurrent forwards that cross are absorbed by the dedupe set | `seen` grows with the mesh (5 uuids, a few hundred bytes); two relays that receive at the same moment can both send to the same peer: one wasted call, dropped by dedupe |
| A3. Gossip to k random peers | Scales to large networks | Non-deterministic, may miss a peer: useless at 5 machines |

Recommendation: A2. Cost on 5 machines with 1 ingress relay and 4 targets: 4 sends; with 2 relays: at most 4 + a few forwards.

#### A2 with a late-woken machine

- `seen` records who HAS the event, not who was targeted. A sender adds a peer only after the delivery to it succeeded (`relay receive` exit 0, duplicates included). Targeted-but-failed peers stay out, so another relay can cover them.
- Concurrency (two relays send to the same peer at once): absorbed by the receiver's persistent dedupe set (TTL 7 d, longer than any sleep); the wasted call is the only cost.
- A sleeper W woken by R1 receives E with `seen` = what R1 knew. W forwards E to peers not in `seen`, adds them as they succeed, then records E. A peer that already got E from another relay answers exit 0 and drops it.
- A relay that sleeps through E never gets it later by itself (no carriers): it receives only events sent after its wake, and a failed delivery to it lives in the sender's DLQ until replayed. Late forwarding by W only helps peers that were awake and missed E.
- Safety: `hops` in the marker (cap 3) bounds any chain; a full mesh needs 2.

### B. Fewest authorizations (every machine may forward)

Relay mode uses ONE fixed command, `queue relay receive --stdin` (event name in the body: no per-event entry, unlike today's `queue push <e:name>`). The receiver filters the body's event with its own config (`relay.accept`) and checks the caller with `MACHINE_CALLER_ID` (`relay.trust`), both outside the policy.

Fact (machine-owner, read from the CLI help, not run live): `admin allow <machine> -- <command>` and `allow-set` edit the target's DEFAULT list, valid for every trusted peer that calls it; there is no per-peer flag in the admin-signed flow. Per-peer "own lists" exist only through `machine policy allow --peer` on the target in local-policy mode. So B1 below is not reachable with admin-signed policies; B2 is the scheme. Counts (N=5 machines):

| Option | Entries to sign | Pro | Con |
|---|---|---|---|
| B1. One entry per ordered pair (per-caller lists) | 5 x 4 = 20 | The policy itself says who may send | Most signing; each new machine adds 2(N-1) entries |
| **B2. ONE entry per receiver in its default list (valid for every peer), who may send enforced by `relay.trust` (caller uuid) in the queue config** | 5 (a new machine adds 1 on itself, plus nothing on the others if they trust by uuid list in their config) | Minimal signing; same command text everywhere, so one manifest, one `machine batch-allow` per machine | Every enrolled machine can CALL it; the allow-list of senders is queue's, not the admin's (unsigned local config). A compromised enrolled machine is stopped only by `relay.trust` and `relay.accept` |
| B3. Default-list entry + per-caller block for untrusted machines | 5 + blocks | The admin can cut a machine with a signed block | Blocks are per command text, not per caller (no `--peer`): cannot target one machine; not usable |

Recommendation: B2 (5 entries). In both cases the receiver verifies `MACHINE_CALLER_ID` against `relay.trust` and refuses a body whose `seen`/origin does not make sense. Blast radius of a compromised machine: any event matching the receivers' `relay.accept`, same as today's remote action.

### C. Interaction with decisions (1) and (2)

- Decision (1) `accept-relayed` stays a per-subscriber local choice, independent of the role: a relay can consume too.
- Decision (2) simplifies: because every relay sends EVERYTHING to everyone, the consumer filters locally (its subscribers decide, nothing to declare for correctness). The interest list is then needed only for the wake cost: waking a sleeping machine for an event it ignores.

| Wake policy for a sleeping consumer | Pro | Con |
|---|---|---|
| W1. Always wake | No interest list at all | Every event wakes every sleeper (thinkcentre wakes for each GitHub event) |
| **W2. Wake only when its cached interest matches (cache pulled by `queue relay interest --json`, TTL 10 min); no cache yet: wake** | Sleepers sleep unless concerned | Stale cache can skip a wake; with no carriers the skipped event is missed (it is still forwarded without waking, `--no-wake`, and reaches a machine that happens to be awake) |
| W3. No wake (never `--wake`) | Zero wake cost | A sleeper misses everything |

Recommendation: W2. The event is always SENT to every peer (awake ones consume it), only the wake is conditional.

## Point 1: may a relayed event trigger `cli` / `agent-wake` subscribers?

| Option | Pro | Con |
|---|---|---|
| A. Visible and waitable only | Safest: a compromised peer cannot run commands here | Remote machines cannot react (wake an agent), which is the stated use case |
| **B. Per-subscriber opt-in `accept-relayed: true`, default false** | Explicit, per subscriber, any type; existing subscribers unchanged | One more field; the user must add it where wanted |
| C. All subscribers fire | Zero config | A relayed event runs every `cli` subscriber of that name: injection by any peer |

Recommendation: B.

## Point 2: how a machine declares its interest

| Option | Pro | Con |
|---|---|---|
| A. None: send everything to all peers | Trivial | Wakes every sleeper for events it ignores |
| **B. Pulled interest: each peer exposes the patterns of its `accept-relayed` subscribers (`queue relay interest --json`, one allow entry); the relay caches it (TTL 10 min, refreshed on every contact)** | Follows the subscribers, no double config; only interested peers are woken | Cache can be stale: a new subscriber misses events for up to the TTL; a sleeping peer's interest is its last known |
| C. Static per-peer patterns in the relay's config | Simple, no pull, deterministic | Double maintenance; drifts from the subscribers |

Recommendation: B, with C as an override (`peers: { thinkcentre: [patterns] }` replaces the pulled list). Stale cache is a stated limit.

## Point 3: offline peers until carriers (MACH-119)

| Option | Pro | Con |
|---|---|---|
| **A. Best effort: wake, retry, then DLQ (manual replay)** | Nothing new; carriers plug in later | An event missed while a peer is off stays missed unless replayed |
| B. A queue-side outbox per peer with TTL | Catch-up now | Duplicates what carriers will do; second store to maintain |
| C. Wait for carriers | No throw-away work | Feature blocked on machine |

Recommendation: A for v1. Carriers (MACH-119) are design only and carry signed policy/key documents, not app payloads (machine-owner): not relied on. Delivery goes through one function `deliver(peer, envelope)` keyed by `(origin:eventId, peer)`; carriers replace its transport, the receiver's dedupe already tolerates late and repeated deliveries.

## Impacts

- Protocol: unchanged (marker is daemon-internal); `subscribers.yml` schema grows (`accept-relayed`), `queue.relay.*` DLQ events are not planned.
- Docs: `docs/remote.md` (new section), `docs/subscribers.md`; threat model entry (a peer can inject events into a machine that opts in).
- Tests: need a fake `machine` (exists) plus a two-daemon relay test with `createIsolatedCliEnv()`.

## Rollout: allow entries the user approves, per machine

One entry per receiver, same text everywhere (B2, 5 entries):

```
machine admin allow <receiver> --stdin json --stdin-max 64k --stdin-chars utf8-text -- queue relay receive --stdin --cli-foreground
```

(exact text confirmed once the command exists; `queue remote manifest --relay` will print it as a manifest.)

| Receiver | Policy mode | Where the user approves |
|---|---|---|
| yoga6 | admin | machine page of app-core (admin), or `machine admin allow-set yoga6 <set-id> --all-entries` |
| midgard2 | admin | same |
| mac-m2 | admin | same |
| thinkcentre | admin | same |
| pc-wfollonier | local | on that machine, CLI: `machine policy allow --stdin json --stdin-max 64k --stdin-chars utf8-text -- queue relay receive --stdin --cli-foreground` (not reachable from the admin page; flags to confirm with `machine help policy`) |

- The sending side needs nothing signed: a sender only calls `machine run <peer> -- queue relay receive --stdin`; each machine is a receiver of the other four.
- Each machine also needs `relay.trust` (the four others' uuids, from `machine peer list`) and `relay.accept` in its queue config: local files, no signature.
- Not part of the plan until requested: any real multi-peer run. The simulation touches no peer.

## Rollout v2: ONE manifest, one approval per machine (user requirement; supersedes the table above)

The user will not approve entries one by one. Everything the feature AND its later real-peer tests need is in one manifest, `queue relay manifest` (new, or `queue remote manifest --relay`; same JSON manifest v1 as today, validated offline with `machine batch-allow --check`).

| # | Entry (typed, one text for every machine) | Used by |
|---|---|---|
| 1 | `queue relay receive --stdin --cli-foreground` (stdin json, 64k, utf8-text) | the relay itself AND every test event: the event name is in the body, so any test name needs no entry |
| 2 | `queue relay interest --json --cli-foreground` | wake decision (W2), tests of the interest cache |
| 3 | `queue relay status --json --cli-foreground` | diagnostics and tests: dedupe-set size, per-event received/dropped/consumed counters (read-only) |
| 4 | `queue wait <e:name(dot)> --since <d:duration(1,31536000)> --timeout <t:duration(1,60)> --name <n:name(dot)> --json --cli-foreground` | tests: has event X arrived on that peer (already in `queue remote manifest`) |
| 5 | same with `--after-id <a:uuid>` (already in `queue remote manifest`) | tests, wait cursor |

5 entries per machine, 25 across the 5 machines, but approvals: 1 set per machine = 5 approvals, never more, whatever the number of scenarios. Test events use a reserved name (`relay.test.<run>`) accepted by `relay.accept` only while a test flag is set on that machine (local config, unsigned). Each test case is a command already covered by entries 1-5 (push the test event on the ingress locally: no policy, it is the local queue).

What cannot be covered by entries, and is done by hand or locally, never by the manifest: making a peer sleep or go offline (physical or `machine` suspend by the user), killing the ingress daemon (local), injecting a lost ack (local test hook on the sender, no policy).

| Machine | Approved where | How |
|---|---|---|
| midgard2, mac-m2, thinkcentre | app-core machine page (admin) | the set is requested once per target from any machine: `queue relay manifest \| machine batch-allow <peer> --manifest -`, then ONE `allow-set <peer> <set-id> --all-entries` click each |
| yoga6 (this machine, admin) | same page | to verify: how an admin signs a set for ITSELF (a set is requested by a caller). Fallback: another machine requests it |
| pc-wfollonier (policy mode local) | on that machine, CLI | asked of machine-owner: does `machine policy` accept a manifest in one step? If not, 5 `machine policy allow` commands in a single pasted block |

Requests needed: 5 (one per target). Approvals by the user: 4 clicks + 1 local step on pc-wfollonier. A new test scenario later adds nothing to approve; a new COMMAND (not a new event name) would need a new set, and I will say so before adding one.

### Rollout v2: facts from machine-owner (help/code, not run live)

- pc-wfollonier (mode `local`): NO one-step set. Only `machine policy allow -- <cmd>` per entry (a local passphrase each) or `policy install <signed.json>`. Filed as MACH-168 (recommended there: `policy allow --manifest <file|->`, one review, one passphrase). Until built: 5 passphrases on that machine, or the offline sign + install route (to check).
- yoga6 (admin) for itself: a machine cannot request a set from itself (`batch-allow <self>` answers with the `admin allow` advice), and `admin allow` has no `--manifest`. One signature today: ANOTHER machine sends `machine batch-allow yoga6 --manifest -`, yoga6's admin signs it with `allow-set`; not verified that signing a set held on itself works. Fallback: 5 `machine admin allow yoga6 -- ...` commands.
- Consequence for "one approval per machine": 3 machines (midgard2, mac-m2, thinkcentre) one click each, yoga6 one click only via a request from a peer (unverified), pc-wfollonier 5 passphrases until MACH-168. Choosing between waiting for MACH-168 and the 5-passphrase step is the user's.
