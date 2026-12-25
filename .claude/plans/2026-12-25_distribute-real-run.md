# Distribute: real run on 2 nodes (yoga6 prepared, rest to run by machine's owner / each node)

## State on yoga6 (done, queue side)
- queue `2026.12.25-382-a97ceac6` installed; `~/.config/queue/distribute.yml` lists `distribute.verify`; launcher written.
- Alias line (yoga6): `machine admin cmd-alias set yoga6 queue "C:/App/nodejs/node.exe C:/Users/Wadeck/.config/queue/launcher/queue-launch.js"`
- Manifest (one entry): `/tmp/queue-distribute-manifest.json` (regenerate: `queue plugin distribute manifest --cli-foreground`).

## Each other node (e.g. mac-m2): its own queue owner
1. `queue cli update` (>= 382), then `~/.config/queue/distribute.yml` with `events:` / `  - distribute.verify`.
2. `queue plugin distribute launcher --cli-foreground`, then `queue plugin distribute alias --machine <node> --cli-foreground` prints that node's alias line (Node path must hold no space or version number).

## Machine side (machine's owner; signatures are the admin's)
1. `machine admin cmd-alias set <node> queue "<node> <launcher>"` on each node.
2. Allow the entry: `machine batch-allow <peer> --manifest <file>` / allow-set, for the proposer on each node.
3. Propose: `echo '{"n":1}' | machine distribute --stdin -- <@queue> apply push distribute.verify --stdin --apply-schema 1 --cli-foreground`; `machine distribute result <id>`.

## Expected, to check
- Live node: `queue history --event distribute.verify` shows the event with its subscribers; same proposal id as origin id on both nodes.
- Late waker (node asleep > `replayMaxAge`, default 6d, set 1h for the test in `distribute.yml`): recorded as replayed, no subscriber, first stderr line `[warn] ... NO subscriber ran`, `queue plugin distribute missed` lists it.
- Cleanup: remove `distribute.yml` entry and launcher when done.
