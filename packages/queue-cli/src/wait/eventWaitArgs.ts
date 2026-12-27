import { PayloadFilter, doubleStarProblem, eventPatternProblem, getErrorMessage, isEventPattern, waiterNameProblem } from '@wadeck-app/queue-core';
import { parseDuration } from '@wadeck-app/shared-cli/Duration';
import { FOLLOW_POLL_INTERVAL_MS } from '@wadeck-app/shared-cli/FollowSnapshot';
import { waitInputProblem } from '@wadeck-app/plugin-remote';
import { nearestFlag } from '../cli/flagScan.js';
import type { EventWaitOptions, EventWaitTarget } from './eventWaitCommand.js';

export const EVENT_WAIT_FLAGS_WITH_VALUE = new Set(['--when', '--since', '--after-id', '--remote', '--timeout', '--name']);
export const EVENT_WAIT_KNOWN_FLAGS = ['--when', '--since', '--after-id', '--remote', '--timeout', '--name', '--json', '--strict', '--all', '--any', '--help', '-h'];

/** How long any `queue wait` (an event, the CI of a commit) waits by default. */
export const WAIT_DEFAULT_TIMEOUT = '30m';

const USAGE = 'queue wait <event> [--when <expr>]... [<event> [--when <expr>]...]... [--all] [--since <duration|time>] [--after-id <eventId>] [--remote <peer>] [--timeout <duration>] [--name <who>.<what>] [--json] [--strict]';

export type EventWaitArgs = { ok: true; options: EventWaitOptions } | { ok: false; message: string };

/** `--since`: a duration counted back from now ("10m"), or an absolute time ("2026-10-18T11:00:00Z"). */
export function parseSince(raw: string, nowMs: number): number | null {
  try {
    return nowMs - parseDuration(raw);
  } catch {
    const absolute = Date.parse(raw);
    return Number.isNaN(absolute) ? null : absolute;
  }
}

/**
 * Why `arg` is not usable as an event name or pattern for `queue wait`, null when it is fine.
 * A name ending with a dot is what an unquoted
 * `dep.>` leaves behind: the shell took `>` as a redirect.
 */
function waitPatternProblem(arg: string): string | null {
  const doubleStar = doubleStarProblem(arg);
  if (doubleStar !== null) {
    return doubleStar;
  }
  if (arg.endsWith('.')) {
    return `"${arg}" ends with a dot. If you typed an unquoted pattern, the shell took ">" as a redirect (and may have created a file): quote the pattern, e.g. "${arg}>".`;
  }
  return eventPatternProblem(arg);
}

/**
 * `args` is everything after `queue wait`: one or more events, each followed by its own `--when` filters, then the flags that
 * apply to the whole wait. A `--when` belongs to the event written before it.
 */
