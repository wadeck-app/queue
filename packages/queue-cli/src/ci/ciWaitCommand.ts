/**
 * `queue wait ci [sha]`: blocks until the CI of a commit is done, so an agent that just pushed can stop polling.
 * It reads the history (where the relayed `on.github.workflow_run` events land, even when nobody subscribed),
 * which also covers a CI that finished before this command started: no subscribe-before-push race.
 */

import { getErrorMessage, type HistoryEntry } from '@wadeck-app/queue-core';
import { CI_EXIT, PASSING_CONCLUSIONS, collectRuns, evaluateRuns, formatRunLine, repositoriesSeen, type CiRun, type CiVerdict, type CiWaitOptions } from './ciWait.js';

export interface WaitIO {
  stdout: { write: (s: string) => void };
  stderr: { write: (s: string) => void };
}

export interface RelayLiveness {
  running: boolean;
  connected: boolean;
}

export interface CiWaitDeps {
  readEntries: (sinceMs: number) => HistoryEntry[];
  relayStatus: () => Promise<RelayLiveness>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  io: WaitIO;
  /**
   * The workflow_run deliveries the relay itself holds, as history entries (in memory, never pushed into the queue). Read once when the relay client is connected and again after each
   * reconnection (see `relayConnection`), never on a timer: a delivery that came while the client was not connected is not in the local history and is not replayed to it, and after
   * that the live socket sees everything. Absent: only the local history counts. A failure is warned about once, then the wait goes on.
   */
  fetchRelayEntries?: () => Promise<HistoryEntry[]>;
  /**
   * Whether the relay client is connected and how many times the relay authenticated it since it started (local, no network). A new count means the socket dropped and came
   * back, which is when the relay's history is read again. Absent: connected, count 0 (one read).
   */
  relayConnection?: () => Promise<{ connected: boolean; connections: number }>;
  /**
   * The runs GitHub itself holds for the commit, as history entries (in memory, never pushed): ONE read per wait, made once the relay client is connected, so what is
   * created from then on arrives live and what existed before is read here. The relay never replays a delivery to a client that was not connected and its history keeps no
   * payload to recover it from. Absent: only the local history and the relay's count. A failure is warned about once, then the wait goes on with the live deliveries.
   */
  fetchGithubEntries?: () => Promise<HistoryEntry[]>;
  /** How often `relayConnection` is asked while the wait is pending; default 5 s. */
  relayProbeEveryMs?: number;
}

export interface CiWaitCommandOptions extends CiWaitOptions {
  timeoutMs: number;
  /** How long to tolerate "no run seen" before declaring that nothing is going to come. */
  startGraceMs: number;
  pollMs: number;
  /** How far back the history is scanned for runs of this SHA. */
  lookbackMs: number;
  json: boolean;
}

/**
 * What the history says about the repository when no run of the commit showed up: whether GitHub ever delivered anything for it.
 * Empty when it did (then the cause is not the delivery).
 */
function deliveryHint(repo: string | undefined, entries: HistoryEntry[], window: string): string {
  const seen = repositoriesSeen(entries);
  if (seen.length === 0) {
    return `The relay delivered no workflow_run event at all in the last ${window}: the webhook may be missing or failing (see "queue relay webhook history"). `;
  }
  if (repo === undefined || seen.some((name) => name.toLowerCase() === repo.toLowerCase())) {
    return '';
  }
  return (
    `No workflow_run delivery from ${repo} reached the relay in the last ${window} (it delivered: ${seen.join(', ')}). ` +
    'A webhook only covers the repositories of its owner (an organisation webhook does not cover a personal account\'s repositories): if that owner is meant to be relayed, "queue relay webhook list" shows the configured webhooks; if it is deliberately not relayed (docs/wait.md), poll the run with "gh run list" instead. '
  );
}

/** The history window as the messages name it: whole days from 2 d ("3 d"), hours otherwise ("24 h"), minutes under an hour. */
export function formatWindow(ms: number): string {
  const hour = 3600_000;
  if (ms >= 48 * hour && ms % (24 * hour) === 0) {
    return `${ms / (24 * hour)} d`;
  }
  if (ms >= hour) {
    return `${Math.round(ms / hour)} h`;
  }
  return `${Math.max(1, Math.round(ms / 60_000))} min`;
}

const RELAY_HINT = 'Start it with "queue relay start" (check "queue relay status" and "queue relay webhook history").';

