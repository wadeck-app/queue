import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeMachineRunner, launchOf, machineArgs, STDIN_ARGS, type RunningProcess, type SpawnFn } from './machineRunner.js';

describe('machineArgs', () => {
  it('runs one command refused at once when not allowed, as JSON, the command being one argument after --', () => {
    expect(machineArgs({ peer: 'box', command: 'queue wait x --json', timeoutMs: 1 })).toEqual(['run', 'box', '--no-wait', '--json', '--', 'queue wait x --json']);
  });

  it('carries the request on the stdin channel with its input declared as a JSON rule: never in the command', () => {
    const args = machineArgs({ peer: 'box', command: 'queue push a --stdin', stdin: '{"k":1}', timeoutMs: 1 });
    expect(args).toEqual(['run', 'box', '--no-wait', '--json', ...STDIN_ARGS, '--', 'queue push a --stdin']);
    expect(args.join(' ')).not.toContain('"k"');
  });
});

// Any path works: launchOf only hands the ComSpec value over
const COMSPEC = join(tmpdir(), 'cmd.exe');

describe('launchOf', () => {
  it('goes through cmd.exe on Windows (machine is an npm .cmd shim), straight on the other systems', () => {
    expect(launchOf('win32', { ComSpec: COMSPEC }, ['run', 'box'])).toEqual({ file: COMSPEC, args: ['/d', '/s', '/c', 'machine', 'run', 'box'] });
    expect(launchOf('linux', {}, ['run', 'box'])).toEqual({ file: 'machine', args: ['run', 'box'] });
  });
});

interface FakeScript { stdout?: string; stderr?: string; code?: number | null; spawnError?: Error & { code?: string }; never?: boolean }

function fakeSpawn(script: FakeScript): { spawn: SpawnFn; spawned: Array<{ file: string; args: string[] }>; stdinText: () => string; killed: () => boolean } {
  const spawned: Array<{ file: string; args: string[] }> = [];
  let received = '';
  let wasKilled = false;
  const spawn: SpawnFn = (file, args) => {
    spawned.push({ file, args });
    const child = new EventEmitter();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const stdin = Object.assign(new EventEmitter(), {
      end: (data: string) => {
        received = data;
        queueMicrotask(() => {
          if (script.never) {
            return;
          }
          if (script.spawnError) {
            child.emit('error', script.spawnError);
            return;
          }
          if (script.stdout !== undefined) {
            stdout.emit('data', Buffer.from(script.stdout));
          }
          if (script.stderr !== undefined) {
            stderr.emit('data', script.stderr);
          }
          child.emit('close', script.code ?? 0);
        });
      },
    });
    return Object.assign(child, { stdin, stdout, stderr, kill: () => { wasKilled = true; } }) as unknown as RunningProcess;
  };
  return { spawn, spawned, stdinText: () => received, killed: () => wasKilled };
}

const call = { peer: 'box', command: 'queue push a --stdin', stdin: '{"\u00e9":1}', timeoutMs: 5_000 };
const doc = (over: Record<string, unknown>): string => JSON.stringify({ type: 'result', code: 'ok', exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, ...over });

describe('createNodeMachineRunner', () => {
  it('sends the request on stdin, never in the arguments', async () => {
    const fake = fakeSpawn({ stdout: doc({ stdout: 'done' }) });
    await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run(call);
    expect(fake.stdinText()).toBe('{"\u00e9":1}');
    expect(fake.spawned[0]!.args.join(' ')).not.toContain('\u00e9');
  });

  it('a command that ran: its exit code, output, and the two limits', async () => {
    const fake = fakeSpawn({ stdout: doc({ exitCode: 2, stdout: 'out', stderr: 'err', timedOut: true, truncated: true }) });
    expect(await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run(call)).toEqual({ kind: 'ran', exitCode: 2, stdout: 'out', stderr: 'err', timedOut: true, truncated: true });
  });

  it('a document of an older machine (no type, no code) is a command that ran', async () => {
    const fake = fakeSpawn({ stdout: JSON.stringify({ exitCode: 0, stdout: 'x', stderr: '' }) });
    expect(await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run(call)).toMatchObject({ kind: 'ran', exitCode: 0, stdout: 'x' });
  });

  it('a refusal keeps its stable code, whatever the exit code of machine', async () => {
    const fake = fakeSpawn({ stdout: JSON.stringify({ type: 'refused', code: 'refused:not-allowed', message: 'box does not allow it' }), code: 255 });
    expect(await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run(call)).toEqual({ kind: 'failed', message: 'box does not allow it', code: 'refused:not-allowed' });
  });

  it('the timeout code of the document is a timeout, not a failure', async () => {
    const fake = fakeSpawn({ stdout: JSON.stringify({ type: 'error', code: 'timeout', message: 'slow' }), code: 255 });
    expect(await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run(call)).toEqual({ kind: 'timeout' });
  });

  it('with no document, the stderr of machine is the message; with nothing at all, the exit code is said', async () => {
    const withText = fakeSpawn({ stderr: 'machine: could not connect\n', code: 255 });
    expect(await createNodeMachineRunner({ spawn: withText.spawn, platform: 'linux', env: {} }).run(call)).toEqual({ kind: 'failed', message: 'machine: could not connect' });
    const silent = fakeSpawn({ code: 3 });
    expect(await createNodeMachineRunner({ spawn: silent.spawn, platform: 'linux', env: {} }).run(call)).toMatchObject({ kind: 'failed', message: expect.stringContaining('exit 3 and printed no result') });
  });

  it('a machine CLI that is not installed says where to look', async () => {
    const fake = fakeSpawn({ spawnError: Object.assign(new Error('spawn machine ENOENT'), { code: 'ENOENT' }) });
    expect(await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run(call)).toMatchObject({ kind: 'failed', message: expect.stringContaining('not on the PATH') });
  });

  it('kills a machine that does not answer in time and reports a timeout', async () => {
    const fake = fakeSpawn({ never: true });
    expect(await createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {} }).run({ ...call, timeoutMs: 10 })).toEqual({ kind: 'timeout' });
    expect(fake.killed()).toBe(true);
  });
});

