# Relay anti-duplicate benchmark: plan (QUEUE-10)

Status: plan for the user's approval. Nothing is run or written beyond this file.

## Method

Deterministic, seeded, in-process simulation of a 5-node full mesh. One Node process, one thread, pure functions plus a virtual clock (priority queue of timed events). No sockets, no daemon, no `machine`, no real time. A run is `(variant, scenario, seed)`; the same triple always gives the same result.

Model (assumptions, all parameters in one config object, changeable):

| Parameter | Default | Source |
|---|---|---|
| Send latency per hop | 50-300 ms uniform | assumed |
| Wake of a sleeping peer | 8 s | measured by machine-owner (remote.md) |
| Sender timeout (answer lost) | 90 s, then retry | `remoteAction.ts` |
| Message loss before delivery | 1 % | assumed |
| Ack lost after delivery (sender retries, receiver already has it) | 2 % | assumed, this is what creates duplicates on the wire |
| Retries before dead letter | 3 | assumed, to be checked against the daemon's retry config |
| Dedupe TTL | 7 d | design note |

The model does NOT capture real network behavior, CPU cost of `machine run`, or TLS cost. It compares the protocols logically; a real multi-peer run is a separate step needing the user's explicit approval.

## Variants compared

| Id | Description |
|---|---|
| A1 | Origin-only: the ingress machine sends to all, nobody forwards. Dedupe set at receivers |
| A2 | Seen-by list in the marker, `seen` = delivered, forward on first receipt to peers not in `seen`, dedupe set, hop cap 3 (recommended) |
| A2t | As A2 but `seen` = targeted (added before the send succeeds) |
| A3 | Gossip: forward to k=2 random peers not known to have it, dedupe set, hop cap 3 |
| A4 | Naive flood: every machine forwards to all other peers on first receipt, no `seen`, dedupe set (upper bound on traffic) |
| A0 | No dedupe set at all, A2 otherwise (shows what the dedupe set is worth) |

## Scenarios (5 nodes, node 0 = ingress)

| Id | Case |
|---|---|
| S1 | All awake, one event |
| S2 | 1 sleeper woken late (its wake is triggered by the first send; it then forwards) |
| S3 | 2 sleepers woken late at different times |
| S4 | Two nodes receive the same ingress event at the same instant (webhook + assistant relay) and both relay |
| S5 | Lost ack: delivered, ack lost, sender retries |
| S6 | One peer offline for the whole window (no wake works) |
| S7 | The ingress node dies after sending to one peer only |
| S8 | Burst of 1000 events from the ingress in 10 s, with 1 sleeper |

## Metrics (per run, then aggregated)

| Metric | Meaning |
|---|---|
| Duplicates consumed | event delivered to a subscriber more than once on a node (the number that matters) |
| Duplicates on the wire | `relay receive` calls that hit an already-seen event (wasted calls) |
| Missed | nodes that never received an event that was reachable (awake at some point in the window) |
| Messages per event | total sends including retries |
| Extra wakes | wakes of a node that already had the event |
| Latency to last reachable peer | virtual ms from ingress to last delivery |
| Dedupe set size | peak entries per node and extrapolated bytes (about 80 B per entry) |
| Marker size | peak `seen` bytes in a message |
| Loop/hop violations | any chain over the hop cap, any event re-forwarded after seen |

## Size and cost

- Runs: 6 variants x 8 scenarios x 200 seeds = 9 600 runs. S8 (1000 events) is 1 run in 8 of its kind per variant-seed: the whole set is about 3 million simulated sends.
- Expected cost: well under a minute of single-thread CPU, under 100 MB of memory, no disk besides the results. No parallel workers, no loops waiting on real time. Estimated, to be confirmed by timing one scenario (S1, 200 seeds, a few milliseconds) before the full set; I stop if the one-scenario estimate exceeds 10x this.
- Run once, one process. No repeated runs to reduce noise: seeds are the repetitions.

## Output

- Code in `bench/relay-sim/` (outside the packages and outside `npm test`).
- Raw data: `bench/relay-sim/results/<date>_runs.json` (one row per run) and a summary table `results/<date>_summary.md` (mean, p95, max, error rate per variant x scenario).
- Sensitivity (optional, same cost class, only if the user wants it): ack-loss 0/2/10 %.

## What it will and will not tell

- Tells: which variant duplicates, misses or floods under each failure, and by how much.
- Does not tell: real latency, real machine-run cost, the effect of real sleep patterns. Results are as good as the assumed parameters above.

## Results (run 2026-12-23, approved by the user)

9 720 runs in 5.0 s on one thread (probe estimated 5.3 s). Code `bench/relay-sim/`, raw rows `results/2026-12-23_runs.jsonl`, tables `results/2026-12-23_summary.md` (also the ack-loss sensitivity 0/2/10 %, which cost nothing). Command: `node bench/relay-sim/run.mjs --sens`.