export async function ciWaitCommand(options: CiWaitCommandOptions, deps: CiWaitDeps): Promise<number> {
  const { io } = deps;
  const startMs = deps.now();
  let lastProgress = '';
  let relayChecked = false;

  let relayEntries: HistoryEntry[] = [];
  let relayProbeAtMs = Number.NEGATIVE_INFINITY;
  // The connection count the relay history was last read for: -1 = never, so the first connected probe reads
  let relayReadConnections = -1;
  let relayReadWarned = false;
  let relayReadOk = false;
  // GitHub is read once per wait: 'not yet', then 'read' (it found something or nothing) or 'failed'
  let githubRead: 'not-yet' | 'read' | 'failed' = 'not-yet';
  let githubEntries: HistoryEntry[] = [];
  const relayProbeEveryMs = deps.relayProbeEveryMs ?? 5_000;

  for (;;) {
    const nowMs = deps.now();
    const localEntries = deps.readEntries(nowMs - options.lookbackMs);
    let entries = [...localEntries, ...relayEntries, ...githubEntries];
    let verdict = evaluateRuns(collectRuns(entries, options), options, nowMs);

    if (verdict.state !== 'pending') {
      return report(verdict, options, io);
    }

    // Nothing can arrive if the relay is down: say it right away instead of waiting for the timeout
    if (!relayChecked) {
      relayChecked = true;
      const relay = await deps.relayStatus();
      if (!relay.running) {
        return noRun('relay-not-running', `The relay client is not running, so no GitHub event can reach the queue. ${RELAY_HINT}`, [], options, io);
      }
      if (!relay.connected) {
        io.stderr.write('[warn] The relay client is running but not connected to the relay right now; waiting for it to reconnect.\n');
      }
    }

    // Only a wait that is not over reads GitHub: once, as soon as the relay client is connected (what is created later is delivered live, what existed before is read here)
    if (deps.fetchGithubEntries !== undefined && githubRead === 'not-yet') {
      const link = deps.relayConnection === undefined ? { connected: true, connections: 0 } : await deps.relayConnection().catch(() => null);
      if (link !== null && link.connected) {
        try {
          githubEntries = await deps.fetchGithubEntries();
          githubRead = 'read';
        } catch (err) {
          githubRead = 'failed';
          io.stderr.write(`[warn] The runs of this commit could not be read from GitHub (${getErrorMessage(err)}). Only the live deliveries of the relay are counted: a run created before this wait connected is missed.\n`);
        }
        entries = [...localEntries, ...relayEntries, ...githubEntries];
        verdict = evaluateRuns(collectRuns(entries, options), options, nowMs);
        if (verdict.state !== 'pending') {
          return report(verdict, options, io);
        }
      }
    }

    // Only a wait that is not over reads the relay's history (a CI that already finished locally costs no request), once per connection of the relay client: what it was not
    // connected for is there, and once it is connected the live socket sees the rest. The connection is asked about every few seconds (local, no network).
    if (deps.fetchRelayEntries !== undefined && nowMs - relayProbeAtMs >= relayProbeEveryMs) {
      relayProbeAtMs = nowMs;
      const link = deps.relayConnection === undefined ? { connected: true, connections: 0 } : await deps.relayConnection().catch(() => null);
      if (link !== null && link.connected && link.connections !== relayReadConnections) {
        relayReadConnections = link.connections;
        try {
          // Merged by delivery: a delivery read twice (after a reconnection) counts once
          const known = new Set(relayEntries.map((entry) => entry.eventId));
          relayEntries = [...relayEntries, ...(await deps.fetchRelayEntries()).filter((entry) => !known.has(entry.eventId))];
          relayReadOk = true;
          entries = [...localEntries, ...relayEntries, ...githubEntries];
          verdict = evaluateRuns(collectRuns(entries, options), options, nowMs);
        } catch (err) {
          if (!relayReadWarned) {
            relayReadWarned = true;
            io.stderr.write(`[warn] The relay's own webhook history could not be read (${getErrorMessage(err)}): only what this machine's relay client received is counted, so a delivery that came while it was not connected is missed.\n`);
          }
        }
        if (verdict.state !== 'pending') {
          return report(verdict, options, io);
        }
      }
    }

    const elapsedMs = nowMs - startMs;
    if (verdict.runs.length === 0 || options.workflows.length > 0) {
      const nothingSeen = options.workflows.length > 0
        ? options.workflows.some((w) => !verdict.runs.some((r) => r.name === w))
        : verdict.runs.length === 0;
      if (nothingSeen && elapsedMs >= options.startGraceMs) {
        const window = formatWindow(options.lookbackMs);
        const reason =
          `${verdict.reason} after ${Math.round(elapsedMs / 1000)}s. ${deliveryHint(options.repo, entries, window)}Likely causes: the workflow has a path/branch filter that skips this commit, ` +
          `GitHub did not deliver the webhook (see "queue relay webhook history"), or the relay does not forward workflow_run events. ` +
          `A delivery that came while this machine's relay client was not connected is not replayed to it${!relayReadOk ? '' : ' (the relay\'s own webhook history was read too and holds nothing for this commit)'}. ` +
          (githubRead === 'read' ? 'GitHub itself was asked and knows no run of this commit: the workflow did not start (a path/branch filter, a skipped event, or the push is not there). ' : '') +
          `Cross-check with "gh run list --commit ${options.sha}". ` +
          // The commit's date is unknown here (no git): a run older than the window is indistinguishable from a run that never came
          `Only relayed events of the last ${window} were read (--since); if the commit is older, re-run with --since <duration> back past its push.`;
        return noRun('no-run', reason, verdict.runs, options, io);
      }
    }

    if (elapsedMs >= options.timeoutMs) {
      io.stderr.write(
        `[fail] Timed out after ${Math.round(options.timeoutMs / 1000)}s: ${verdict.reason}. ` +
        `Cross-check with "gh run list --commit ${options.sha}"; re-run "queue wait ci" to keep waiting.\n`,
      );
      if (options.json) {
        io.stdout.write(JSON.stringify({ sha: options.sha, result: 'timeout', reason: verdict.reason, runs: verdict.runs }, null, 2) + '\n');
      }
      return CI_EXIT.TIMEOUT;
    }

    if (verdict.reason !== lastProgress) {
      lastProgress = verdict.reason;
      io.stderr.write(`[queue] ${verdict.reason}\n`);
    }
    await deps.sleep(options.pollMs);
  }
}