export function parseEventWaitArgs(args: string[], nowMs: number): EventWaitArgs {
  const targets: EventWaitTarget[] = [];
  const singles: Record<string, string | undefined> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const joined = [...EVENT_WAIT_FLAGS_WITH_VALUE].find((flag) => arg.startsWith(`${flag}=`));
    if (joined !== undefined) {
      return { ok: false, message: `${arg} is not supported: write the flag and its value apart, ${joined} ${arg.slice(joined.length + 1)}` };
    }
    if (EVENT_WAIT_FLAGS_WITH_VALUE.has(arg)) {
      const value = args[i + 1];
      if (value === undefined || value === '' || value.startsWith('--')) {
        return { ok: false, message: `${arg} needs a value.` };
      }
      i++;
      if (arg === '--when') {
        const current = targets[targets.length - 1];
        if (current === undefined) {
          return { ok: false, message: `--when "${value}" comes before any event: a filter belongs to the event written before it (queue wait <event> --when <expr>).` };
        }
        const problem = PayloadFilter.validate(value);
        if (problem) {
          return { ok: false, message: `--when: ${problem}` };
        }
        current.whens.push(value);
      } else if (singles[arg] === undefined) {
        singles[arg] = value;
      } else {
        // The first would win and the second be dropped without a word
        return { ok: false, message: `${arg} is given twice (${JSON.stringify(singles[arg])} and ${JSON.stringify(value)}): give it once.` };
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      if (!EVENT_WAIT_KNOWN_FLAGS.includes(arg)) {
        // A typo like --timout used to be ignored and the wait ran with the default
        const near = nearestFlag(arg, EVENT_WAIT_KNOWN_FLAGS);
        return { ok: false, message: `unknown option '${arg}' for 'queue wait'${near === undefined ? '' : ` (did you mean '${near}'?)`}. Fix: correct or remove it. Usage: ${USAGE}` };
      }
    } else {
      // A wildcard that is not a whole segment ("dep.pub*") would silently never match: refuse it now
      const patternProblem = waitPatternProblem(arg);
      if (patternProblem !== null) {
        return { ok: false, message: `Invalid event pattern ${patternProblem} Patterns: "*" (one segment), ">" (one or more remaining segments, last position only), e.g. "dep.*", "dep.>"; always double-quote them in the shell.` };
      }
      targets.push({ event: arg, whens: [] });
    }
  }

  if (targets.length === 0) {
    return { ok: false, message: `No event name given. Usage: ${USAGE}` };
  }
  if (args.includes('--all') && args.includes('--any')) {
    return { ok: false, message: '--all and --any exclude each other: --any (the default) ends at the first event that happens, --all waits for every one.' };
  }

  let timeoutMs: number;
  try {
    timeoutMs = parseDuration(singles['--timeout'] ?? WAIT_DEFAULT_TIMEOUT);
  } catch (err) {
    return { ok: false, message: `${getErrorMessage(err)} (durations look like 30s, 15m, 1h).` };
  }

  const name = singles['--name'];
  if (name !== undefined) {
    const nameProblem = waiterNameProblem(name);
    if (nameProblem !== undefined) {
      return { ok: false, message: nameProblem };
    }
  }

  const rawSince = singles['--since'];
  let sinceMs = nowMs;
  if (rawSince !== undefined) {
    const parsed = parseSince(rawSince, nowMs);
    if (parsed === null) {
      return { ok: false, message: `--since "${rawSince}" is neither a duration (10m, 2h) nor a time (2026-10-18T11:00:00Z).` };
    }
    sinceMs = parsed;
  }

  const afterId = singles['--after-id'];
  if (afterId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(afterId)) {
    return { ok: false, message: `--after-id "${afterId}" is not an event id: give the "eventId" a previous match printed (letters, digits, "." "_" "-", at most 128 characters).` };
  }

  const remote = singles['--remote'];
  if (remote !== undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(remote)) {
      return { ok: false, message: `--remote "${remote}" is not a machine: give a name, an alias or a uuid as \`machine peer list\` shows it (letters, digits, "." "_" "-", at most 64 characters).` };
    }
    // A remote wait is one event on one peer: what it does not do is said, never skipped (the other forms would silently wait on this machine)
    const unsupported = targets.length > 1 ? 'several events' : isEventPattern(targets[0]!.event) ? `the pattern "${targets[0]!.event}"` : args.includes('--all') ? '--all' : args.includes('--strict') ? '--strict (the event catalog of the peer is not read)' : undefined;
    if (unsupported !== undefined) {
      return { ok: false, message: `--remote waits for ONE event name on the peer: ${unsupported} is not supported with it. Fix: wait for one exact event name, or run the wait on the peer itself.` };
    }
    // The same checks the commands for the peer go through (event name, --when shape, cursor), so a wrong one is refused here and not after the first slice
    const inputProblem = waitInputProblem({ event: targets[0]!.event, whens: targets[0]!.whens, ...(afterId !== undefined && { afterId }) });
    if (inputProblem !== undefined) {
      return { ok: false, message: `--remote: ${inputProblem}` };
    }
  }

  return {
    ok: true,
    options: {
      targets,
      mode: args.includes('--all') ? 'all' : 'any',
      sinceMs,
      ...(afterId !== undefined && { afterId }),
      ...(remote !== undefined && { remote }),
      timeoutMs,
      pollMs: FOLLOW_POLL_INTERVAL_MS,
      ...(name !== undefined && { name }),
      json: args.includes('--json'),
      ...(args.includes('--strict') && { strict: true }),
    },
  };
}
