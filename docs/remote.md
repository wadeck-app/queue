# Events between machines

Two features, both through the `machine` CLI (`machine run`, mutual TLS, an allow-list signed by the admin of the target). The daemon opens no port and receives nothing from the network: a peer's `queue` is only ever run BY `machine`, as a command the peer's admin allowed.

| Need | Feature | Runs on the peer |
|---|---|---|
| Send an event to another machine | `type: action`, `action: remote` | `queue push <event> --stdin` |
| Wait for an event on another machine | `queue wait <event> --remote <peer>` | `queue wait <event> ... --json` in slices |

The peer is a name, alias or uuid of `machine peer list`. Package: `packages/plugin-remote`.

## Send: the `remote` action

```yaml
subscribers:
  task.status.changed:
    - type: action
      name: to-box
      action: remote
      with:
        to: thinkcentre
        event: todo.task.updated      # literal, at most 64 characters, not in the queue.* namespace
        payload:                      # templates, like the emit action
          taskId: "{{ payload.taskId }}"
          status: "{{ payload.status }}"
```

- The payload travels on machine's stdin channel (JSON, at most 64 KiB), never in the command text.
- `to` and `event` are literals: a payload cannot choose the machine or the event.
- Delivery is at-least-once. machine has no idempotence: a retry after a lost answer is a new request and can push the event twice on the peer. The consumer there dedupes on a payload field (the task id plus its status, for example).
- Failures: peer unreachable and a non-zero exit of `queue push` are retried, then dead-lettered; a peer that does not allow the command yet fails with the exact `machine admin allow` line (retried, so it succeeds once signed); unknown peer, usage, a peer too old and a refused input are permanent.

## Wait: `queue wait <event> --remote <peer>`

Same output and exit codes as a local wait (0 matched, 2 timeout, 4 usage; 1 for a machine failure), plus `"remote": "<peer>"` in `--json`.

- One exact event name, any number of `--when payload.<field>=<value>`. No pattern, no `--all`, no `--strict`: they are refused, never run here instead.
- `machine run` kills a command at 60 s, so the wait is a loop of slices of `queue wait ... --timeout 50s --json` on the peer; the whole `--timeout` is respected.
- Each slice asks for a window that grows with the time already spent (`--since`), so an event recorded between two slices, or while the peer slept, is found. `--since` is read as a duration back from now (a time is converted), plus 10 s for the first slice to reach the peer.
- `--after-id <eventId>` is passed on: only events after that one count (see `wait.md`).
- A peer that cannot be reached (asleep: machine wakes it by Wake-on-LAN when configured) is retried with a delay of 5 s growing to 30 s, one `[warn]` per state; a wait that ends while it was unreachable says so (exit 2).
- Not listed by `queue waiters` here, and a push on this machine does not wake it. On the peer each slice is a wait called `--name` (default `remote.<pid>`).

## What the admin of the peer signs, once

`queue wait --remote`: the first slice the peer does not allow is sent once more as a request HELD for the peer's admin (`machine run --wait`, at most an hour and never beyond the wait's own timeout (the first real run: "waited 10m, nobody answered" with the former 10-minute cap), with a reason), so the admin is asked to approve it instead of only being told; an approval of that exact text covers one slice, the typed entries below cover every run. The `remote` action never holds (the daemon retries it): it is refused at once. In both cases the refusal prints the lines to sign. Values are typed placeholders, so one entry covers every event and value; the path of each `--when` is part of the entry.

The whole set goes in ONE request with `machine batch-allow` (machine >= 2026.12.6-321 on both machines); the refusal prints this line:

```
queue plugin remote manifest [--when payload.taskId]... --cli-foreground | machine batch-allow <peer> --manifest -
```

`queue plugin remote manifest` prints one JSON manifest v1 (the push entry with its stdin rule, the two wait entries for the `--when` paths given) and nothing else; it runs nothing and grants nothing. Add `--check` to the machine command to validate it offline. The admin of the peer lists the set with `machine requests <peer>` and signs the entries it picks with `machine admin allow-set <peer> <set-id> --all-entries`. The same entries, one by one:

```
machine admin allow <peer> --stdin json --stdin-max 64k --stdin-chars utf8-text -- queue push <e:name(dot)> --stdin --cli-foreground
machine admin allow <peer> -- queue wait <e:name(dot)> --when payload.taskId=<v:name(dot)> --since <d:duration(1,31536000)> --timeout <t:duration(1,60)> --name <n:name(dot)> --json --cli-foreground
machine admin allow <peer> -- queue wait <e:name(dot)> --when payload.taskId=<v:name(dot)> --since <d:duration(1,31536000)> --after-id <a:uuid> --timeout <t:duration(1,60)> --name <n:name(dot)> --json --cli-foreground
```

The peer needs queue 2026.11.29-325 or later for `--after-id`, and one later still for `queue push --stdin`; an older queue answers an unknown option, and the message says to update it.

## The shell of the entries

An allow entry is signed for one shell (`sh`, `bash`, `ps`, `cmd`). `queue` never passes `--shell` to `machine run`, so the shell is the default set for the peer on THIS machine (`machine peer connect <peer> --shell sh`), else this platform's: `cmd` on a Windows caller, whatever the peer runs. An entry signed for `sh` does not cover a call made as `cmd`: the call is refused as not listed although `machine allowed <peer>` shows the entry. First real run (yoga6 Windows to mac-m2, 2026-12-24): the push sent with `--shell sh` passed, the wait slices sent without it were refused; the refusal now says so. Fix: set the default shell of the peer, or sign the entries for the shell of the caller.

## Limits

- No store-and-forward in machine: nothing is sent while the peer is unreachable except by the retry of the action and the window of the wait.
- A command text is 2048 printable ASCII characters at most, so a `--when` value is letters, digits, `_`, `-` and inner dots.
- The tests of this repository use a fake `machine`. Checked once by hand against a real peer (a Linux box, queue 2026.11.29-327): `queue wait ... --json --cli-foreground` through `machine run` returns the JSON document the loop parses (exit 2, `matched: false`, `timedOut: true`), the peer accepts `--after-id`, and a second wait of the same `--name` is refused there with exit 4 ("already used by a live wait"), which the loop retries. Not checked on a real peer: `queue push --stdin` (the entry the admin allowed carried no stdin declaration, so `machine` refused the payload with `input-not-allowed`: sign the entry with `--stdin json --stdin-max 64k --stdin-chars utf8-text`, see above).
