import { execFileSync, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ExecFileException } from 'node:child_process';
import type { WalEntry } from '#storage/queues/Wal.js';
import { extname, win32 } from 'node:path';
import { getErrorMessage } from '#util/errors.js';
import { resolveNpmShim } from '../transport/NpmShim.js';
import { findWindowsProgram } from '../transport/windowsProgram.js';

/** Exit code of `queue retry` when there is nothing to retry (gone, delivered, given up, running): the orch job is then skipped, not failed. */
export const RETRY_NOTHING_TO_DO_EXIT_CODE = 3;

export type BackoffStrategy = 'exponential' | 'linear';

// The delay never goes past this many minutes: exponential 1, 2, 4, 8, 16 then 16 again; linear 1, 2, 3 ... 16 then 16 again
const MAX_DELAY_MINUTES = 16;

/**
 * The delay before the next try, from the number of attempts that already failed (0 for an entry that never ran).
 * exponential: 2^attempts minutes; linear: attempts + 1 minutes; both capped at 16 minutes (the unit orch understands: "8m").
 */
export function computeBackoff(attempts: number, backoff: BackoffStrategy = 'exponential'): string {
  return `${backoffMinutes(attempts, backoff)}m`;
}

/** The same delay as {@link computeBackoff}, in minutes. */
export function backoffMinutes(attempts: number, backoff: BackoffStrategy = 'exponential'): number {
  const step = Number.isFinite(attempts) ? Math.max(0, Math.floor(attempts)) : 0;
  const minutes = backoff === 'linear' ? step + 1 : 2 ** Math.min(step, 10);
  return Math.min(minutes, MAX_DELAY_MINUTES);
}

/** Test seam: what the scheduler needs from the machine. */
export interface SchedulerDeps {
  /** The path of orch, or null when it is not on the PATH. */
  findOrch(): string | null;
  /** Runs orch and waits for it; throws when it fails. */
  runSync(file: string, args: string[]): void;
  /** A short random token that makes the job id unique. */
  randomSuffix(): string;
  /** Runs orch without waiting; the callback receives its failure, if any. */
  runAsync(file: string, args: string[], callback: (err: ExecFileException | null, stdout: string, stderr: string) => void): void;
}

/**
 * The orch program on PATH, or null. On Windows the lookup is the one a subscriber command gets (PATH only, PATHEXT order): `where orch` lists the extensionless
 * sh script that npm installs first, and Node cannot start it (ENOENT), while the `orch.cmd` next to it needs the shim handling below.
 */
