import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIsolatedCliEnv, type IsolatedCliEnv } from '../testing/isolatedCliEnv.js';
import { createCliRunner } from '../testing/runCli.js';
import { waitForPortFree } from '../testing/testWaitFor.js';

// `queue push --origin-id --replayed` (generic, push protocol 1.9.0) and the distribute PLUGIN (`queue plugin distribute apply push ...`, which calls it) through the bundled
// CLI and a real daemon, with a subscriber that leaves a mark when it runs: "no subscriber ran" can fail.
let iso: IsolatedCliEnv | undefined;
let marker = '';

afterEach(async () => {
  if (iso !== undefined) {
    runCli(['stop']);
    await waitForPortFree(iso.daemonPort);
    iso.cleanup();
    iso = undefined;
  }
});

const runCli = createCliRunner(() => (iso ??= createIsolatedCliEnv()).env);

/** Environment with a subscriber of `on.thing.happened` that appends a line to a marker file. */
function setupSubscriber(): void {
  iso ??= createIsolatedCliEnv();
  const work = join(iso.root, 'work');
  mkdirSync(work, { recursive: true });
  marker = join(work, 'ran.ndjson');
  // The guard of the subscribers refuses `node -e`: a script file
  writeFileSync(join(work, 'mark.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(marker)}, process.argv[2] + '\\n');\n`);
  const command = JSON.stringify(`"${process.execPath}" "${join(work, 'mark.cjs')}" {{ payload.n }}`);
  writeFileSync(join(iso.configDir, 'subscribers.yml'), ['subscribers:', '  on.thing.happened:', '    - type: cli', '      name: mark', `      command: ${command}`, '      retries: 0', ''].join('\n'));
}

const ran = (): string[] => (existsSync(marker) ? readFileSync(marker, 'utf8').split('\n').filter((line) => line !== '') : []);
const waitRan = async (count: number): Promise<void> => {
  const deadline = Date.now() + 20_000;
  while (ran().length < count) {
    if (Date.now() > deadline) {
      throw new Error(`the subscriber ran ${ran().length} time(s), expected ${count}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
const entries = (): Array<{ replayed?: boolean; matchedCount?: number }> => {
  const history = runCli(['history', '--event', 'on.thing.happened', '--json']);
  expect(history.exitCode, history.stderr).toBe(0);
  return (JSON.parse(history.stdout) as { entries: Array<{ replayed?: boolean; matchedCount?: number }> }).entries;
};

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const DAY_S = 86_400;
const apply = (n: number, ageSeconds: number, id: string, extra: string[] = []): ReturnType<typeof runCli> =>
  runCli(['plugin', 'distribute', 'apply', 'push', 'on.thing.happened', '--stdin', '--apply-schema', '1', ...extra], { MACHINE_LOG_PROPOSAL_ID: id, MACHINE_LOG_AT: String(nowSeconds() - ageSeconds) }, `{"n":${n}}`);

describe('queue push --origin-id --replayed (generic)', () => {
  it('a live push runs the subscriber; the same event replayed under another id records it and runs nothing', async () => {
    setupSubscriber();
    const live = runCli(['push', 'on.thing.happened', '{"n":1}', '--origin-id', 'o-live']);
    expect(live.exitCode, live.stderr).toBe(0);
    await waitRan(1);

    const replay = runCli(['push', 'on.thing.happened', '{"n":2}', '--origin-id', 'o-old', '--replayed']);
    expect(replay.exitCode, replay.stderr).toBe(0);
    expect(replay.stdout).toContain('replayed');
    // Let a wrongly dispatched subscriber show up before looking
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(ran()).toEqual(['1']);
    expect(entries().filter((entry) => entry.replayed === true)).toHaveLength(1);
  });

  it('a replayed record does not release a wait', () => {
    runCli(['push', 'on.thing.happened', '{"n":3}', '--origin-id', 'o-old-2', '--replayed']);
    const wait = runCli(['wait', 'on.thing.happened', '--since', '10m', '--timeout', '1s', '--name', 'test.replayed']);
    expect(wait.exitCode, wait.stdout + wait.stderr).toBe(2);
    // The same event pushed live releases it
    runCli(['push', 'on.thing.happened', '{"n":4}']);
    const released = runCli(['wait', 'on.thing.happened', '--since', '10m', '--timeout', '10s', '--name', 'test.live']);
    expect(released.exitCode, released.stdout + released.stderr).toBe(0);
  });

  it('--replayed without --origin-id is refused with the fix', () => {
    const result = runCli(['push', 'on.thing.happened', '{}', '--replayed']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('--origin-id');
  });
});

describe('queue plugin distribute apply push (the plugin that reads MACHINE_LOG_*)', () => {
  beforeEach(() => {
    iso ??= createIsolatedCliEnv();
    writeFileSync(join(iso.configDir, 'distribute.yml'), 'events:\n  - on.thing.happened\n');
  });

  it('a live entry runs the subscriber once; the same proposal id again is a duplicate', async () => {
    setupSubscriber();
    const first = apply(1, 30, 'prop-1');
    expect(first.exitCode, first.stderr).toBe(0);
    await waitRan(1);
    const again = apply(1, 30, 'prop-1');
    expect(again.exitCode, again.stderr).toBe(0);
    expect(again.stdout).toContain('duplicate');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(ran()).toEqual(['1']);
  });

  it('an old entry is recorded as replayed with a warning, and no subscriber runs; a later copy is a duplicate', async () => {
    setupSubscriber();
    const replay = apply(2, 7 * DAY_S, 'prop-2');
    expect(replay.exitCode, replay.stderr).toBe(0);
    expect(replay.stderr).toContain('[warn]');
    expect(replay.stderr).toContain('NO subscriber ran');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(ran()).toEqual([]);
    expect(entries()).toMatchObject([{ replayed: true, matchedCount: 0 }]);
    expect(apply(2, 7 * DAY_S, 'prop-2').stdout).toContain('duplicate');
  });

  // NET-6: what machine runs is short and quiet: no update notice (it would be the first stderr line machine keeps), no updater, a bounded time
  it('a replicated apply does not print or consume the update notice, and a cold (daemon start) and a warm call are bounded', () => {
    iso ??= createIsolatedCliEnv();
    const stateFile = join(iso.configDir, 'update-state.json');
    writeFileSync(stateFile, JSON.stringify({ status: 'success', targetVersion: '9.9.9', previousVersion: '9.9.8' }));
    // Each test has its own environment: the first call starts its daemon on demand (the SDK convention, a failure there would be a false divergence), bounded too
    const coldAt = Date.now();
    expect(apply(6, 30, 'prop-quiet-1').exitCode).toBe(0);
    expect(Date.now() - coldAt).toBeLessThan(10_000);
    const startedAt = Date.now();
    const warm = apply(7, 30, 'prop-quiet-2');
    const tookMs = Date.now() - startedAt;
    expect(warm.exitCode, warm.stderr).toBe(0);
    expect(warm.stderr).not.toContain('Updated to');
    expect(JSON.parse(readFileSync(stateFile, 'utf8')).noticeShown).toBeUndefined();
    expect(tookMs).toBeLessThan(5000);
    // An ordinary command still shows it, once
    expect(runCli(['status', '--json']).stderr).toContain('Updated to v9.9.9');
  });

  it('an empty or non-JSON body is refused with 10, the same verdict on every node, and nothing is recorded', () => {
    const run = (body: string): ReturnType<typeof runCli> => runCli(['plugin', 'distribute', 'apply', 'push', 'on.thing.happened', '--stdin', '--apply-schema', '1'], { MACHINE_LOG_PROPOSAL_ID: 'p-empty', MACHINE_LOG_AT: String(nowSeconds()) }, body);
    const empty = run('');
    expect(empty.exitCode).toBe(10);
    expect(empty.stderr).toContain('standard input is empty');
    expect(run('{oops').exitCode).toBe(10);
    expect(entries()).toHaveLength(0);
  });

  it('missed lists the replayed entry with its eventId, and queue status counts it', () => {
    expect(runCli(['plugin', 'distribute', 'missed']).stdout).toContain('no event was recorded as replayed');
    expect(JSON.parse(runCli(['status', '--json']).stdout).replayedCount).toBe(0);
    const replay = apply(5, 7 * DAY_S, 'prop-missed');
    expect(replay.exitCode, replay.stderr).toBe(0);
    const [entry] = entries().filter((e) => e.replayed === true) as Array<{ eventId: string }>;
    const missed = runCli(['plugin', 'distribute', 'missed']);
    expect(missed.exitCode, missed.stderr).toBe(0);
    expect(missed.stdout).toContain('on.thing.happened');
    expect(missed.stdout).toContain(entry!.eventId);
    expect(missed.stdout).toContain('queue replay <eventId>');
    expect(JSON.parse(runCli(['status', '--json']).stdout).replayedCount).toBe(1);
  });

  it('refuses, naming the cause, a missing variable, a far-future date, a missing or unknown apply schema; nothing is recorded', () => {
    const missing = runCli(['plugin', 'distribute', 'apply', 'push', 'on.thing.happened', '--stdin', '--apply-schema', '1'], {}, '{}');
    expect(missing.exitCode).toBe(10);
    expect(missing.stderr).toContain('MACHINE_LOG_PROPOSAL_ID');
    const future = apply(1, -DAY_S, 'prop-3');
    expect(future.exitCode).toBe(10);
    expect(future.stderr).toContain('MACHINE_LOG_AT');
    const noSchema = runCli(['plugin', 'distribute', 'apply', 'push', 'on.thing.happened', '--stdin'], { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: String(nowSeconds()) }, '{}');
    expect(noSchema.stderr).toContain('--apply-schema is missing');
    const unknown = runCli(['plugin', 'distribute', 'apply', 'push', 'on.thing.happened', '--stdin', '--apply-schema', '2'], { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: String(nowSeconds()) }, '{}');
    expect(unknown.exitCode).toBe(75);
    expect(unknown.stderr).toContain('queue cli update');
    expect(entries()).toHaveLength(0);
  });

  it('prints the manifest and the alias line, and lists itself under queue plugin', () => {
    expect(runCli(['plugin']).stdout).toContain('distribute');
    const manifest = runCli(['plugin', 'distribute', 'manifest']);
    expect(manifest.exitCode, manifest.stderr).toBe(0);
    expect(JSON.parse(manifest.stdout).entries[0].text).toBe('<@queue> apply push on.thing.happened --stdin --apply-schema 1 --cli-foreground');
    // The test bundle runs queue.cjs without bin/queue.js (the shim of an installed package): the alias has nothing to point at and says so
    const alias = runCli(['plugin', 'distribute', 'alias', '--machine', 'test-node']);
    expect(alias.exitCode).toBe(1);
    expect(alias.stderr).toContain('not an installed package');
  });

  it('an unknown plugin lists the available ones', () => {
    const result = runCli(['plugin', 'nope']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('distribute');
  });
});

describe('queue plugin remote (the plugin that knows machine batch-allow)', () => {
  it('is listed, prints the manifest, refuses a bad --when with the reason, and queue itself has no remote command', () => {
    expect(runCli(['plugin']).stdout).toContain('remote');
    const manifest = runCli(['plugin', 'remote', 'manifest', '--when', 'payload.taskId']);
    expect(manifest.exitCode, manifest.stderr).toBe(0);
    expect((JSON.parse(manifest.stdout) as { v: number }).v).toBe(1);
    const bad = runCli(['plugin', 'remote', 'manifest', '--when', 'taskId']);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain('--when needs a payload path');
    expect(runCli(['remote', 'manifest']).exitCode).toBe(1);
  });
});
