// `queue wait <event> --remote <peer>`: waits for an event on ANOTHER machine by running `queue wait` there in slices through `machine run`.
// machine kills a command at 60 s and has no queue, retry or idempotence (a retry after a lost answer is a NEW request), so the loop lives here, on the
// sender: slices of 50 s, the `--after-id` cursor so a slice never returns what a previous one did, backoff while the peer is unreachable (a sleeping laptop wakes
// up and the next slice finds the event: the peer's history keeps it), and every machine outcome mapped to something the user can act on.
import { isRecord } from '@wadeck-app/queue-core';
import { SLICE_SECONDS, RemoteCommandError, allowLine, firstLine, manifestPipeline, sinceText, waitAllowEntries, waitCommand } from './remoteCommand.js';
import type { MachineRunner } from './machineRunner.js';

export interface FollowRemoteOptions {
  /** The peer as `machine peer list` shows it. */
  peer: string;
  event: string;
  /** `payload.<field>=<value>` filters, all must hold. */
  whens: readonly string[];
  /**
   * How far back the peer's history is read, in seconds, counted from the START of this wait. Every slice asks for this window plus the time already spent, so what the
   * peer records between two slices (or while it was unreachable) is still inside the window: a fixed "30m" counted from each slice would lose it.
   */
  sinceSeconds: number;
  /** Only events recorded after this one count. */
  afterId?: string;
  /** `<who>.<what>`: how the wait is listed on the peer. */
  name: string;
  /** How long the whole wait lasts. */
  timeoutMs: number;
}

export interface FollowRemoteDeps {
  runner: MachineRunner;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** One line for the user (stderr): a warning that the wait goes on, never a result. */
  warn: (line: string) => void;
}

export type FollowRemoteFailure = 'not-allowed' | 'usage' | 'error';

export type FollowRemoteResult =
  | { kind: 'matched'; entry: Record<string, unknown> }
  | { kind: 'timeout'; /** The last thing that kept the wait from reaching the peer, when it never did. */ unreachable?: string }
  | { kind: 'failed'; failure: FollowRemoteFailure; message: string };

const BACKOFF_START_MS = 5_000;
const BACKOFF_CAP_MS = 30_000;
/** What `machine run` itself may take around the command: connection, wake-up of a sleeping peer (about 8 s measured), answer. */
const MACHINE_OVERHEAD_MS = 30_000;
/** The first refusal is turned into a request held for the admin of the peer, for this long at most (the longest `machine run --wait` takes), and never beyond what remains of the wait. */
const HOLD_MAX_MS = 60 * 60_000;

