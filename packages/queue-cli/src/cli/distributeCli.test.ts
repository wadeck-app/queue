import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { distributeCommand } from './distributeCli.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-distcli-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function run(args: string[], nodePath = '/usr/local/bin/node'): { code: number; out: string; err: string } {
  let out = '';
  let err = '';
  const code = distributeCommand(args, { configDir: dir, binPath: '/pkg/bin/queue.js', nodePath, io: { stdout: { write: (t) => (out += t) }, stderr: { write: (t) => (err += t) } } });
  return { code, out, err };
}

describe('queue distribute manifest', () => {
  it('prints only the JSON manifest on stdout', () => {
    const result = run(['manifest']);
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(JSON.parse(result.out)).toMatchObject({ v: 1, entries: [{ id: 'push' }] });
  });
  it('refuses an extra argument', () => expect(run(['manifest', 'x']).code).toBe(1));
});

describe('queue distribute launcher', () => {
  it('writes the launcher, then says it is up to date', () => {
    expect(run(['launcher']).out).toContain('written');
    expect(existsSync(join(dir, 'launcher', 'queue-launch.js'))).toBe(true);
    expect(run(['launcher']).out).toContain('already up to date');
  });
});

describe('queue distribute alias', () => {
  it('prints the admin line for this node, warns about the missing launcher and the placeholder', () => {
    const result = run(['alias']);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/^machine admin cmd-alias set <this-machine> queue "\/usr\/local\/bin\/node .*queue-launch\.js"\n$/);
    expect(result.err).toContain('does not exist');
    expect(result.err).toContain('--machine');
  });
  it('is quiet on stderr when the launcher is right and the machine is named', () => {
    run(['launcher']);
    const result = run(['alias', '--machine', 'yoga6']);
    expect(result.err).toBe('');
    expect(result.out).toContain('cmd-alias set yoga6 queue');
  });
  it('refuses a versioned Node with the fix, accepts it when told', () => {
    const versioned = '/opt/nvm/v24.13.0/bin/node';
    const refused = run(['alias', '--node', versioned]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('--allow-versioned-node');
    expect(run(['alias', '--node', versioned, '--allow-versioned-node']).code).toBe(0);
  });
  it('refuses a flag without value and an unknown flag', () => {
    expect(run(['alias', '--node']).code).toBe(1);
    expect(run(['alias', '--bogus']).code).toBe(1);
  });
});

it('an unknown subcommand shows the usage', () => {
  expect(run(['nope']).err).toContain('Usage: queue distribute');
  expect(run([]).code).toBe(1);
});
