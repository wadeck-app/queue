import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launcherPath, launcherProblem, writeLauncher } from './launcher.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-launcher-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

// A stand-in for bin/queue.js: prints its arguments, one env var, reads stdin, exits with the code it is given
const fakeBin = (): string => {
  const bin = join(dir, 'fake-bin.js');
  writeFileSync(bin, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log(JSON.stringify({args:process.argv.slice(2),env:process.env.MACHINE_LOG_PROPOSAL_ID,stdin:s}));process.exit(Number(process.env.EXIT_WITH??0));});");
  return bin;
};

describe('writeLauncher', () => {
  it('writes the file, then reports no change for the same target, and no temporary file stays', () => {
    const first = writeLauncher(dir, '/a/bin/queue.js');
    expect(first).toEqual({ path: launcherPath(dir), changed: true });
    expect(writeLauncher(dir, '/a/bin/queue.js').changed).toBe(false);
    expect(readdirSync(join(dir, 'launcher'))).toEqual(['queue-launch.js']);
  });
  it('rewrites it when the install moved', () => {
    writeLauncher(dir, '/a/bin/queue.js');
    expect(writeLauncher(dir, '/b/bin/queue.js').changed).toBe(true);
    expect(readFileSync(launcherPath(dir), 'utf8')).toContain('/b/bin/queue.js');
  });
});

describe('launcherProblem', () => {
  it('names the missing file and the fix', () => {
    expect(launcherProblem(dir, '/a')).toContain("queue plugin distribute launcher");
  });
  it('names a stale target', () => {
    writeLauncher(dir, '/old/bin/queue.js');
    expect(launcherProblem(dir, '/new/bin/queue.js')).toContain('does not point at');
  });
  it('is quiet when it is right', () => {
    writeLauncher(dir, '/a');
    expect(launcherProblem(dir, '/a')).toBeUndefined();
  });
});

describe('the launcher run by node', () => {
  it('forwards the arguments, the stdin, the MACHINE_LOG_* environment and the exit code, with no shell', () => {
    mkdirSync(join(dir, 'x'));
    const { path } = writeLauncher(dir, fakeBin());
    const result = spawnSync(process.execPath, [path, 'push', 'ev', '--stdin'], { input: '{"a":1}', encoding: 'utf8', env: { ...process.env, MACHINE_LOG_PROPOSAL_ID: 'p-1', EXIT_WITH: '3' } });
    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toEqual({ args: ['plugin', 'distribute', 'push', 'ev', '--stdin'], env: 'p-1', stdin: '{"a":1}' });
  });
  it('says what to do when the target cannot run, and exits 1', () => {
    const { path } = writeLauncher(dir, join(dir, 'missing.js'));
    const result = spawnSync(process.execPath, [path], { encoding: 'utf8' });
    expect(result.status).toBe(1);
  });
});
