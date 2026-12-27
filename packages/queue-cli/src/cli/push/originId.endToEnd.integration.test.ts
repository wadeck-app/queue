import { describe, it, expect, afterEach } from 'vitest';
import { createIsolatedCliEnv, type IsolatedCliEnv } from '../../testing/isolatedCliEnv.js';
import { createCliRunner } from '../../testing/runCli.js';
import { waitForPortFree } from '../../testing/testWaitFor.js';

// Exactly-once of a relayed event through the bundled CLI and a real daemon (push protocol 1.8.0): copies of one origin id run once,
// a restart of the daemon forgets nothing, and every copy is told what happened.
let iso: IsolatedCliEnv | undefined;

afterEach(async () => {
  if (iso !== undefined) {
    runCli(['stop']);
    await waitForPortFree(iso.daemonPort);
    iso.cleanup();
    iso = undefined;
  }
});

const runCli = createCliRunner(() => (iso ??= createIsolatedCliEnv()).env);

const pushes = (): number => {
  const history = runCli(['history', '--event', 'on.relay.thing', '--json']);
  expect(history.exitCode, history.stderr).toBe(0);
  return (JSON.parse(history.stdout) as { entries: unknown[] }).entries.length;
};

describe('queue push --origin-id', () => {
  it('runs a copy once, drops the next ones, and still drops them after the daemon restarted', () => {
    const first = runCli(['push', 'on.relay.thing', '{"n":1}', '--origin-id', 'o-e2e-1']);
    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stdout + first.stderr).toContain('queued');

    const second = runCli(['push', 'on.relay.thing', '{"n":1}', '--origin-id', 'o-e2e-1']);
    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stdout).toContain('duplicate - origin id o-e2e-1 was already run here');
    expect(pushes()).toBe(1);

    expect(runCli(['stop']).exitCode).toBe(0);
    const afterRestart = runCli(['push', 'on.relay.thing', '{"n":1}', '--origin-id', 'o-e2e-1']);
    expect(afterRestart.exitCode, afterRestart.stderr).toBe(0);
    expect(afterRestart.stdout).toContain('duplicate');
    expect(pushes()).toBe(1);

    const other = runCli(['push', 'on.relay.thing', '{"n":2}', '--origin-id', 'o-e2e-2']);
    expect(other.exitCode, other.stderr).toBe(0);
    expect(pushes()).toBe(2);
  });

  it('refuses an origin id it cannot use, with the reason, and records nothing', () => {
    const bad = runCli(['push', 'on.relay.thing', '{}', '--origin-id', `x${'y'.repeat(250)}`]);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain('limit is 200');
    expect(pushes()).toBe(0);
  });

  it('refuses the flag without its value, naming what to give', () => {
    const missing = runCli(['push', 'on.relay.thing', '{}', '--origin-id']);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain('--origin-id');
  });
});
