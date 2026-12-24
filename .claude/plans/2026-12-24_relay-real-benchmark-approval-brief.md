# Real-network test of the event relay: approval brief (QUEUE-17)

Nothing has been run, installed or allowed. This page is what you approve, or refuse.

## Why

The simulation says which way of passing an event between machines loses the fewest events for the fewest messages. It used assumed delays and failures. This test replaces the assumptions with measurements on your real machines, so the final design (MACH-171) is chosen on facts.

## What runs, on which machine

Four test events named `bench.relay.*` travel between **yoga6, mac-m2, thinkcentre and pc-wfollonier** (midgard2 is away). They carry no real data: a few lines of test text, under 1 KB each.

- **yoga6** (this machine): sends the test events and records the results. I do this part.
- **mac-m2, thinkcentre, pc-wfollonier**: each receives the events and passes some of them on, using a small script (see "How the other machines take part").

Four ways of passing an event on are compared: send to everybody at once; send to everybody and each machine passes it to the next one in a circle; send to everybody and each machine passes it only to those that may have missed it; every machine passes it to everybody. Each is run through five situations: everything awake, thinkcentre asleep (it is woken, about 8 s), one machine answering too slowly, pc-wfollonier switched off, yoga6's queue restarted right after sending.

## How much, how long, how heavy

| | |
|---|---|
| Test events | 136 in total (34 per way of passing), one every 10 s or slower |
| Messages between machines | about 700 in total, at most 3 at the same time |
| Duration | about 90 to 100 minutes, in one go |
| CPU | the busiest machine spends about 3 minutes of one core over the whole test (under 4 % on average), at most one core for 1 to 2 s at a time |
| Network | under 5 MB in total |
| thinkcentre | woken at most 12 times, 8 s each |
| pc-wfollonier | you switch it off for about 25 minutes once, then back on |
| Disk | a few KB per machine, removed at the end |

These figures are estimates. A first run with a single event measures the real cost; if a message costs more than 5 times the estimate, I stop and report instead of running the rest. No loop, no repetition of the series, no stress.

## What it changes on your machines

- **A permission per machine** (two commands each machine is allowed to run): send a `bench.relay.*` test event into the queue, and read back the queue's recent history of those events (read only). Nothing else is opened. Approving it is one set per machine: from the app-core machine page for mac-m2 and thinkcentre; pc-wfollonier needs its own local step (until machine offers a one-step version), and yoga6 signs its own.
- **One small script and one test subscriber** per machine, which applies the way of passing events on and writes the results. Removed with one command at the end.
- **Test events in each machine's history and logs** (`bench.relay.*` and results). Nothing else is touched: no real event, subscriber, setting or file of yours is edited.

## How to stop it

- Press Ctrl+C on yoga6, or create a file named `bench-stop` next to the script: everything stops within seconds.
- It stops by itself after 150 events or 1 000 messages, or if more than half of the messages to a machine fail within 5 minutes, or if a machine refuses a command (it then prints the exact command and the exact permission line to add). It never retries silently.
- To undo everything: one `uninstall` command per machine removes the script, the subscriber and the working files. The permission can be revoked from the machine page. I list any machine that was not cleaned.

## What you get

A table per way of passing events: messages per event, events lost, events run twice (must be zero), delay, and what only a real run shows (time of one machine-to-machine call, wake time of thinkcentre, CPU cost), real figures next to the simulated ones. Any lost or duplicated event is listed with its machine and time. The raw data is kept in the repo.

## How the other machines take part (your choice, I recommend the first)

1. **A small throwaway script on each machine (recommended).** On each of the three other machines, someone (you, or your own session there) runs two commands: one downloads the script, one installs the test subscriber; one command removes it at the end. It tests the real behaviour of each receiver (not running an event twice, passing it on, waiting its turn). Nothing is added to the queue product.
2. **A hidden test command inside the queue program.** No manual step on the other machines, but test code of the relay enters the product before the design decides where the relay lives, and removing it takes a new release.
3. **Everything driven from yoga6 only.** Nothing to install elsewhere, but it only measures the cost of machine-to-machine calls: receivers' behaviour (running an event once, passing it on) and pc-wfollonier sending are NOT tested, so most of the questions stay unanswered.

## Not in my hands before it can start

machine-owner must finish: the update flow of permissions to the other machines (MACH-174), updating `machine` on each machine (MACH-170), and ideally one-step permissions on pc-wfollonier (MACH-168; otherwise two commands typed there). yoga6 signing its own set is unverified; fallback is two commands on yoga6. I start only after your approval of this page.
