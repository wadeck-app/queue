import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { createMachineDistributeRunner, distributeArgs, launchOf, proposalIdOf, type RunningProcess, type SpawnFn } from './machineDistributeRunner.js';
import { pushCommandText } from '../command/distributeCommand.js';

interface Fake { child: RunningProcess; stdinText: () => string; finish: (code: number | null, out?: string, err?: string) => void; killed: () => boolean; emitter: EventEmitter }

function fakeChild(): Fake {
  const emitter = new EventEmitter();
  const out = new EventEmitter();
  const err = new EventEmitter();
  let stdin = '';
  let killed = false;
  const child = {
    stdin: { end: (data: string) => (stdin = data), on: () => undefined },
    stdout: { on: (_e: 'data', l: (c: string) => void) => out.on('data', l) },
    stderr: { on: (_e: 'data', l: (c: string) => void) => err.on('data', l) },
    once: (event: string, listener: (...a: never[]) => void) => emitter.once(event, listener as never),
    kill: () => (killed = true),
    pid: 42,
  } as unknown as RunningProcess;
  return {
    child, emitter, stdinText: () => stdin, killed: () => killed,
    finish: (code, o = '', e = '') => {
      if (o) {
        out.emit('data', o);
      }
      if (e) {
        err.emit('data', e);
      }
      emitter.emit('close', code);
    },
  };
}

function runnerWith(fake: Fake, platform: NodeJS.Platform = 'linux'): { runner: ReturnType<typeof createMachineDistributeRunner>; calls: Array<{ file: string; args: string[] }> } {
  const calls: Array<{ file: string; args: string[] }> = [];
  const spawn: SpawnFn = (file, args) => {
    calls.push({ file, args });
    return fake.child;
  };
  return { runner: createMachineDistributeRunner({ spawn, platform, env: {} }), calls };
}
const call = { command: pushCommandText('on.thing'), stdin: '{"n":1}', timeoutMs: 5000 };

describe('arguments', () => {
  it('puts the words of the command after --, the body on stdin', () => {
    expect(distributeArgs(call.command)).toEqual(['distribute', '--stdin', '--', '<@queue>', 'apply', 'push', 'on.thing', '--stdin', '--apply-schema', '1', '--cli-foreground']);
  });
  it('on Windows quotes the word cmd.exe would read as redirections', () => {
    const launch = launchOf('win32', { ComSpec: 'cmd.exe' }, distributeArgs(call.command));
    expect(launch.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(launch.args[3]).toBe('machine distribute --stdin -- "<@queue>" apply push on.thing --stdin --apply-schema 1 --cli-foreground');
  });
  it('elsewhere runs machine itself, no shell', () => expect(launchOf('linux', {}, ['a'])).toMatchObject({ file: 'machine', args: ['a'] }));
});

describe('proposalIdOf', () => {
  it('reads the id of a pending command', () => expect(proposalIdOf('queued as abc-123; check with: machine distribute result abc-123\n')).toBe('abc-123'));
  it('is undefined when it was done at once', () => expect(proposalIdOf('done (entry 12)\n')).toBeUndefined());
});

describe('run', () => {
  it('exit 0 "done": proposed, the payload went on stdin', async () => {
    const fake = fakeChild();
    const { runner } = runnerWith(fake);
    const result = runner.run(call);
    fake.finish(0, 'done (entry 3)\n');
    expect(await result).toEqual({ kind: 'proposed' });
    expect(fake.stdinText()).toBe('{"n":1}');
  });
  it('exit 0 "queued": proposed with the id', async () => {
    const fake = fakeChild();
    const result = runnerWith(fake).runner.run(call);
    fake.finish(0, 'queued as p-9; check with: machine distribute result p-9\n');
    expect(await result).toEqual({ kind: 'proposed', proposalId: 'p-9' });
  });
  it('exit 1: failed with the stderr (cause and Fix) as printed', async () => {
    const fake = fakeChild();
    const result = runnerWith(fake).runner.run(call);
    fake.finish(1, '', 'the daemon is not running.\nFix: machine daemon\n');
    expect(await result).toEqual({ kind: 'failed', message: 'the daemon is not running.\nFix: machine daemon' });
  });
  it('exit 2: usage, nothing submitted', async () => {
    const fake = fakeChild();
    const result = runnerWith(fake).runner.run(call);
    fake.finish(2, '', 'bad flag');
    expect(await result).toMatchObject({ kind: 'failed', code: 'usage' });
  });
  it('machine missing: says how to fix it', async () => {
    const fake = fakeChild();
    const result = runnerWith(fake).runner.run(call);
    fake.emitter.emit('error', Object.assign(new Error('spawn machine ENOENT'), { code: 'ENOENT' }));
    expect(await result).toMatchObject({ kind: 'failed', message: expect.stringContaining('Fix:') });
  });
  it('a silent failure still says the exit code', async () => {
    const fake = fakeChild();
    const result = runnerWith(fake).runner.run(call);
    fake.finish(7);
    expect(await result).toMatchObject({ kind: 'failed', message: expect.stringContaining('exited with 7') });
  });
  it('timeout kills machine and reports timeout', async () => {
    const fake = fakeChild();
    const result = runnerWith(fake).runner.run({ ...call, timeoutMs: 10 });
    expect(await result).toEqual({ kind: 'timeout' });
    expect(fake.killed()).toBe(true);
  });
  it('an abort reports timeout too', async () => {
    const fake = fakeChild();
    const controller = new AbortController();
    const result = runnerWith(fake).runner.run({ ...call, signal: controller.signal });
    controller.abort();
    expect(await result).toEqual({ kind: 'timeout' });
  });
});

// Windows only: machine is an npm .cmd shim there, and cmd.exe reads '<' and '>' as redirections. A fixture shim stands for machine and records what it received.
describe.runIf(process.platform === 'win32')('through a real .cmd shim (Windows)', () => {
  it('hands the words, <@queue> included, and the body to machine unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-fakemachine-'));
    try {
      writeFileSync(join(dir, 'fake.cjs'), 'const fs=require("node:fs");fs.writeFileSync(process.argv[2],JSON.stringify({argv:process.argv.slice(3),stdin:fs.readFileSync(0,"utf8")}));console.log("done (entry 1)");\n');
      const record = join(dir, 'record.json');
      writeFileSync(join(dir, 'machine.cmd'), `@echo off\r\n"${process.execPath}" "${join(dir, 'fake.cjs')}" "${record}" %*\r\n`);
      const env = { ...process.env, PATH: `${dir};${process.env['PATH'] ?? ''}` };
      const outcome = await createMachineDistributeRunner({ env }).run(call);
      expect(outcome).toEqual({ kind: 'proposed' });
      expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual({ argv: distributeArgs(call.command), stdin: '{"n":1}' });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
