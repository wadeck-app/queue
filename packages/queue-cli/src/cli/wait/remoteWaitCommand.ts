/**
 * `queue wait <event> --remote <peer>`: the same wait, on another machine. The loop (slices of 50 s of `queue wait` run on the peer through `machine run`, the cursor, the
 * backoff while the peer sleeps) is `followRemote` of @wadeck-app/plugin-remote; this file maps its result to what a local wait prints and to the same exit codes.
 * Not done for a remote wait, and said in docs/wait.md: it is not listed by `queue waiters` (the peer lists its own slices as `<name>`), and `queue push` here does not wake it.
 */
import type { FollowRemoteDeps, FollowRemoteOptions, FollowRemoteResult } from '@wadeck-app/plugin-remote';
import { WAIT_EXIT, type EventWaitOptions, type WaitIO } from './eventWaitCommand.js';

/** The first slice needs a few seconds to reach the peer (a sleeping one is woken first): events recorded this long before the command started still count. */
export const REMOTE_START_MARGIN_SECONDS = 10;

export interface RemoteWaitDeps {
  follow: (options: FollowRemoteOptions, deps: FollowRemoteDeps) => Promise<FollowRemoteResult>;
  runner: FollowRemoteDeps['runner'];
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  io: WaitIO;
  pid: number;
}

export async function remoteWaitCommand(options: EventWaitOptions, deps: RemoteWaitDeps): Promise<number> {
  const { io } = deps;
  const peer = options.remote;
  const target = options.targets[0];
  if (peer === undefined || target === undefined || options.targets.length !== 1) {
    io.stderr.write('[fail] remote wait: one event and one peer are needed (--remote <peer>).\n');
    return WAIT_EXIT.USAGE;
  }
  const seconds = Math.round(options.timeoutMs / 1000);
  io.stderr.write(`[info] waiting for ${target.event}${target.whens.length === 0 ? '' : ` where ${target.whens.join(' and ')}`} on ${peer} (timeout ${seconds}s, in slices of 50 s through machine run)\n`);

  const sinceSeconds = Math.max(0, Math.ceil((deps.now() - options.sinceMs) / 1000)) + REMOTE_START_MARGIN_SECONDS;
  const result = await deps.follow(
    {
      peer,
      event: target.event,
      whens: target.whens,
      sinceSeconds,
      ...(options.afterId !== undefined && { afterId: options.afterId }),
      // Anonymous waits get a name of their own: two remote waits to the same peer must not take the same `<who>.<what>` there
      name: options.name ?? `remote.${deps.pid}`,
      timeoutMs: options.timeoutMs,
    },
    { runner: deps.runner, now: deps.now, sleep: deps.sleep, warn: (line) => { io.stderr.write(`${line}\n`); } },
  );

  if (result.kind === 'matched') {
    const entry = result.entry;
    if (options.json) {
      io.stdout.write(`${JSON.stringify({ matched: true, remote: peer, entry })}\n`);
    } else {
      io.stdout.write(`[ok] ${String(entry['event'] ?? target.event)} at ${String(entry['ts'] ?? '?')} (eventId ${String(entry['eventId'] ?? '?')}) on ${peer}\n`);
      if (entry['payload'] !== undefined) {
        io.stdout.write(`${JSON.stringify(entry['payload'])}\n`);
      }
    }
    return WAIT_EXIT.MATCHED;
  }
  if (result.kind === 'timeout') {
    if (options.json) {
      io.stdout.write(`${JSON.stringify({ matched: false, timedOut: true, remote: peer, event: target.event, whens: target.whens, ...(result.unreachable !== undefined && { unreachable: result.unreachable }) })}\n`);
    }
    io.stderr.write(result.unreachable === undefined
      ? `[timeout] No ${target.event} was recorded on ${peer} within ${seconds}s.\n`
      : `[timeout] ${peer} could not be reached within ${seconds}s (${result.unreachable}), so nothing was checked there at the end. Fix: machine ping ${peer}; the events it records meanwhile are found by the next wait with --since.\n`);
    return WAIT_EXIT.TIMEOUT;
  }
  if (options.json) {
    io.stdout.write(`${JSON.stringify({ matched: false, failed: true, remote: peer, reason: result.failure, message: result.message })}\n`);
  }
  io.stderr.write(`[fail] ${result.message}\n`);
  return result.failure === 'usage' ? WAIT_EXIT.USAGE : 1;
}
