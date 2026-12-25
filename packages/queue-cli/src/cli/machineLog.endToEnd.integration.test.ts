import { describe, it, expect, afterEach } from 'vitest';
import { createIsolatedCliEnv, type IsolatedCliEnv } from '../testing/isolatedCliEnv.js';
import { createCliRunner } from '../testing/runCli.js';
import { waitForPortFree } from '../testWaitFor.js';

// `queue push --from-machine-log` through the bundled CLI and a real daemon (push protocol 1.9.0): the proposal id is the origin id, a live entry is
// recorded once, an old one (replay) is recorded in the history and runs nothing, a missing variable is refused with the reason.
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

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const DAY_S = 86_400;

const entries = (): Array<{ replayed?: boolean; matchedCount?: number }> => {
  const history = runCli(['history', '--event', 'on.machine.thing', '--json']);
  expect(history.exitCode, history.stderr).toBe(0);
  return (JSON.parse(history.stdout) as { entries: Array<{ replayed?: boolean; matchedCount?: number }> }).entries;
};

describe('queue push --from-machine-log', () => {
  it('records a live entry once and drops the same proposal id the second time', () => {
    const env = { MACHINE_LOG_PROPOSAL_ID: 'prop-e2e-1', MACHINE_LOG_AT: String(nowSeconds()) };
    const first = runCli(['push', 'on.machine.thing', '{"n":1}', '--from-machine-log'], env);
    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stdout + first.stderr).toContain('queued');

    const second = runCli(['push', 'on.machine.thing', '{"n":1}', '--from-machine-log'], env);
    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stdout).toContain('duplicate');
    expect(entries()).toHaveLength(1);
  });

  it('records an old entry as replayed, says so, and a later copy is a duplicate', () => {
    const env = { MACHINE_LOG_PROPOSAL_ID: 'prop-e2e-2', MACHINE_LOG_AT: String(nowSeconds() - 8 * DAY_S) };
    const replay = runCli(['push', 'on.machine.thing', '{"n":2}', '--from-machine-log'], env);
    expect(replay.exitCode, replay.stderr).toBe(0);
    expect(replay.stdout).toContain('replayed');
    expect(replay.stderr).toContain('[info]');
    const [entry] = entries();
    expect(entry?.replayed).toBe(true);
    expect(entry?.matchedCount).toBe(0);

    const again = runCli(['push', 'on.machine.thing', '{"n":2}', '--from-machine-log'], env);
    expect(again.exitCode, again.stderr).toBe(0);
    expect(again.stdout).toContain('duplicate');
    expect(entries()).toHaveLength(1);
  });

  it('refuses a run outside machine distribute, naming the missing variable, and records nothing', () => {
    const missing = runCli(['push', 'on.machine.thing', '{}', '--from-machine-log']);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain('MACHINE_LOG_PROPOSAL_ID');
    expect(entries()).toHaveLength(0);
  });

  it('refuses --from-machine-log together with --origin-id', () => {
    const both = runCli(['push', 'on.machine.thing', '{}', '--from-machine-log', '--origin-id', 'x'], { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: String(nowSeconds()) });
    expect(both.exitCode).toBe(1);
    expect(both.stderr).toContain('--origin-id');
  });
});