export async function followRemote(options: FollowRemoteOptions, deps: FollowRemoteDeps): Promise<FollowRemoteResult> {
  const startedAt = deps.now();
  const deadline = startedAt + options.timeoutMs;
  let afterId = options.afterId;
  let backoff = BACKOFF_START_MS;
  let unreachable: string | undefined;
  let askedTheAdmin = false;
  let warnedAbout: string | undefined;
  const warnOnce = (line: string): void => {
    if (warnedAbout !== line) {
      warnedAbout = line;
      deps.warn(line);
    }
  };

  while (deps.now() < deadline) {
    const remainingMs = deadline - deps.now();
    const seconds = Math.min(SLICE_SECONDS, Math.max(1, Math.ceil(remainingMs / 1000)));
    let command: string;
    try {
      command = waitCommand({ event: options.event, whens: options.whens, since: sinceText(options.sinceSeconds + Math.ceil((deps.now() - startedAt) / 1000)), ...(afterId !== undefined && { afterId }), name: options.name, timeoutSeconds: seconds });
    } catch (error) {
      return { kind: 'failed', failure: 'usage', message: error instanceof RemoteCommandError ? error.message : String(error) };
    }
    let outcome = await deps.runner.run({ peer: options.peer, command, timeoutMs: seconds * 1000 + MACHINE_OVERHEAD_MS });
    // The peer does not allow the command yet: ask its admin ONCE (a held request they approve with their passphrase) instead of only printing what to sign. The rest of the loop is unchanged.
    if (outcome.kind === 'failed' && outcome.code === 'refused:not-allowed' && !askedTheAdmin) {
      askedTheAdmin = true;
      const holdMs = Math.min(HOLD_MAX_MS, Math.max(10_000, deadline - deps.now()));
      deps.warn(`[warn] ${options.peer} does not allow this command yet: the request is held for its admin to approve (up to ${Math.round(holdMs / 60_000)} min, until this wait times out).`);
      outcome = await deps.runner.run({ peer: options.peer, command, hold: { ms: holdMs, why: `queue wait ${options.event} --remote: needs a typed entry, see queue docs/remote.md` }, timeoutMs: holdMs + MACHINE_OVERHEAD_MS });
    }

    if (outcome.kind === 'timeout' || (outcome.kind === 'failed' && (outcome.code === 'unreachable' || /could not connect|no answer|did not answer|unreachable/i.test(outcome.message)))) {
      unreachable = outcome.kind === 'timeout' ? `machine run did not answer within ${seconds + MACHINE_OVERHEAD_MS / 1000} s` : firstLine(outcome.message);
      warnOnce(`[warn] ${options.peer} is not reachable (${unreachable}): trying again, the events it records meanwhile are found when it answers.`);
      await deps.sleep(Math.min(backoff, Math.max(0, deadline - deps.now())));
      backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
      continue;
    }
    if (outcome.kind === 'failed') {
      if (outcome.code === 'refused:not-allowed') {
        const paths = options.whens.map((when) => when.slice(0, when.indexOf('=')));
        const lines = waitAllowEntries(paths);
        return {
          kind: 'failed',
          failure: 'not-allowed',
          message: `${options.peer} does not allow this command yet (refused:not-allowed${askedTheAdmin ? `; the request held for its admin ended with: ${firstLine(outcome.message)}` : ''}). Fix: send the whole set once with \`${manifestPipeline(options.peer, paths)}\` (the admin of ${options.peer} signs it with \`machine admin allow-set\`), or sign these entries one by one (a typed value per placeholder, one signature covers every event and value):\n${lines.map((entry) => `  ${allowLine(options.peer, entry, false)}`).join('\n')}\nIf the entries are already signed and it still refuses, the shell differs: 'machine run' uses the default shell set for ${options.peer} on this machine (else this platform's, 'cmd' on Windows), and an entry is signed for one shell. Compare 'machine allowed ${options.peer}' with it; set it with 'machine peer connect ${options.peer} --shell sh|bash|ps|cmd'.`,
        };
      }
      const hint = outcome.code === 'target-too-old' ? ' Fix: update machine on the peer (machine cli update).' : outcome.code === 'unknown-machine' ? ' Fix: check the name with `machine peer list`.' : '';
      return { kind: 'failed', failure: 'error', message: `machine run to ${options.peer} failed${outcome.code === undefined ? '' : ` (${outcome.code})`}: ${firstLine(outcome.message)}${hint}` };
    }

    // The command ran on the peer
    unreachable = undefined;
    backoff = BACKOFF_START_MS;
    warnedAbout = undefined;
    if (outcome.truncated) {
      return { kind: 'failed', failure: 'error', message: `the answer of ${options.peer} was cut by machine (over its output limit), so it cannot be read. Fix: report it with the event name; a wait answer is normally a few hundred bytes.` };
    }
    if (outcome.timedOut) {
      warnOnce(`[warn] the wait on ${options.peer} was killed there at its time limit: trying again with the same cursor.`);
      // A peer that kills its commands at once must not make this loop start one `machine run` after another
      await deps.sleep(Math.min(BACKOFF_START_MS, Math.max(0, deadline - deps.now())));
      continue;
    }
    // Seen on a real peer: a slice still alive there (one killed by the 60 s limit, or a second wait of the same name) holds the name; it ends by itself, so wait and ask again
    if (outcome.exitCode === 4 && /already used by a live wait/i.test(outcome.stderr)) {
      warnOnce(`[warn] ${options.peer} still holds a wait named ${options.name} (an earlier slice that is not over there): trying again in ${BACKOFF_START_MS / 1000} s.`);
      await deps.sleep(Math.min(BACKOFF_START_MS, Math.max(0, deadline - deps.now())));
      continue;
    }
    if (outcome.exitCode !== 0 && outcome.exitCode !== 2) {
      const stderrLine = firstLine(outcome.stderr);
      const old = /unknown option/i.test(outcome.stderr) ? ' Fix: update queue on the peer (queue cli update): the cursor needs queue 2026.11.29-325 or later.' : '';
      return { kind: 'failed', failure: outcome.exitCode === 4 ? 'usage' : 'error', message: `queue wait on ${options.peer} exited ${outcome.exitCode === null ? 'killed' : outcome.exitCode}${stderrLine === '' ? '' : `: ${stderrLine}`}.${old}` };
    }
    let document: unknown;
    try {
      document = JSON.parse(outcome.stdout);
    } catch {
      return { kind: 'failed', failure: 'error', message: `the answer of ${options.peer} is not the JSON of "queue wait --json" (${firstLine(outcome.stdout, 120) || 'empty'}). Fix: update queue on the peer (queue cli update).` };
    }
    if (!isRecord(document)) {
      return { kind: 'failed', failure: 'error', message: `the answer of ${options.peer} is not the JSON object of "queue wait --json".` };
    }
    if (document['matched'] === true && isRecord(document['entry'])) {
      const entry = document['entry'];
      const eventId = entry['eventId'];
      if (typeof eventId === 'string' && eventId === afterId) {
        // A peer that ignored the cursor returned the event we already have: skip it, never hand it back twice (and do not spin on it)
        await deps.sleep(1000);
        continue;
      }
      return { kind: 'matched', entry };
    }
    // matched: false (the slice timed out on the peer, exit 2): the next slice
  }
  return { kind: 'timeout', ...(unreachable !== undefined && { unreachable }) };
}
