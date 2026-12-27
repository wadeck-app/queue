// The seam between the remote plugin and the `machine` CLI: ONE call = one `machine run` of one allow-listed command on a peer, with an optional request on
// its stdin. Nothing else here knows a process; the real runner spawns the `machine` binary, tests inject a fake.
// Data never travels in the command text (machine allows a command by its exact text or a typed template, 2048 printable ASCII characters at most): it goes on
// the stdin channel (`--stdin -`), with the input declared as a rule (`--stdin-format json --stdin-chars utf8-text --stdin-max 64k`) so that a command the peer
// does not allow yet can be reviewed by its admin. This is machine's own security model: the runner never sends the data any other way.
import { spawn } from 'node:child_process';
import { getErrorMessage, isRecord } from '@wadeck-app/queue-core';

/** One call of `machine run`. The `command` was validated by remoteCommand.ts (one line of printable ASCII, no shell metacharacter). */
export interface MachineCall {
  /** The name, alias or uuid of the peer as `machine peer list` shows it. */
  peer: string;
  /** The command text for the peer (one argument after `--`). */
  command: string;
  /** The request, as JSON text, for the stdin of the command. Absent: the command takes no input. */
  stdin?: string;
  /** How long this process waits for `machine` before it kills it and reports `timeout`. */
  timeoutMs: number;
  /** The peer does not allow the command yet: ask its admin instead of being refused at once (`--wait`), for at most `ms`, saying `why` (printable ASCII, 200 characters). Absent: refused at once (`--no-wait`). */
  hold?: { ms: number; why: string };
  /** Aborted: the caller gives this call up. `machine` is killed (with what it started) and the call reports `timeout`. */
  signal?: AbortSignal;
}

/**
 * The codes of the `machine run --json` document (stable, never renamed, a new case adds a string at the end). A code this list does not know (a newer
 * machine) is kept as printed, never validated away.
 */
export const MACHINE_RUN_CODES = [
  'ok', 'timeout', 'refused:not-allowed', 'refused:input-not-allowed', 'refused:input-too-large', 'refused:input-chars', 'refused:input-format',
  'refused:input-declaration-missing', 'refused:other', 'denied', 'target-too-old', 'unreachable', 'unknown-machine', 'usage', 'failed',
] as const;

export type MachineOutcome =
  | {
    kind: 'ran';
    /** The exit code of the command on the peer; null when it was killed there. */
    exitCode: number | null;
    stdout: string;
    stderr: string;
    /** The peer killed the command at its time limit (60 s). */
    timedOut: boolean;
    /** The output went over what `machine run` keeps (1 MiB): `stdout` is cut and must not be parsed. */
    truncated: boolean;
  }
  | {
    kind: 'failed';
    /** The sentence of the document, or the stderr text of `machine`. */
    message: string;
    /** The code of the document as printed (see MACHINE_RUN_CODES), absent for an older machine that printed none. */
    code?: string;
  }
  | { kind: 'timeout' };

export interface MachineRunner {
  run(call: MachineCall): Promise<MachineOutcome>;
}

/** The arguments of `machine run` that carry the request: read this process's stdin, declared as a JSON rule of at most 64 KiB. */
export const STDIN_ARGS: readonly string[] = ['--stdin', '-', '--stdin-format', 'json', '--stdin-chars', 'utf8-text', '--stdin-max', '64k'];

/** `machine run --wait` takes 10 s to 60 min. */
const HOLD_MIN_SECONDS = 10;
const HOLD_MAX_SECONDS = 3600;

/**
 * The arguments after `machine`. By default refused at once when the peer does not allow the command (`--no-wait`): the caller says which entry to create, a loop never waits
 * ten minutes by accident. With `hold` the request is held for the admin of the peer to approve (`--wait`), once, on purpose.
 */
export function machineArgs(call: MachineCall): string[] {
  const waiting = call.hold === undefined
    ? ['--no-wait']
    : ['--wait', `${Math.min(HOLD_MAX_SECONDS, Math.max(HOLD_MIN_SECONDS, Math.ceil(call.hold.ms / 1000)))}s`, '--why', call.hold.why];
  return ['run', call.peer, ...waiting, '--json', ...(call.stdin === undefined ? [] : STDIN_ARGS), '--', call.command];
}

/** How to start `machine` without a shell of our own: on Windows npm installs it as a `.cmd` shim, which Node refuses to spawn directly. */
export function launchOf(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, args: readonly string[]): { file: string; args: string[] } {
  if (platform === 'win32') {
    return { file: env['ComSpec'] ?? 'cmd.exe', args: ['/d', '/s', '/c', 'machine', ...args] };
  }
  return { file: 'machine', args: [...args] };
}

export interface RunningProcess {
  stdin: { end(data: string): unknown; on(event: 'error', listener: () => void): unknown };
  stdout: { on(event: 'data', listener: (chunk: unknown) => void): unknown };
  stderr: { on(event: 'data', listener: (chunk: unknown) => void): unknown };
  once(event: 'close', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error & { code?: string }) => void): unknown;
  kill(): unknown;
  pid?: number | undefined;
}

export interface RunnerSpawnOptions {
  shell: false;
  windowsHide: true;
  env: NodeJS.ProcessEnv;
  stdio: ['pipe', 'pipe', 'pipe'];
}