/** Exit 3: the reason goes to stderr, and with --json also to stdout as an object like the other results (an agent reads stdout only). */
function noRun(result: 'no-run' | 'relay-not-running', reason: string, runs: CiRun[], options: CiWaitCommandOptions, io: WaitIO): number {
  io.stderr.write(`[fail] ${reason}\n`);
  if (options.json) {
    io.stdout.write(JSON.stringify({ sha: options.sha, result, reason, runs }, null, 2) + '\n');
  }
  return CI_EXIT.NO_RUN;
}

function report(
  verdict: Extract<CiVerdict, { state: 'passed' | 'failed' }>,
  options: CiWaitCommandOptions,
  io: WaitIO,
): number {
  const { state, runs, failed, advisory } = verdict;
  if (options.json) {
    io.stdout.write(JSON.stringify({ sha: options.sha, result: state, runs, failed, advisory }, null, 2) + '\n');
  } else {
    io.stdout.write(`CI ${state === 'passed' ? 'passed' : 'FAILED'} for ${options.sha.slice(0, 12)}:\n`);
    for (const run of runs) io.stdout.write(formatRunLine(run) + '\n');
    // Advisory workflows never decide the exit code; their state is information
    if (advisory.length > 0) {
      io.stdout.write('Advisory (does not decide the result):\n');
      for (const run of advisory) io.stdout.write(formatRunLine(run) + '\n');
      const bad = advisory.filter((run) => run.status === 'completed' && !PASSING_CONCLUSIONS.has(run.conclusion ?? ''));
      if (bad.length > 0) {
        io.stderr.write(`[info] advisory failed: ${bad.map((run) => `"${run.name}" (${run.conclusion})`).join(', ')}; the blocking result is unchanged. Read the jobs: ${bad.map((run) => run.url).filter((url) => url !== '').join(' ')}\n`);
      }
    }
  }
  return state === 'passed' ? CI_EXIT.PASSED : CI_EXIT.FAILED;
}

/** `https://github.com/o/r.git`, `git@github.com:o/r.git` and `ssh://git@github.com/o/r` all give `o/r`. */
export function parseGithubRepo(remoteUrl: string): string | null {
  const match = remoteUrl.trim().match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return match ? `${match[1]}/${match[2]}` : null;
}