describe('stopping machine', () => {
  it('a timeout ends the whole process tree through killTree, not only the direct child', async () => {
    const fake = fakeSpawn({ never: true });
    const killed: RunningProcess[] = [];
    const runner = createNodeMachineRunner({ spawn: fake.spawn, platform: 'win32', env: { ComSpec: 'cmd.exe' }, killTree: (child) => { killed.push(child); } });
    expect(await runner.run({ ...call, timeoutMs: 10 })).toEqual({ kind: 'timeout' });
    expect(killed).toHaveLength(1);
    expect(fake.killed()).toBe(false);
  });

  it('an abort of the caller stops machine at once and reports a timeout', async () => {
    const fake = fakeSpawn({ never: true });
    const controller = new AbortController();
    const killed: RunningProcess[] = [];
    const runner = createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {}, killTree: (child) => { killed.push(child); } });
    const pending = runner.run({ ...call, timeoutMs: 60_000, signal: controller.signal });
    controller.abort();
    expect(await pending).toEqual({ kind: 'timeout' });
    expect(killed).toHaveLength(1);
  });

  it('a call whose signal is already aborted does not wait', async () => {
    const fake = fakeSpawn({ never: true });
    const controller = new AbortController();
    controller.abort();
    const runner = createNodeMachineRunner({ spawn: fake.spawn, platform: 'linux', env: {}, killTree: () => undefined });
    expect(await runner.run({ ...call, timeoutMs: 60_000, signal: controller.signal })).toEqual({ kind: 'timeout' });
  });

  it('on Windows the default kill runs taskkill /T /F on the pid; elsewhere it kills the child', async () => {
    const taskkills: string[][] = [];
    let direct = 0;
    const spawnWithPid: SpawnFn = (file, args, options) => {
      if (file === 'taskkill') {
        taskkills.push(args);
        return {} as RunningProcess;
      }
      const child = fakeSpawn({ never: true }).spawn(file, args, options) as RunningProcess & { pid?: number };
      child.pid = 4321;
      (child as { kill: () => void }).kill = () => { direct++; };
      return child;
    };
    await createNodeMachineRunner({ spawn: spawnWithPid, platform: 'win32', env: { ComSpec: 'cmd.exe' } }).run({ ...call, timeoutMs: 10 });
    expect(taskkills).toEqual([['/pid', '4321', '/T', '/F']]);
    expect(direct).toBe(0);
    await createNodeMachineRunner({ spawn: spawnWithPid, platform: 'linux', env: {} }).run({ ...call, timeoutMs: 10 });
    expect(direct).toBe(1);
  });
});

describe('machineArgs with a held request', () => {
  it('asks the admin of the peer (--wait, with the reason) instead of being refused at once, and bounds the wait to what machine accepts', () => {
    expect(machineArgs({ peer: 'box', command: 'queue wait x --json', timeoutMs: 1, hold: { ms: 600_000, why: 'a reason' } })).toEqual(['run', 'box', '--wait', '600s', '--why', 'a reason', '--json', '--', 'queue wait x --json']);
    expect(machineArgs({ peer: 'box', command: 'c', timeoutMs: 1, hold: { ms: 1_000, why: 'w' } })).toContain('10s');
    expect(machineArgs({ peer: 'box', command: 'c', timeoutMs: 1, hold: { ms: 99 * 3_600_000, why: 'w' } })).toContain('3600s');
  });
});
