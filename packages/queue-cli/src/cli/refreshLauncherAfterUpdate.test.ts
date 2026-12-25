import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { refreshLauncherAfterUpdate } from './refreshLauncherAfterUpdate.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-refresh-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const writeLauncher = (bin: string): void => {
  mkdirSync(join(dir, 'launcher'));
  writeFileSync(join(dir, 'launcher', 'queue-launch.js'), `const bin = ${JSON.stringify(bin)};\n`);
};

describe('refreshLauncherAfterUpdate', () => {
  it('runs the new install when no launcher exists', () => {
    const run = vi.fn();
    const log = vi.fn();
    refreshLauncherAfterUpdate({ configDir: dir, binPath: '/new/bin/queue.js', run, log });
    expect(run).toHaveBeenCalledWith('/new/bin/queue.js');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('refreshed'));
  });
  it('runs it when the launcher points at the previous install', () => {
    writeLauncher('/old/bin/queue.js');
    const run = vi.fn();
    refreshLauncherAfterUpdate({ configDir: dir, binPath: '/new/bin/queue.js', run, log: vi.fn() });
    expect(run).toHaveBeenCalled();
  });
  it('runs nothing when the launcher already points at this install', () => {
    writeLauncher('/new/bin/queue.js');
    const run = vi.fn();
    refreshLauncherAfterUpdate({ configDir: dir, binPath: '/new/bin/queue.js', run, log: vi.fn() });
    expect(run).not.toHaveBeenCalled();
  });
  it('tells a failure with the command to run by hand', () => {
    const log = vi.fn();
    refreshLauncherAfterUpdate({ configDir: dir, binPath: '/x', run: () => { throw new Error('boom'); }, log });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/NOT refreshed \(boom\).*queue distribute launcher/));
  });
});
