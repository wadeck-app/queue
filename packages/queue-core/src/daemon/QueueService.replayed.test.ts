import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createQueueService } from './QueueService.js';
import { HistoryReader } from '../storage/logs/HistoryReader.js';
import { Wal } from '../storage/queues/Wal.js';
import { waitFor } from '../operations/waitFor.testUtil.js';
import { asRecord } from '../util/isRecord.js';

// Push protocol 1.9.0: a REPLAYED push (an old event seen again, e.g. by a node that did not see it live) updates the state (history, dedupe) and runs no subscriber.
let configDir: string;
let projectDir: string;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'queue-replayed-config-'));
  projectDir = mkdtempSync(join(tmpdir(), 'queue-replayed-project-'));
  writeFileSync(join(configDir, 'subscribers.yml'), 'subscribers:\n  onThing:\n    - { type: cli, name: fine, command: echo hi }\n');
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const send = (svc: ReturnType<typeof createQueueService>, body: Record<string, unknown>): ReturnType<ReturnType<typeof createQueueService>['commands']['push']> =>
  svc.commands.push({ event: 'onThing', cwd: projectDir, payload: { n: 1 }, ...body } as never);
const walEntries = (): number => new Wal(join(configDir, 'wal.ndjson')).readAll().length;
const history = (): ReturnType<HistoryReader['read']> => new HistoryReader(join(configDir, 'history')).read({ event: 'onThing' });

describe('a push with replayed: true', () => {
  it('a live push of the same event does reach the subscriber (the control of this file)', async () => {
    const answer = await send(createQueueService(configDir), { originId: 'o-live' });
    expect(answer).toMatchObject({ status: 'queued', subscriberCount: 1 });
    expect(answer.replayed).toBeUndefined();
    // The delivery runs in the background: wait until it is over so the folder can be removed
    await waitFor('the live delivery is acknowledged', () => new Wal(join(configDir, 'wal.ndjson')).readAll().every((entry) => entry.status !== 'pending'));
  });

  it('records the event in the history, dispatches nothing, and says it was replayed', async () => {
    const svc = createQueueService(configDir);
    const answer = await send(svc, { originId: 'o-old', replayed: true });
    expect(answer).toMatchObject({ status: 'queued', subscriberCount: 0, replayed: true, originId: 'o-old' });
    expect(answer.eventId).toBeDefined();
    expect(walEntries()).toBe(0);
    const [entry] = history();
    expect(entry).toMatchObject({ eventId: answer.eventId, matchedCount: 0 });
    expect(asRecord(entry)['replayed']).toBe(true);
  });

  it('claims the origin id: the same entry applied again is a duplicate, live or replayed', async () => {
    const svc = createQueueService(configDir);
    const first = await send(svc, { originId: 'o-old', replayed: true });
    const again = await send(svc, { originId: 'o-old' });
    expect(again).toMatchObject({ status: 'queued', duplicate: true, originId: 'o-old', eventId: first.eventId });
    expect(walEntries()).toBe(0);
  });

  it('is refused without an originId: a replay with no dedupe key would re-run on every catch-up', async () => {
    const answer = await send(createQueueService(configDir), { replayed: true });
    expect(answer.status).toBe('rejected');
    expect(answer.reason).toContain('originId');
    expect(history()).toHaveLength(0);
  });

  it('is refused for a before* event (it answers synchronously, a replay has no caller to answer)', async () => {
    const answer = await send(createQueueService(configDir), { event: 'beforeThing', originId: 'o-b', replayed: true });
    expect(answer.status).toBe('rejected');
  });

  it('a value that is not true is refused, never read as false', async () => {
    const answer = await send(createQueueService(configDir), { originId: 'o-x', replayed: 'yes' });
    expect(answer.status).toBe('rejected');
    expect(answer.reason).toContain('replayed');
  });
});
