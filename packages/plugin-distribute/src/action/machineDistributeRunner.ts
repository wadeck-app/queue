// The real DistributeRunner: ONE call = one `machine distribute --stdin -- <command words>` (the submit syntax of machine; the payload on its stdin, never in the text).
// What machine prints on success is documented as: `done (entry <n>)`, or `queued as <id>; check with: machine distribute result <id>` (exit 0 both), exit 1 failed
// (cause and Fix on stderr, or the daemon is not running), exit 2 usage (nothing submitted).
import { spawn, type SpawnOptions } from 'node:child_process';
import { getErrorMessage } from '@wadeck-app/queue-core';
import type { DistributeCall, DistributeOutcome, DistributeRunner } from './distributeRunner.js';

export interface RunningProcess {
  stdin: { end(data: string): unknown; on(event: 'error', listener: () => void): unknown };
  stdout: { on(event: 'data', listener: (chunk: unknown) => void): unknown };
  stderr: { on(event: 'data', listener: (chunk: unknown) => void): unknown };
  once(event: 'close', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error & { code?: string }) => void): unknown;
  kill(): unknown;
  pid?: number | undefined;
}

export type SpawnFn = (file: string, args: string[], options: SpawnOptions) => RunningProcess;

export interface MachineRunnerDeps {
  spawn?: SpawnFn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

const MACHINE_NOT_FOUND = 'the machine CLI was not found: the command "machine" is not on the PATH of the queue daemon. Fix: install the machine CLI (or fix the PATH) so that `machine --help` works, then restart the daemon (queue stop, queue start).';
const OUTPUT_CAP = 64 * 1024;

/** A word cmd.exe would read as an operator (`<@queue>` has `<` and `>`) is wrapped in double quotes: the .cmd shim hands it to Node, which drops the quotes. */
function cmdWord(word: string): string {
  return /[<>&|^%()]/.test(word) ? `"${word}"` : word;
}

/** The arguments after `machine`: the words of the replicated command come after `--`. */
export function distributeArgs(command: string): string[] {
  return ['distribute', '--stdin', '--', ...command.split(' ').filter((word) => word !== '')];
}

/** How to start `machine`: on Windows npm installs it as a `.cmd` shim, which Node refuses to spawn directly. */
export function launchOf(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, args: readonly string[]): { file: string; args: string[]; verbatim: boolean } {
  if (platform === 'win32') {
    return { file: env['ComSpec'] ?? 'cmd.exe', args: ['/d', '/s', '/c', ['machine', ...args.map(cmdWord)].join(' ')], verbatim: true };
  }
  return { file: 'machine', args: [...args], verbatim: false };
}

/** What machine printed on exit 0: the proposal id when the command is still pending, nothing when it was applied at once. */
export function proposalIdOf(stdout: string): string | undefined {
  return /queued as (\S+?)(?:;|\s|$)/.exec(stdout)?.[1];
}

export function createMachineDistributeRunner(deps: MachineRunnerDeps = {}): DistributeRunner {
  const doSpawn: SpawnFn = deps.spawn ?? ((file, args, options) => spawn(file, args, { ...options, windowsHide: true }) as unknown as RunningProcess);
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  return {
    run(call: DistributeCall): Promise<DistributeOutcome> {
      return new Promise((resolve) => {
        const launch = launchOf(platform, env, distributeArgs(call.command));
        let child: RunningProcess;
        try {
          child = doSpawn(launch.file, launch.args, { shell: false, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'], ...(launch.verbatim && { windowsVerbatimArguments: true }) });
        } catch (error) {
          resolve({ kind: 'failed', message: `cannot start machine: ${getErrorMessage(error)}` });
          return;
        }
        let stdout = '';
        let stderr = '';
        let done = false;
        const finish = (outcome: DistributeOutcome): void => {
          if (done) {
            return;
          }
          done = true;
          clearTimeout(timer);
          call.signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const stop = (): void => {
          // On Windows child.kill() ends cmd.exe only: the machine it launched would go on
          if (platform === 'win32' && child.pid !== undefined) {
            try {
              doSpawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, env, stdio: 'ignore' });
              return;
            } catch {
              // fall back to the direct child
            }
          }
          child.kill();
        };
        const onAbort = (): void => {
          stop();
          finish({ kind: 'timeout' });
        };
        const timer = setTimeout(onAbort, call.timeoutMs);
        call.signal?.addEventListener('abort', onAbort, { once: true });
        child.stdout.on('data', (chunk) => {
          if (stdout.length < OUTPUT_CAP) {
            stdout += String(chunk);
          }
        });
        child.stderr.on('data', (chunk) => {
          if (stderr.length < OUTPUT_CAP) {
            stderr += String(chunk);
          }
        });
        child.stdin.on('error', () => undefined);
        child.once('error', (error) => finish({ kind: 'failed', message: error.code === 'ENOENT' ? MACHINE_NOT_FOUND : `cannot start machine: ${getErrorMessage(error)}` }));
        child.once('close', (code) => {
          if (code === 0) {
            const proposalId = proposalIdOf(stdout);
            finish({ kind: 'proposed', ...(proposalId !== undefined && { proposalId }) });
          } else if (code === 2) {
            finish({ kind: 'failed', code: 'usage', message: stderr.trim() || 'machine refused the arguments (usage); nothing was submitted.' });
          // cmd.exe says the command is unknown in English or in a localized sentence (escaped so that the source stays ASCII)
          } else if (platform === 'win32' && code === 1 && /not recognized|n\u0027est p\u0061s reconn\u0075/i.test(stderr)) {
            finish({ kind: 'failed', message: MACHINE_NOT_FOUND });
          } else {
            finish({ kind: 'failed', message: stderr.trim() || stdout.trim() || `machine distribute exited with ${code === null ? 'a signal' : code} and printed nothing` });
          }
        });
        child.stdin.end(call.stdin);
      });
    },
  };
}
