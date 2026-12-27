import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createQueueService } from '../daemon/QueueService.js';
import { listReplayedEntries, REPLAYED_LOOKBACK_MS } from './operations.js';

let configDir: string;
beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'queue-replayed-list-'));
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('listReplayedEntries', () => {
  it('is empty without a history', () => expect(listReplayedEntries(configDir, Date.now() - REPLAYED_LOOKBACK_MS)).toEqual([]));

  it('lists only the entries recorded as replayed, not the live ones', async () => {
    const svc = createQueueService(configDir);
    // No subscriber is configured: a live push is recorded too, which is what must be left out
    await svc.commands.push({ event: 'onThing', cwd: configDir, payload: { n: 1 }, originId: 'o-live' } as never);
    const old = await svc.commands.push({ event: 'onThing', cwd: configDir, payload: { n: 2 }, originId: 'o-old', replayed: true } as never);
    const listed = listReplayedEntries(configDir, Date.now() - REPLAYED_LOOKBACK_MS);
    expect(listed.map((entry) => entry.eventId)).toEqual([old.eventId]);
    expect(listed[0]).toMatchObject({ event: 'onThing', replayed: true });
  });

  it('leaves out an entry older than the look-back', async () => {
    await createQueueService(configDir).commands.push({ event: 'onThing', cwd: configDir, payload: {}, originId: 'o', replayed: true } as never);
    expect(listReplayedEntries(configDir, Date.now() + 60_000)).toEqual([]);
  });
});
