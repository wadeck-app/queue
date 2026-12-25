import { describe, expect, it } from 'vitest';
import { readMachineLogContext, replayVerdict, type MachineLogContext } from './machineLogContext.js';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const DAY = 24 * 3600_000;
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  MACHINE_LOG_PROPOSAL_ID: '0b5c7d2e-1111-4222-8333-444455556666',
  MACHINE_LOG_AT: String(Math.floor(NOW / 1000)),
  ...extra,
});

describe('readMachineLogContext: what machine sets for an alias command of the replicated log', () => {
  it('reads the proposal id and the time (epoch seconds), and the optional fields when present', () => {
    const result = readMachineLogContext(env({ MACHINE_LOG_PROPOSER: 'uuid-p', MACHINE_LOG_SELF: 'uuid-s', MACHINE_LOG_INDEX: '12', MACHINE_LOG_CATCHUP: '1', MACHINE_LOG_ORIGIN: 'uuid-o' }));
    expect(result).toEqual({
      ok: true,
      context: { proposalId: '0b5c7d2e-1111-4222-8333-444455556666', atMs: Math.floor(NOW / 1000) * 1000, proposer: 'uuid-p', self: 'uuid-s', index: 12, catchup: true, origin: 'uuid-o' },
    });
  });

  it('MACHINE_LOG_CATCHUP 0 is false, absent is undefined (a hint only, never read as "live")', () => {
    expect((readMachineLogContext(env({ MACHINE_LOG_CATCHUP: '0' })) as { context: MachineLogContext }).context.catchup).toBe(false);
    expect((readMachineLogContext(env()) as { context: MachineLogContext }).context.catchup).toBeUndefined();
  });

  it('without MACHINE_LOG_PROPOSAL_ID it fails loudly and says where the command must run', () => {
    const result = readMachineLogContext({ MACHINE_LOG_AT: '1766620800' });
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('MACHINE_LOG_PROPOSAL_ID');
    expect((result as { message: string }).message).toContain('machine distribute');
  });

  it('without MACHINE_LOG_AT it fails loudly: the replay rule cannot be applied without the time of the entry', () => {
    const result = readMachineLogContext({ MACHINE_LOG_PROPOSAL_ID: 'p-1' });
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('MACHINE_LOG_AT');
  });

  it.each(['abc', '', '-5', '1.5', '99999999999999999999'])('a MACHINE_LOG_AT of %j is refused, never read as 0', (value) => {
    const result = readMachineLogContext(env({ MACHINE_LOG_AT: value }));
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('MACHINE_LOG_AT');
  });

  it('an unusable proposal id is refused with the reason the queue gives for an origin id', () => {
    const result = readMachineLogContext(env({ MACHINE_LOG_PROPOSAL_ID: 'x'.repeat(201) }));
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('MACHINE_LOG_PROPOSAL_ID');
  });

  it('a malformed optional number is refused, not ignored', () => {
    const result = readMachineLogContext(env({ MACHINE_LOG_INDEX: 'x' }));
    expect(result.ok).toBe(false);
    expect((result as { message: string }).message).toContain('MACHINE_LOG_INDEX');
  });
});

describe('replayVerdict: an entry older than the setting is a replay, whatever machine says', () => {
  const context = (ageMs: number, catchup?: boolean): MachineLogContext => ({ proposalId: 'p', atMs: NOW - ageMs, ...(catchup !== undefined && { catchup }) });

  it('younger than the limit is live', () => {
    expect(replayVerdict(context(6 * DAY), NOW, 7 * DAY)).toMatchObject({ replayed: false });
  });

  it('older than the limit is a replay', () => {
    expect(replayVerdict(context(8 * DAY), NOW, 7 * DAY)).toMatchObject({ replayed: true });
  });

  it('exactly the limit is still live (the dedupe set still remembers it)', () => {
    expect(replayVerdict(context(7 * DAY), NOW, 7 * DAY)).toMatchObject({ replayed: false });
  });

  it('the catch-up hint never decides: a catch-up entry of today is live, a non-catch-up old one is a replay', () => {
    expect(replayVerdict(context(1000, true), NOW, 7 * DAY).replayed).toBe(false);
    expect(replayVerdict(context(8 * DAY, false), NOW, 7 * DAY).replayed).toBe(true);
  });

  it('the audit line says the age, the limit and the hint', () => {
    const verdict = replayVerdict(context(8 * DAY, true), NOW, 7 * DAY);
    expect(verdict.audit).toContain('8d');
    expect(verdict.audit).toContain('7d');
    expect(verdict.audit).toContain('catch-up');
  });

  it('an entry dated in the future (clock skew) is live, never a replay', () => {
    expect(replayVerdict(context(-3600_000), NOW, 7 * DAY).replayed).toBe(false);
  });
});