Reading (model assumptions apply; nothing here is a decision):
- With a dedupe set, no variant ever consumed an event twice, in any scenario (the run stops with an error if one did). The dedupe set is what makes duplicates harmless; without it (A0) a 5-machine mesh consumed an event about 32 times and sent about 36 messages instead of 4.
- A2 (`seen` = confirmed delivered) saves almost nothing: 14.8 messages per event against 16.4 for the naive flood (A4), versus 4.1 for A1/A2t. The acks come back after the next send is already out, so the marker rarely knows who has the event. The ingress sends one delivery per peer 100 ms apart; this is a property of the protocol, not of a seed.
- A1 and A2t (`seen` = targeted) are cheapest (4.1 msgs, almost no wire duplicates) but if the ingress dies right after its first send they miss 3 of 4 machines in 100 % of runs (A3 gossip: 1 of 4, also 100 %). A2 and A4 miss in 0.5 % of those runs.
- A3 gossip (k=2) costs 6 messages and reached every machine in the no-failure scenarios, but a 5-machine mesh is too small for it to save much, and it fails like A1 when the ingress dies.
- The mean latency of A1/A2t is higher (4.5 s vs 0.46 s) because a lost message (1 %) waits for the 90 s timeout; A2/A4 let a relay cover it. p95 is the same.
- Offline machine (S6): every forwarder retries it, so A2 and A4 put 4 dead letters per event where A1/A2t put 1.
- Two machines ingesting the same event with different dedupe keys (S4b): every variant consumes it twice per machine. The key must be the origin's own identity of the event (e.g. the webhook delivery id), not each machine's `eventId`.
- Burst of 1000 events: dedupe set 1000 entries per machine (about 80 KB at 80 B each), no loss, A1/A2t 4.1 msgs per event, A2/A4 14-16.

Caveats the model does not cover: in the real daemon the deliveries are persistent (WAL), so an ingress that crashes right after its first send RESUMES the others on restart: S7 is then a delay, not a loss, unless the machine is gone for good. The parameters are assumptions (the table above); real latency and `machine run` cost are not measured.

## Real networked benchmark (separate, later; not requested yet)

Prerequisites: the relay built (`relay receive/interest/status`), the manifest approved: ONE set per machine (see design note, Rollout v2). Scenarios: S1, S2 (thinkcentre asleep, woken by Wake-on-LAN), S5 (kill the answer on one machine), S6 (pc-wfollonier offline), S8 reduced (100 events). Metrics: same as above, read from `queue relay status --json` on each machine plus `queue wait` on the peers; wire duplicates and messages counted by the receivers. Load: at most 100 events and a few hundred `machine run` calls over minutes, on the user's machines: the plan with its expected load goes to the user for approval before any run. Entries: none beyond the 5-entry manifest.

## Results v2 (QUEUE-12, run 2026-12-23)

54 600 runs in 120.6 s (projected 85.7 s), N = 3, 5, 8, 10 variants, 10 scenarios (new: S7w ingress back after 120 s with its deliveries resumed from the WAL). Tables: `bench/relay-sim/results/2026-12-23_v2_summary.md` (recap, scaling, details, ack-loss sensitivity); raw rows `..._v2_runs.jsonl`. New variants: R1 ring successor, R2 ring successor + predecessor, K1 one random forward, D5 minimal marker + staggered delayed forward. Every variant keeps a local dedupe set (each machine consumes once); the wire may duplicate.

Reading (model, not a decision; protocol-level, so valid wherever the relay lives, queue or machine):
- Exactly-once local consumption is solved by the dedupe set alone; wire duplicates cost only messages, never double consumption (0 in 54 000 runs).
- The marker (A2, A2t, A3) is not what saves messages. Cheap sends with no marker (A1) cost N-1 messages (4.1 at N=5, 7.3 at N=8). Adding ONE forward step buys resilience for a small price: R1 (ring) 7.2 / 13.4 messages at N=5 / 8, D5 7.3 / 13.8, against 16-50 for the flood A4 and 15-42 for A2.
- Ingress dying for good (S7): A1/A2t/A3 lose the event for 100 % of runs; R1, R2, D5, A2, A4 miss in 0.5 %; K1 (one random forward) misses 53 % at N=5, 96 % at N=8 (a random single forward covers too little). With WAL resume (S7w) nobody misses, but A1/A2t deliver after the 120 s restart while R1/R2/A2/A4 deliver within seconds.
- Offline machine: ring and D5 put 2 dead letters per event, the flood and A2 put 4, A1 puts 1.
- Late wake (S3): no variant misses; a sleeper's 60 s cold boot sets the latency of every variant.
- Memory: the same for all (one entry per event and machine; 1000 events = 1000 entries, about 80 KB); markers up to 265 B (D5, A2t, A3) against 80 B.
- Opinion, not decided: R1 (send to all + ring-successor forward, no marker) gives the best cost/resilience ratio and is the simplest; D5 costs the same with slightly more machinery; R2 doubles the ring for 2-fault tolerance.
- Caveat: "consumed twice" of A0 in the recap is the mean over all scenarios incl. the 1000-event burst.
