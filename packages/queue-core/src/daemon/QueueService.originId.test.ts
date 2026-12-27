import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createQueueService } from './QueueService.js';
import { HistoryReader } from '../storage-logs/HistoryReader.js';
import { OriginSeenStore, ORIGIN_SEEN_TTL_MS } from '../storage-queues/OriginSeenStore.js';

// Push protocol 1.8.0: the network delivers a relayed event at least once, the queue runs it once. The key is the origin id of the push.
let configDir: string;
let projectDir: string;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'queue-origin-config-'));
  projectDir = mkdtempSync(join(tmpdir(), 'queue-origin-project-'));
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const service = (): ReturnType<typeof createQueueService> => createQueueService(configDir);
const send = (svc: ReturnType<typeof createQueueService>, body: Record<string, unknown>): ReturnType<ReturnType<typeof createQueueService>['commands']['push']> =>
  svc.commands.push({ event: 'onThing', cwd: projectDir, payload: { n: 1 }, ...body } as never);
const recorded = (event = 'onThing'): number => new HistoryReader(join(configDir, 'history')).read({ event }).length;

describe('a push with an originId', () => {
  it('runs the first copy and echoes the id', async () => {
    const answer = await send(service(), { originId: 'o-1' });
    expect(answer).toMatchObject({ status: 'queued', originId: 'o-1' });
    expect(answer.duplicate).toBeUndefined();
    expect(answer.eventId).toBeDefined();
    expect(recorded()).toBe(1);
  });

  it('answers a second copy `duplicate` with the event id of the first run, and runs nothing', async () => {
    const svc = service();
    const first = await send(svc, { originId: 'o-1' });
    const second = await send(svc, { originId: 'o-1' });
    expect(second).toEqual({ status: 'queued', subscriberCount: 0, duplicate: true, originId: 'o-1', eventId: first.eventId });
    expect(recorded()).toBe(1);
  });

  it('still drops the copy after a restart of the daemon (a new service on the same folder)', async () => {
    const first = await send(service(), { originId: 'o-1' });
    const second = await send(service(), { originId: 'o-1' });
    expect(second.duplicate).toBe(true);
    expect(second.eventId).toBe(first.eventId);
    expect(recorded()).toBe(1);
  });

  it('runs once when ten copies arrive together', async () => {
    const svc = service();
    const answers = await Promise.all(Array.from({ length: 10 }, () => send(svc, { originId: 'o-race' })));
    expect(answers.filter((answer) => answer.duplicate !== true)).toHaveLength(1);
    expect(answers.filter((answer) => answer.duplicate === true)).toHaveLength(9);
    expect(recorded()).toBe(1);
  });

  it('runs each event once whatever the order and the repetitions of the copies', async () => {
    const svc = service();
    const arrivals = ['b', 'c', 'a', 'b', 'a', 'c', 'c', 'b', 'a', 'd', 'a'];
    const answers = [];
    for (const id of arrivals) {
      answers.push(await send(svc, { originId: `o-${id}`, payload: { id } }));
    }
    expect(answers.filter((answer) => answer.duplicate !== true)).toHaveLength(4);
    expect(recorded()).toBe(4);
    // The copies of the same event all point to the one run
    const ran = new Map<string, string>();
    answers.forEach((answer, index) => {
      const key = arrivals[index]!;
      if (answer.duplicate !== true) {
        ran.set(key, answer.eventId!);
      }
    });
    answers.forEach((answer, index) => expect(answer.eventId).toBe(ran.get(arrivals[index]!)));
  });

  it('runs two different ids, and an event pushed without an id is never dropped', async () => {
    const svc = service();
    await send(svc, { originId: 'o-1' });
    await send(svc, { originId: 'o-2' });
    await send(svc, {});
    await send(svc, {});
    expect(recorded()).toBe(4);
  });

  it('gives the id back when the push failed before anything was recorded, so the retry runs', async () => {
    writeFileSync(join(configDir, 'subscribers.yml'), 'subscribers: [this is not valid');
    const svc = service();
    const failed = await send(svc, { originId: 'o-retry' });
    expect(failed.status).toBe('aborted');
    rmSync(join(configDir, 'subscribers.yml'));
    const retry = await send(svc, { originId: 'o-retry' });
    expect(retry.status).toBe('queued');
    expect(retry.duplicate).toBeUndefined();
    expect(recorded()).toBe(1);
  });

  it.each([
    ['an empty id', '', "'originId'"],
    ['a number', 7, "'originId'"],
    ['an id with a control character', 'a\nb', 'control character'],
    ['an id over 200 characters', 'x'.repeat(201), 'limit is 200'],
  ])('is rejected with the reason for %s, and nothing is recorded or claimed', async (_name, originId, reason) => {
    const svc = service();
    const answer = await send(svc, { originId });
    expect(answer.status).toBe('rejected');
    expect(answer.reason).toContain(reason);
    expect(recorded()).toBe(0);
    expect(existsSync(join(configDir, 'origin-seen.ndjson'))).toBe(false);
  });

  it('is rejected on a before* event, which answers once and cannot be relayed', async () => {
    const answer = await send(service(), { event: 'beforeThing', originId: 'o-1' });
    expect(answer.status).toBe('rejected');
    expect(answer.reason).toContain('before*');
  });

  it('writes the id to origin-seen.ndjson once the event is recorded', async () => {
    const svc = service();
    await send(svc, { originId: 'o-meta' });
    const lines = readFileSync(join(configDir, 'origin-seen.ndjson'), 'utf-8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ id: 'o-meta' });
  });
});

describe('OriginSeenStore', () => {
  const file = (): string => join(configDir, 'origin-seen.ndjson');

  it('forgets an id after the ttl (7 days) and runs the copy again', () => {
    let now = 1_000_000;
    const store = new OriginSeenStore(file(), { now: () => now });
    expect(store.claim('o-1')).toEqual({ claimed: true });
    store.commit('o-1', 'e-1');
    now += ORIGIN_SEEN_TTL_MS - 1;
    expect(store.claim('o-1')).toEqual({ claimed: false, eventId: 'e-1' });
    now += 2;
    expect(store.claim('o-1')).toEqual({ claimed: true });
  });

  it('drops the expired ids at start and rewrites the file without them', () => {
    const now = 10 * ORIGIN_SEEN_TTL_MS;
    writeFileSync(file(), `${JSON.stringify({ id: 'old', ts: now - ORIGIN_SEEN_TTL_MS - 1, eventId: 'e-old' })}\n${JSON.stringify({ id: 'new', ts: now - 1000, eventId: 'e-new' })}\n`);
    const store = new OriginSeenStore(file(), { now: () => now });
    expect(store.size).toBe(1);
    expect(store.claim('old')).toEqual({ claimed: true });
    expect(store.claim('new')).toEqual({ claimed: false, eventId: 'e-new' });
    expect(readFileSync(file(), 'utf-8')).not.toContain('"old"');
  });

  it('survives a line cut short by a crash: that line is lost, the others and the next write are fine', () => {
    const now = 5_000_000;
    writeFileSync(file(), `${JSON.stringify({ id: 'kept', ts: now, eventId: 'e-1' })}\n{"id":"cut","ts":`);
    const store = new OriginSeenStore(file(), { now: () => now });
    expect(store.claim('kept').claimed).toBe(false);
    expect(store.claim('cut').claimed).toBe(true);
    store.commit('cut', 'e-2');
    appendFileSync(file(), '');
    expect(new OriginSeenStore(file(), { now: () => now }).claim('cut').claimed).toBe(false);
  });

  it('says it when the file cannot be written, and keeps the id for the life of the process', () => {
    const messages: string[] = [];
    const store = new OriginSeenStore(join(configDir, 'no-such-folder', 'origin-seen.ndjson'), { onDiagnostic: (d) => messages.push(d.message) });
    store.claim('o-1');
    store.commit('o-1', 'e-1');
    expect(messages[0]).toContain('could not be written');
    expect(store.claim('o-1').claimed).toBe(false);
  });
});
