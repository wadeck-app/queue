// The command texts the remote plugin runs on a peer through `machine run`, and the allow entries the admin of that peer has to sign for them.
// machine allows a command by its exact text or by a typed template (`<e:name(dot)>`, `<d:duration>`, `<a:uuid>` ...): a text built here is always one of the shapes
// listed by {@link allowEntriesFor}, so an admin signs a handful of entries once, whatever the event, never one per call. Every value is validated here BEFORE it is
// put in a text (one line of printable ASCII, no shell metacharacter, 2048 characters at most): the text is also what the peer's admin reads.
import { MAX_NAME_LENGTH, NAME_PATTERN } from '@wadeck-app/queue-core';

/** machine's own limit on a command text. */
export const COMMAND_MAX_CHARS = 2048;
/** `<e:name(dot)>` accepts 64 characters unless `max=N` is declared: the event name is kept inside that so one template covers it. */
export const REMOTE_EVENT_MAX_CHARS = 64;
/** One slice of a remote wait: under the 60 s at which the peer kills a command. */
export const SLICE_SECONDS = 50;

/**
 * Every command ends with this flag: `machine run` starts it with pipes (no terminal), and the `queue` shim then discards the output and the standard input of a command
 * unless this flag is given. Without it `queue wait --json` would print nothing and `queue push --stdin` would read an empty input.
 */
