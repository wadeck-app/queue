import { describe, it, expect } from 'vitest';
import { DEFAULT_DAEMON_START_TIMEOUT_MS, InvalidStartTimeoutEnvError, QUEUE_DAEMON_START_TIMEOUT_ENV, resolveDaemonStartTimeoutMs } from './daemonStartTimeout.js';

describe('resolveDaemonStartTimeoutMs', () => {
  it('is 5000 ms when the variable is not set', () => {
    expect(resolveDaemonStartTimeoutMs({})).toBe(DEFAULT_DAEMON_START_TIMEOUT_MS);
    expect(DEFAULT_DAEMON_START_TIMEOUT_MS).toBe(5000);
  });

  it('reads an integer number of milliseconds', () => {
    expect(resolveDaemonStartTimeoutMs({ [QUEUE_DAEMON_START_TIMEOUT_ENV]: '60000' })).toBe(60_000);
  });

  it.each(['', 'abc', '12.5', '-1', '999', '600001'])('refuses %j with the fix', (value) => {
    expect(() => resolveDaemonStartTimeoutMs({ [QUEUE_DAEMON_START_TIMEOUT_ENV]: value })).toThrow(InvalidStartTimeoutEnvError);
    expect(() => resolveDaemonStartTimeoutMs({ [QUEUE_DAEMON_START_TIMEOUT_ENV]: value })).toThrow(/Fix: set QUEUE_DAEMON_START_TIMEOUT_MS/);
  });
});
