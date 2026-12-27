import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveMachineLogPush } from './machineLogPush.js';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const DAY = 86_400_000;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-mlpush-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const env = (ageMs: number, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ MACHINE_LOG_PROPOSAL_ID: 'prop-1', MACHINE_LOG_AT: String(Math.floor((NOW - ageMs) / 1000)), ...extra });

describe('resolveMachineLogPush: how `queue push --from-machine-log` pushes', () => {
  it('a live entry: the proposal id is the originId, not replayed', () => {
    const result = resolveMachineLogPush(env(60_000), dir, NOW);
    expect(result).toMatchObject({ ok: true, originId: 'prop-1', replayed: false });
  });

  it('an entry older than the default limit (6 d) is replayed, with its audit line', () => {
    const result = resolveMachineLogPush(env(7 * DAY, { MACHINE_LOG_CATCHUP: '1' }), dir, NOW);
    expect(result).toMatchObject({ ok: true, originId: 'prop-1', replayed: true });
    expect((result as { audit: string }).audit).toContain('replay');
  });

  it('the limit of distribute.yml applies', () => {
    writeFileSync(join(dir, 'distribute.yml'), 'replayMaxAge: 1d\n');
    expect(resolveMachineLogPush(env(2 * DAY), dir, NOW)).toMatchObject({ ok: true, replayed: true });
    expect(resolveMachineLogPush(env(DAY / 2), dir, NOW)).toMatchObject({ ok: true, replayed: false });
  });

  it('an entry dated far in the future is refused, naming the variable', () => {
    const result = resolveMachineLogPush(env(-3600_000), dir, NOW);
    expect(result).toMatchObject({ ok: false });
    expect((result as { message: string }).message).toContain('MACHINE_LOG_AT');
  });

  it('a missing variable is a failure with the message to print', () => {
    const result = resolveMachineLogPush({}, dir, NOW);
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('MACHINE_LOG_PROPOSAL_ID');
  });

  it('a wrong distribute.yml is a failure that names the file, never a silent default', () => {
    writeFileSync(join(dir, 'distribute.yml'), 'replayMaxAge: forever\n');
    const result = resolveMachineLogPush(env(60_000), dir, NOW);
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('distribute.yml');
  });
});
