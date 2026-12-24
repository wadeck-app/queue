# Real-network benchmark of the 4 relay approaches: plan for approval (QUEUE-17)

Status: PLAN ONLY. Nothing is run, installed or signed until the user approves this plan AND its load (section "Load"). Reference: simulation `bench/relay-sim/results/2026-12-23_v3_summary.md` and `_v5_summary.md`. Estimates below are marked; a one-event pilot measures them before any series.

## What is tested

| approach (as in the simulation) | meaning |
|---|---|
| `all`, retry 3 | The entry machine sends to every other machine; nobody forwards. |
| `all+ring`, retry 3 | The same, and each receiver forwards once to the next machine of a fixed circle. |
| `all+cover(late-targets)+stagger`, retry 3 | The same, and each receiver waits rank x 2 s, then forwards only to machines no marker covers. |
| `flood`, retry 3 | Each receiver forwards to every machine except the sender. |

Wake is OFF by default; only thinkcentre (registered listener) is woken, by the sender. Each machine consumes an event once (dedupe set).

Machines: 4 real ones, so **N = 4, not 5** (midgard2 is away): yoga6 (entry, this machine), mac-m2, thinkcentre (passive, Wake-on-LAN about 8 s), pc-wfollonier (policy mode local). The N = 5 result stays simulated; the report compares the real N = 4 numbers with the simulation re-run at N = 4 (same code, `nodes = 4`), not with N = 5.

## Harness (throwaway, outside the product)

The relay is not built (MACH-171 decides where it lives), and a peer only runs commands that its admin allowed, so the forwarding logic has to run on each machine. Proposal, to decide:

