# Real-peer test of the remote mode on mac-m2: approval text (QUEUE-1)

Status: PREPARED, nothing sent, nothing signed, nothing run on mac-m2. The set below is what `queue remote manifest` prints (checked offline with `machine batch-allow mac-m2 --manifest - --shell sh --check`: valid, 3 entries).

## What the signature allows on mac-m2 (expanded, shell `sh`)

| # | line mac-m2 will accept | what it does | stdin |
|---|---|---|---|
| 1 | `queue push <e:name(dot)> --stdin --cli-foreground` | records ONE event in the queue of mac-m2, whatever the event name (dotted name); runs the subscribers of that event on mac-m2 | JSON, at most 64 KiB |
| 2 | `queue wait <e:name(dot)> --since <d:duration(1,31536000)> --timeout <t:duration(1,60)> --name <n:name(dot)> --json --cli-foreground` | reads the history of mac-m2 for up to `t` seconds (at most 60) and answers whether the event was recorded; writes nothing but a short-lived wait record | none |
| 3 | same as 2 plus `--after-id <a:uuid>` | same, only for events after a given one | none |

Entry 1 is the one that can have an effect: any event name, with any payload, and the subscribers of mac-m2 for that name run. Entries 2 and 3 only read.

## The test

One dotted test event `remote.test.t<timestamp>` (nobody subscribes to it on mac-m2): 1 `queue --version` (already allowed), 1 push, 2 wait slices of at most 50 s that do nothing while waiting. Under 2 minutes, no loop, nothing installed or kept on mac-m2 besides the event in its history and logs.

Script: `node bench/remote-real/run.mjs mac-m2` (first checks that the whole set is allowed, and refuses to run otherwise; `--check-only` stops there).

## Lifetime, stop, undo

- Recommended signature lifetime: **2 hours** (`--for 2h`): the shortest that covers the test and one retry.
- The entries are in the default list of mac-m2, valid for EVERY trusted peer (thinkcentre, pc-wfollonier, midgard2 too), not only yoga6: machine has no per-peer list in the admin flow.
- Nothing to stop once it ran. To withdraw earlier: `machine admin allow mac-m2 --remove -- <the line>` for each entry (`machine admin allow mac-m2 --list` shows the numbers). The set itself can be withdrawn by the sender (`machine batch-allow mac-m2 --withdraw <set-id>`) before it is signed.

## The ONE command to sign (on yoga6, admin machine, with your passphrase)

```
machine admin allow-set mac-m2 <set-id> --all-entries --for 2h
```

`<set-id>` is printed when the set is sent (`machine batch-allow mac-m2 --manifest - --shell sh`), and listed by `machine requests mac-m2`. The Requests page of the admin machine does the same.

## Not verified

- Which queue-cli runs on mac-m2 (`queue --version` is allowed there, not run yet): `queue push --stdin` needs a recent build; an older one answers "unknown option" and the test stops with that message.
- That `machine run ... --stdin -` of a payload to the push entry is accepted end to end on a real peer (documented as not checked in `docs/remote.md`: a former attempt was refused with `input-not-allowed` because the entry carried no stdin declaration; this manifest declares it).
- The output format of `batch-allow --status --wait`: the script relies on its documented exit codes only.
- The `remote` ACTION (subscriber side, retries, dead letter) is not part of this test: only the push on the peer and `queue wait --remote`.