export type SpawnFn = (file: string, args: string[], options: RunnerSpawnOptions) => RunningProcess;

export interface NodeRunnerDeps {
  spawn?: SpawnFn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Ends a process and what it started. Default: `taskkill /T /F` on Windows (the child is `cmd.exe`, which would leave `machine` running), `kill()` elsewhere. */
  killTree?: (child: RunningProcess) => void;
}

/** Ends `child` and the processes it started. On Windows `child.kill()` only ends `cmd.exe`: the `machine` it launched would go on (a held request lasts minutes). */
function defaultKillTree(platform: NodeJS.Platform, doSpawn: SpawnFn, env: NodeJS.ProcessEnv): (child: RunningProcess) => void {
  return (child) => {
    if (platform === 'win32' && child.pid !== undefined) {
      try {
        doSpawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
        return;
      } catch {
        // taskkill could not start: fall back to ending the direct child
      }
    }
    child.kill();
  };
}

/** What the runner keeps of each output stream of `machine` (its own cap on the command output is 1 MiB, JSON-escaped). */
const OUTPUT_CAP = 16 * 1024 * 1024;

const MACHINE_NOT_FOUND = 'the machine CLI was not found: the command "machine" is not on the PATH of this process. Fix: install the machine CLI (or fix the PATH) so that `machine --help` works in this terminal.';

interface MachineDocument {
  type: string | undefined;
  code: string | undefined;
  message: string | undefined;
  reason: string | undefined;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** The document `machine run --json` printed, or undefined when the text is not one. */
function parseDocument(text: string): MachineDocument | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const { exitCode, stdout, stderr, timedOut, truncated, type, code, message, reason } = parsed;
  if (exitCode !== null && exitCode !== undefined && typeof exitCode !== 'number') {
    return undefined;
  }
  return {
    type: optionalText(type),
    code: optionalText(code),
    message: optionalText(message),
    reason: optionalText(reason),
    exitCode: typeof exitCode === 'number' ? exitCode : null,
    stdout: optionalText(stdout) ?? '',
    stderr: optionalText(stderr) ?? '',
    timedOut: timedOut === true || code === 'timeout',
    truncated: truncated === true,
  };
}

function chunkText(chunk: unknown): string {
  if (typeof chunk === 'string') {
    return chunk;
  }
  return Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
}

export function createNodeMachineRunner(deps: NodeRunnerDeps = {}): MachineRunner {
  const doSpawn: SpawnFn = deps.spawn ?? ((file, args, options) => spawn(file, args, { ...options, windowsHide: true }) as unknown as RunningProcess);
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const killTree = deps.killTree ?? defaultKillTree(platform, doSpawn, env);

  return {
    run(call) {
      const launch = launchOf(platform, env, machineArgs(call));
      return new Promise<MachineOutcome>((resolve) => {
        let child: RunningProcess;
        try {
          child = doSpawn(launch.file, launch.args, { shell: false, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (error) {
          resolve({ kind: 'failed', message: `could not start machine: ${getErrorMessage(error)}. Fix: check that \`machine --help\` works in this terminal.` });
          return;
        }
        let out = '';
        let err = '';
        let settled = false;
        const finish = (outcome: MachineOutcome): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          call.signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const giveUp = (): void => {
          killTree(child);
          finish({ kind: 'timeout' });
        };
        const onAbort = (): void => {
          if (!settled) {
            giveUp();
          }
        };
        const timer = setTimeout(giveUp, call.timeoutMs);
        if (call.signal?.aborted === true) {
          giveUp();
        } else {
          call.signal?.addEventListener('abort', onAbort, { once: true });
        }
        child.stdout.on('data', (chunk) => {
          if (out.length < OUTPUT_CAP) {
            out += chunkText(chunk);
          }
        });
        child.stderr.on('data', (chunk) => {
          if (err.length < OUTPUT_CAP) {
            err += chunkText(chunk);
          }
        });
        // A closed pipe (the process ended before reading its stdin) is told by its exit, not by this error
        child.stdin.on('error', () => undefined);
        child.once('error', (error) => finish({ kind: 'failed', message: error.code === 'ENOENT' ? MACHINE_NOT_FOUND : `could not run machine: ${getErrorMessage(error)}` }));
        child.once('close', (code) => {
          // The document first, whatever the exit code: machine tells a refusal or an unknown peer there, with the stable code the caller acts on
          const document = parseDocument(out);
          if (document !== undefined) {
            const ran = document.type === 'result' || (document.type === undefined && document.code === undefined);
            if (ran) {
              finish({ kind: 'ran', exitCode: document.exitCode, stdout: document.stdout, stderr: document.stderr, timedOut: document.timedOut, truncated: document.truncated });
              return;
            }
            if (document.code === 'timeout') {
              finish({ kind: 'timeout' });
              return;
            }
            finish({ kind: 'failed', message: document.message ?? document.reason ?? err.trim(), ...(document.code !== undefined && { code: document.code }) });
            return;
          }
          finish({ kind: 'failed', message: err.trim() !== '' ? err.trim() : `machine run ended with exit ${code === null ? 'killed' : code} and printed no result${out.trim() === '' ? '' : `: ${out.trim().slice(0, 200)}`}` });
        });
        child.stdin.end(call.stdin ?? '');
      });
    },
  };
}
