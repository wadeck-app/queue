import { describe, it, expect, vi, beforeEach } from 'vitest';

const { start, running } = vi.hoisted(() => ({ start: vi.fn(), running: vi.fn() }));
vi.mock('@wadeck-app/queue-sdk/start', () => ({ startDaemon: start, defaultStartDeps: () => ({}) }));
vi.mock('./client.js', () => ({ createQueueAppClient: () => ({ isRunning: running }) }));

import { ensureDaemonClient } from './ensure.js';
import { DaemonUnreachableError } from '../shared/errors.js';

beforeEach(() => {
  start.mockReset();
  running.mockReset();
  running.mockResolvedValue(false);
});

describe('ensureDaemonClient', () => {
  it('starts the stopped daemon once for actions arriving together', async () => {
    start.mockResolvedValue({ ok: true });
    await Promise.all([ensureDaemonClient('/cfg'), ensureDaemonClient('/cfg')]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith('/cfg', expect.anything());
  });

  it('does not start a daemon that runs', async () => {
    running.mockResolvedValue(true);
    await ensureDaemonClient('/cfg');
    expect(start).not.toHaveBeenCalled();
  });

  it('says why when the daemon cannot be started, and tries again on the next action', async () => {
    start.mockResolvedValue({ ok: false, kind: 'not-installed', reason: 'queue is not installed or not on PATH' });
    await expect(ensureDaemonClient('/cfg')).rejects.toThrow(DaemonUnreachableError);
    await expect(ensureDaemonClient('/cfg')).rejects.toThrow('was stopped and could not be started: queue is not installed or not on PATH');
    expect(start).toHaveBeenCalledTimes(2);
  });
});