const FOREGROUND = '--cli-foreground';
const WORD =/^[A-Za-z0-9_.:=@/+-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DURATION = /^\d{1,6}(s|m|h|d)$/;
const WAIT_NAME = /^[a-z0-9][a-z0-9._-]*$/;
/** A `--when` of a remote wait: `payload.<field path>=<value>`; the path is part of the signed entry, the value is typed. */
const WHEN = /^payload(\.[A-Za-z0-9_-]+)+=[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

export class RemoteCommandError extends Error {}

/** Why `event` cannot be named in a command for a peer, undefined when it can. */
export function remoteEventProblem(event: unknown): string | undefined {
  if (typeof event !== 'string' || event === '') {
    return 'the event name is required.';
  }
  if (event.length > REMOTE_EVENT_MAX_CHARS || !NAME_PATTERN.test(event) || event.length > MAX_NAME_LENGTH) {
    return `the event name must be dot-separated segments of letters, digits, "_" or "-" and at most ${REMOTE_EVENT_MAX_CHARS} characters for a remote peer (machine's <name(dot)> type), got ${JSON.stringify(event.length > 80 ? `${event.slice(0, 80)}...` : event)}.`;
  }
  return undefined;
}

function assertWord(label: string, value: string): void {
  if (!WORD.test(value)) {
    throw new RemoteCommandError(`${label} ${JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}...` : value)} cannot be part of a command for a peer: only letters, digits and . _ : = @ / + - are allowed.`);
  }
}

function finish(words: string[]): string {
  const text = words.join(' ');
  if (text.length > COMMAND_MAX_CHARS) {
    throw new RemoteCommandError(`the command for the peer is ${text.length} characters, over the ${COMMAND_MAX_CHARS} machine allows. Fix: shorten the event name or the --when values.`);
  }
  return text;
}

/** `queue push <event> --stdin`: the payload travels on the stdin channel, never in the text. */
export function pushCommand(event: string): string {
  const problem = remoteEventProblem(event);
  if (problem !== undefined) {
    throw new RemoteCommandError(problem);
  }
  return finish(['queue', 'push', event, '--stdin', FOREGROUND]);
}

export interface WaitSlice {
  event: string;
  whens: readonly string[];
  /** A duration back from now ("30m"): how far the peer's history is read. */
  since: string;
  /** The eventId of the last event received: only later events count. */
  afterId?: string;
  /** `<who>.<what>`: how the wait is listed on the peer. */
  name: string;
  timeoutSeconds: number;
}

/** One slice of a remote wait: `queue wait <event> [--when ...]... --since <d> [--after-id <id>] --timeout <n>s --name <n> --json`. */
export function waitCommand(slice: WaitSlice): string {
  const problem = remoteEventProblem(slice.event);
  if (problem !== undefined) {
    throw new RemoteCommandError(problem);
  }
  if (!DURATION.test(slice.since)) {
    throw new RemoteCommandError(`--since ${JSON.stringify(slice.since)} must be a duration such as 30m, 2h or 3d for a remote wait (a time of day cannot be typed in an allow entry).`);
  }
  if (slice.afterId !== undefined && !UUID.test(slice.afterId)) {
    throw new RemoteCommandError(`the cursor ${JSON.stringify(slice.afterId)} is not an event id (a UUID).`);
  }
  if (!WAIT_NAME.test(slice.name) || !slice.name.includes('.') || slice.name.length > 64) {
    throw new RemoteCommandError(`the wait name ${JSON.stringify(slice.name)} must be <who>.<what>, lower case, at most 64 characters.`);
  }
  if (!Number.isInteger(slice.timeoutSeconds) || slice.timeoutSeconds < 1 || slice.timeoutSeconds > SLICE_SECONDS) {
    throw new RemoteCommandError(`a slice lasts 1 to ${SLICE_SECONDS} seconds (the peer kills a command at 60 s), got ${slice.timeoutSeconds}.`);
  }
  const words = ['queue', 'wait', slice.event];
  for (const when of slice.whens) {
    if (!WHEN.test(when)) {
      throw new RemoteCommandError(`--when ${JSON.stringify(when)} cannot be sent to a peer: only payload.<field>[.<field>]=<value> with a value of letters, digits, "_", "-" and inner dots (a typed value in the allow entry).`);
    }
    assertWord('--when', when);
    words.push('--when', when);
  }
  words.push('--since', slice.since);
  if (slice.afterId !== undefined) {
    words.push('--after-id', slice.afterId);
  }
  words.push('--timeout', `${slice.timeoutSeconds}s`, '--name', slice.name, '--json', FOREGROUND);
  return finish(words);
}

/**
 * The allow entries (`machine admin allow <peer> -- <entry>`) that cover the commands of a remote wait or push: what a "not allowed" answer tells the admin to sign.
 * The path of a `--when` is part of the entry (machine types values, not paths), the value is `<v:name(dot)>`.
 */
export function waitAllowEntries(whenPaths: readonly string[]): string[] {
  const whens = whenPaths.map((path) => `--when ${path}=<v:name(dot)>`).join(' ');
  const middle = `${whens === '' ? '' : `${whens} `}--since <d:duration>`;
  const tail = '--timeout <t:duration> --name <n:name(dot)> --json --cli-foreground';
  return [`queue wait <e:name(dot)> ${middle} ${tail}`, `queue wait <e:name(dot)> ${middle} --after-id <a:uuid> ${tail}`];
}

/** The allow entry of a push; the payload is declared as JSON input (`--stdin json`), at most 64k. */
export const PUSH_ALLOW_ENTRY = 'queue push <e:name(dot)> --stdin --cli-foreground';

/** The whole `machine admin allow` line to run on the admin machine for an entry. */
export function allowLine(peer: string, entry: string, stdinJson: boolean): string {
  return `machine admin allow ${peer} ${stdinJson ? '--stdin json --stdin-max 64k ' : ''}-- ${entry}`;
}

/** The `--since` text of a window given in seconds: seconds up to what machine's duration type spells with 6 digits, then whole minutes (a 30-day window is `43200m`). */
export function sinceText(seconds: number): string {
  return seconds <= 999_999 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`;
}

/**
 * Why a remote wait cannot be built from these inputs, undefined when it can: the same checks the commands go through, run before the wait starts so a wrong
 * `--when` or `--after-id` is a usage error at once and not after the first slice.
 */
export function waitInputProblem(input: { event: string; whens: readonly string[]; afterId?: string }): string | undefined {
  try {
    waitCommand({ event: input.event, whens: input.whens, since: '1s', ...(input.afterId !== undefined && { afterId: input.afterId }), name: 'remote.check', timeoutSeconds: 1 });
    return undefined;
  } catch (error) {
    return error instanceof RemoteCommandError ? error.message : String(error);
  }
}

/** The first non-empty line of a text, at most `max` characters: what an error message quotes of the output of another program. */
export function firstLine(text: string, max = 300): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== '') ?? '';
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}