export function findOrchProgram(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') {
    return findWindowsProgram('orch', undefined, env) ?? null;
  }
  try {
    const result = execFileSync('which', ['orch'], { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const line = result.trim().split('\n')[0]?.trim();
    return line && line.length > 0 ? line : null;
  } catch {
    return null;
  }
}

export interface OrchLaunch {
  file: string;
  args: string[];
}

/**
 * What to execute to run `found` with `args`. Node cannot start a .cmd (EINVAL) and the retry arguments carry a command line, so an npm-generated
 * `orch.cmd` is started as `node <its script>` (the same recognition a subscriber command gets, no cmd.exe, nothing to quote); an .exe runs as is.
 * Anything else on Windows is refused with the way out: running it through cmd.exe would put a command line through cmd's quoting.
 */
export function resolveOrchLaunch(found: string, args: string[], env: NodeJS.ProcessEnv, platform: NodeJS.Platform): OrchLaunch {
  if (platform !== 'win32') {
    return { file: found, args };
  }
  const extension = extname(found).toLowerCase();
  if (extension === '.exe' || extension === '.com') {
    return { file: found, args };
  }
  if (extension === '.cmd' || extension === '.bat') {
    const launch = resolveNpmShim(found, env);
    if (launch === undefined) {
      throw new Error(`'${found}' is not a standard npm shim, so it is not started through cmd.exe. Fix: install orch so that an orch.exe or the npm-generated orch.cmd is on the PATH of the daemon.`);
    }
    return { file: launch.nodeExe, args: [launch.script, ...args] };
  }
  throw new Error(`'${found}' cannot be started by the daemon (Windows starts .exe files and npm-generated .cmd shims only). Fix: put orch.cmd (npm install -g) or orch.exe on the PATH of the daemon, then restart it.`);
}

const defaultDeps: SchedulerDeps = {
  findOrch: () => findOrchProgram(),
  randomSuffix: () => randomUUID().slice(0, 8),
  runSync: (file, args) => {
    const launch = resolveOrchLaunch(file, args, process.env, process.platform);
    execFileSync(launch.file, launch.args, { stdio: 'pipe', windowsHide: true });
  },
  runAsync: (file, args, callback) => {
    let launch: OrchLaunch;
    try {
      launch = resolveOrchLaunch(file, args, process.env, process.platform);
    } catch (err) {
      callback(err as ExecFileException, '', '');
      return;
    }
    execFile(launch.file, launch.args, { windowsHide: true }, callback);
  },
};

export interface ScheduleOptions {
  /** The strategy of the subscriber the entry belongs to; absent: exponential. */
  backoff?: BackoffStrategy;
  /** Receives the failure of the asynchronous call (orch exited with an error or could not be spawned); absent: stderr. */
  onError?: (error: Error) => void;
}

/**
 * What a person reads about the job: orch shows the label as the title of its failure notification (the id alone says nothing),
 * the description in the job page.
 */
export function describeRetryJob(entry: WalEntry): { label: string; description: string } {
  const subscriber = entry.subscriberId.slice(entry.subscriberId.indexOf('/') + 1);
  // win32.basename splits on both separators: a WAL written on Windows can be read anywhere
  const folder = entry.meta.cwd ? win32.basename(entry.meta.cwd) : '';
  const where = folder !== '' ? ` (${folder})` : '';
  const failed = entry.lastError !== undefined ? ` Last failure: ${entry.lastError.slice(0, 500)}.` : '';
  return {
    label: `Queue retry: ${subscriber} on ${entry.event}${where}`.slice(0, 120),
    description:
      `Queue delivers the event ${entry.event} again to the subscriber ${entry.subscriberId}.${failed} ` +
      `If this job fails, its log says why and what to do. WAL entry: ${entry.id}.`,
  };
}

function failure(entry: WalEntry, cause: unknown, stderr: string): Error {
  const orchSays = stderr.trim() !== '' ? ` orch said: ${stderr.trim().slice(0, 500)}.` : '';
  const stderrOfCause = (cause as { stderr?: unknown } | undefined)?.stderr;
  const fromCause = stderr === '' && stderrOfCause !== undefined && String(stderrOfCause).trim() !== '' ? ` orch said: ${String(stderrOfCause).trim().slice(0, 500)}.` : '';
  return new Error(
    `could not schedule the retry of WAL entry ${entry.id} (${entry.subscriberId}): ${getErrorMessage(cause)}.${orchSays}${fromCause} ` +
    `The entry stays in the WAL and is not retried automatically. Fix: check that orch works (orch list), then run it by hand: queue retry --event ${entry.id}`,
    { cause },
  );
}

export class RetryScheduler {
  /** Replaced by tests only. */
  static deps: SchedulerDeps = defaultDeps;

  /**
   * Asks orch for a one-shot job that runs `queue retry --event <id>` after the backoff. `useSync` waits for orch (the daemon is shutting down).
   * Throws when orch is missing or, with `useSync`, when it fails; the asynchronous failure goes to `options.onError`.
   */
  static scheduleRetry(entry: WalEntry, useSync = false, options: ScheduleOptions = {}): void {
    const deps = RetryScheduler.deps;
    const orchPath = deps.findOrch();
    if (!orchPath) {
      throw new Error(
        'orch not found on PATH. Install @wadeck/orchestrator to enable retry scheduling.\n' +
        'Add orch to your PATH or install it globally.'
      );
    }

    const backoffStr = computeBackoff(entry.attempts, options.backoff);
    // orch add --once <id> --delay <duration> --command <cmd>: the id and --command are required (the call without them exits 4: "--command is required"). An orch id has only letters, digits and "-"; it is unique per call so a job that already fired never makes the next one a duplicate
    const jobId = `queue-retry-${entry.id.replace(/[^a-z0-9-]/gi, '-')}-${Math.max(0, Math.floor(entry.attempts) || 0)}-${deps.randomSuffix()}`;
    const { label, description } = describeRetryJob(entry);
    // --cli-foreground: a job has no terminal, queue would discard the output and the job log would not say why it failed
    const command = `queue retry --event ${entry.id} --cli-foreground`;
    const args = [
      'add', '--once', jobId, '--delay', backoffStr, '--command', command,
      '--label', label, '--description', description,
      '--skip-exit-codes', String(RETRY_NOTHING_TO_DO_EXIT_CODE),
    ];

    if (useSync) {
      try {
        deps.runSync(orchPath, args);
      } catch (err) {
        throw failure(entry, err, '');
      }
    } else {
      deps.runAsync(orchPath, args, (err, _stdout, stderr) => {
        if (err) {
          const error = failure(entry, err, stderr);
          if (options.onError !== undefined) {
            options.onError(error);
          } else {
            process.stderr.write(`[queue] RetryScheduler: ${getErrorMessage(error)}\n`);
          }
        }
      });
    }
  }
}