| option | what | pro | con |
|---|---|---|---|
| **H2 (recommended)** a single script `bench/relay-real/harness.mjs` | per machine, once: `curl -fsSL <raw url of the public repo> -o harness.mjs` and `node harness.mjs install` (adds ONE local `cli` subscriber on `bench.relay.*`, prints the undo); at the end `node harness.mjs uninstall` and delete the file | tests the real receiver-side logic (dedupe, forward, stagger); no product change; fully removable | 2 local commands per machine (yoga6 by me, mac-m2 / thinkcentre / pc-wfollonier by the user or by the user's own session on each) |
| H1 | hidden experimental command inside the queue CLI | no manual step per machine | puts relay code into the product before MACH-171 decides; a CLI release to undo |
| H3 | controller on yoga6 only emulates every forward with `machine run` | no deployment | measures only the cost of `machine run`; dedupe and receiver logic NOT tested; pc-wfollonier outbound untested |

Recommendation H2. H3 is the fallback if the user refuses to touch the other machines (then the report says plainly what is not tested).

How it works: the controller (on yoga6) pushes `bench.relay.<run>.<n>` locally with a payload `{ run, id, approach, origin, hops, marker, t0 }`. On each machine the `cli` subscriber receives the envelope on stdin, applies the approach (dedupe set in a local file, forward by `machine run <peer> -- queue push bench.relay... --stdin`), and records `bench.consume` (first time) or `bench.dupdrop` (repeat) as local events with the local time. After a scenario the controller reads them with `queue history --event bench.consume... --json` (local, or `machine run` for the peers). Hard cap: hop count 3 in every message, so a bug cannot loop.

## Commands the peers must allow: ONE set per machine

Printed by `node harness.mjs manifest` (same JSON manifest v1 as `queue remote manifest`), sent with `machine batch-allow <peer> --manifest -`, signed in one `allow-set`:

| # | entry | used for |
|---|---|---|
| 1 | `queue push <e:name(dot)> --stdin --cli-foreground` (stdin json 64k) | every send and forward (already in `queue remote manifest`) |
| 2 | `queue history --event <e:name(dot)> --since <s:duration(1,86400)> --limit <n:int(1,500)> --json --cli-foreground` | the controller reads what each machine recorded (read-only) |

2 entries per machine. Approvals: mac-m2 and thinkcentre one set each from the app-core machine page; yoga6 (admin) and pc-wfollonier (local mode) need their own step, see Dependencies. The set 36e4dabc of QUEUE-2 is not used (point 1 of the open decisions).

## Scenarios (each run for the 4 approaches, in this order so the user's physical steps happen once per scenario, not once per approach)

| id | scenario | events per approach | needs the user |
|---|---|---|---|
| R1 | normal day: all awake | 20, one every 10 s | no |
| R2 | thinkcentre asleep, registered as listener, woken by the sender | 3, 90 s apart | thinkcentre must be allowed to sleep (it sleeps on its own) |
| R3 | lost answer: one receiver delays its exit by 65 s once (the sender's `machine run` times out at 60 s and retries) | 3 | no |
| R4 | pc-wfollonier off | 5, 60 s apart | switch it off for about 25 min (all 4 approaches back to back), on again after |
| R5 | entry daemon killed and restarted right after the push (`queue stop` / `queue start` on yoga6) | 3 | no |

Total 34 events per approach, 136 for the series.

## Load (estimates, to be confirmed by the one-event pilot before the series)

| quantity | expected | basis |
|---|---|---|
| `machine run` calls, whole series | about 700 (`all` about 100, ring about 170, stagger about 170, flood about 300) | 34 events x messages per event of the simulation at N = 4, plus retries |
| per call | one `machine` process on the sender, one TLS session, one `queue push` process on the receiver (about 0.3-0.6 s CPU, assumed, pilot measures it) | |
| plus the subscriber | one `node harness.mjs` process per received message on the receiver (about 0.3 s CPU, assumed) | |
| busiest machine | at most about 250 pushes + 250 subscriber runs over the whole series, i.e. about 3 min CPU spread over about 90 min (under 4 % of one core on average); peak: 1 core for 1-2 s per event, never more than 3 calls at once | |
| network | under 5 MB in total (payload under 1 KB, marker under 300 B) | |
| duration | about 20 min per approach (R1 200 s, R2 270 s, R3 180 s, R4 300 s + 25 min off window shared, R5 180 s) i.e. about 90-100 min for the series including the settling pauses | |
| wake-ups of thinkcentre | at most 12 (3 per approach), 8 s each | |
| disk | a few KB of local events per machine, removed by the uninstall | |

The desktop is not loaded in a stress sense: events are 10 s apart or more, one process at a time, no loop, no repetition of the series. If the pilot shows a call costing more than 5x the estimate, I stop and report instead of running the series.

## How it is stopped, and what happens on failure

- The controller stops at once on Ctrl+C or when the file `bench-stop` appears next to it; the receivers only react to messages they get, so with the controller stopped everything ends within seconds (hop cap 3, dedupe set).
- Hard limits in the harness: 150 events and 1 000 `machine run` calls in total, then abort with the counters printed.
- Abort rules: more than 50 % of the calls to a machine failing in a 5-minute window, or any `machine run` refusal (`refused:not-allowed`, `input-not-allowed`): the run prints the exact failing command and the exact allow line, never retries silently.
- Cleanup: `node harness.mjs uninstall` on each machine removes the subscriber, the dedupe file and the script; the report lists any machine that was not cleaned.
- Failures are reported, not hidden: a lost event, a double consumption, a refusal or a timeout appears in the report with its machine, event id and time.

## Report (comparable per approach, readable by the user)

One table per approach family, real next to simulated at N = 4: messages per event, wire duplicates, consumed twice (must be 0), lost per scenario, dead letters, latency mean / p95 (receiver-clock and sender-ack based), plus what only the real run measures: wall time of one `machine run` (p50 / p95), wake time of thinkcentre, CPU per call. Raw data kept in `bench/relay-real/results/`.

## Assumptions and open points

- Clock skew between machines is assumed small (NTP); the report also gives the skew-free latency seen by the sender (time to the answer).
- The CPU cost per call, the thinkcentre sleep behavior and the retry timing of the real queue are measured in the pilot, not assumed in the result.
- The simulation parameters stay assumptions (latency 50-300 ms uniform, loss 1 %, answer loss 2 %); the real run replaces them with measurements.

## Dependencies before the run (not mine to lift)

| item | state |
|---|---|
| allow flow toward mac-m2, thinkcentre, pc-wfollonier (MACH-174, stale-base) | machine-owner |
| machine updated on each machine (MACH-170) | machine-owner |
| pc-wfollonier local mode in one step (MACH-168) | machine-owner; else 2 `machine policy allow` commands by hand there |
| yoga6 (admin) signing its own set | unverified, see Rollout v2 in the design note; fallback 2 `machine admin allow yoga6` commands |
| the user's approval of this plan and its load | pending |
