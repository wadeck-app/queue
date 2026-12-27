import { describe, it, expect, vi } from 'vitest';
import { findMatch, type HistoryEntry } from '@wadeck-app/queue-core';
import { eventWaitCommand, WAIT_EXIT, type EventWaitOptions, type EventWaitDeps } from './eventWaitCommand.js';

const T0 = Date.parse('2026-10-18T12:00:00.000Z');

function entry(overrides: Partial<HistoryEntry> & { payload?: unknown }, atMs: number): HistoryEntry {
  return { ts: new Date(atMs).toISOString(), eventId: `evt-${atMs}`, event: 'onStatusChange', subscribers: [], orphan: false, ...overrides };
}

interface Harness { deps: EventWaitDeps; out: string[]; err: string[]; readSinces: number[]; clock: { now: number } }

/** `visibleAt(callIndex)` returns the entries the history holds at that poll (0-based). */
function harness(visibleAt: (call: number) => HistoryEntry[]): Harness {
  const clock = { now: T0 };
  const out: string[] = [];
  const err: string[] = [];
  const readSinces: number[] = [];
  let call = 0;
  const deps: EventWaitDeps = {
    readEntries: (event, sinceMs) => { readSinces.push(sinceMs); return visibleAt(call++).filter((e) => e.event === event && Date.parse(e.ts) >= sinceMs); },
    now: () => clock.now,
    sleep: async (ms) => { clock.now += ms; },
    io: { stdout: { write: (s) => { out.push(s); } }, stderr: { write: (s) => { err.push(s); } } },
  };
  return { deps, out, err, readSinces, clock };
}

const base: EventWaitOptions = { targets: [{ event: 'onStatusChange', whens: [] }], mode: 'any', sinceMs: T0, timeoutMs: 60_000, pollMs: 500, json: false };

/** The same wait for the one event of the tests, with these filters. */
const whenTo = (...whens: string[]): Pick<EventWaitOptions, 'targets'> => ({ targets: [{ event: 'onStatusChange', whens }] });

describe('findMatch', () => {
  const payload = (taskId: string, newStatus: string) => ({ taskId, newStatus });

  it('returns the oldest entry that satisfies every --when (AND)', () => {
    const entries = [
      entry({ payload: payload('abc', 'in-progress') }, T0 + 2000),
      entry({ payload: payload('abc', 'done') }, T0 + 3000),
      entry({ payload: payload('abc', 'done') }, T0 + 4000),
    ];
    const match = findMatch(entries, ['payload.taskId=abc', 'payload.newStatus=done']);
    expect(match?.ts).toBe(new Date(T0 + 3000).toISOString());
  });

  it('does not match when one of the conditions fails', () => {
    expect(findMatch([entry({ payload: payload('abc', 'done') }, T0)], ['payload.taskId=abc', 'payload.newStatus=review'])).toBeNull();
  });

  it('without any --when, the first entry of the event matches', () => {
    expect(findMatch([entry({}, T0)], [])).not.toBeNull();
  });

  it('an entry with no recorded payload cannot satisfy a --when', () => {
    expect(findMatch([entry({}, T0)], ['payload.taskId=abc'])).toBeNull();
  });

  it('understands JSONPath filters ("$...") like the subscribers do', () => {
    const entries = [entry({ payload: payload('abc', 'done') }, T0)];
    expect(findMatch(entries, ['$.payload.newStatus'])).not.toBeNull();
    expect(findMatch(entries, ['$.payload.noSuchField'])).toBeNull();
  });
});

describe('eventWaitCommand', () => {
  it('answers at once when a matching event already happened since the given point', async () => {
    const h = harness(() => [entry({ payload: { taskId: 'abc' } }, T0 + 1000)]);
    const code = await eventWaitCommand({ ...base, ...whenTo('payload.taskId=abc') }, h.deps);
    expect(code).toBe(WAIT_EXIT.MATCHED);
    expect(h.readSinces).toHaveLength(1);
    expect(h.clock.now).toBe(T0);
    expect(h.out.join('')).toContain('onStatusChange');
  });

  it('ignores events older than --since', async () => {
    const h = harness(() => [entry({ payload: { taskId: 'abc' } }, T0 - 5000)]);
    const code = await eventWaitCommand({ ...base, ...whenTo('payload.taskId=abc'), timeoutMs: 2000 }, h.deps);
    expect(code).toBe(WAIT_EXIT.TIMEOUT);
  });

  it('keeps polling until the event shows up, then matches', async () => {
    const arrival = entry({ payload: { taskId: 'abc', newStatus: 'done' } }, T0 + 1200);
    const h = harness((call) => (call >= 3 ? [arrival] : []));
    const code = await eventWaitCommand({ ...base, ...whenTo('payload.newStatus=done') }, h.deps);
    expect(code).toBe(WAIT_EXIT.MATCHED);
    expect(h.readSinces.length).toBeGreaterThanOrEqual(4);
  });

  it('times out with its own exit code and names what it was waiting for', async () => {
    const h = harness(() => []);
    const code = await eventWaitCommand({ ...base, ...whenTo('payload.taskId=abc'), timeoutMs: 3000 }, h.deps);
    expect(code).toBe(WAIT_EXIT.TIMEOUT);
    expect(h.err.join('')).toContain('onStatusChange');
    expect(h.err.join('')).toContain('payload.taskId=abc');
    expect(h.clock.now - T0).toBeGreaterThanOrEqual(3000);
  });

  it('--json prints the matched entry on stdout', async () => {
    const h = harness(() => [entry({ payload: { taskId: 'abc' } }, T0 + 10)]);
    await eventWaitCommand({ ...base, json: true }, h.deps);
    const parsed = JSON.parse(h.out.join('')) as { matched: boolean; entry: HistoryEntry };
    expect(parsed.matched).toBe(true);
    expect(parsed.entry.payload).toEqual({ taskId: 'abc' });
  });

  it('--json also reports a timeout in a machine-readable way', async () => {
    const h = harness(() => []);
    const code = await eventWaitCommand({ ...base, json: true, timeoutMs: 1000 }, h.deps);
    expect(code).toBe(WAIT_EXIT.TIMEOUT);
    expect(JSON.parse(h.out.join(''))).toMatchObject({ matched: false, timedOut: true, event: 'onStatusChange' });
  });

  it('the human output carries the payload so an agent woken by the event can read it', async () => {
    const h = harness(() => [entry({ payload: { taskId: 'abc', newStatus: 'done' } }, T0 + 10)]);
    await eventWaitCommand(base, h.deps);
    expect(h.out.join('')).toContain('"newStatus":"done"');
  });
});

describe('eventWaitCommand beforeFirstWait hook (starts the relay only when there is something to wait for)', () => {
  it('is not called when the event is already recorded', async () => {
    const h = harness(() => [entry({}, T0 + 10)]);
    const beforeFirstWait = vi.fn(async () => undefined);
    await eventWaitCommand(base, { ...h.deps, beforeFirstWait });
    expect(beforeFirstWait).not.toHaveBeenCalled();
  });

  it('is called once, before the first sleep, when nothing matches yet', async () => {
    const arrival = entry({}, T0 + 1200);
    const h = harness((call) => (call >= 3 ? [arrival] : []));
    const order: string[] = [];
    const beforeFirstWait = vi.fn(async () => { order.push('hook'); });
    const sleep = h.deps.sleep;
    await eventWaitCommand(base, { ...h.deps, beforeFirstWait, sleep: async (ms) => { order.push('sleep'); await sleep(ms); } });
    expect(beforeFirstWait).toHaveBeenCalledTimes(1);
    expect(order[0]).toBe('hook');
  });
});

describe('eventWaitCommand declaration info (--json carries declared / suggestions, a timeout also lastSeenAt)', () => {
  const undeclared = { onStatusChange: { declared: false, suggestions: ['job.completed'] } };

  it('the matched --json result gains declared and suggestions', async () => {
    const h = harness(() => [entry({}, T0 + 10)]);
    await eventWaitCommand({ ...base, json: true }, { ...h.deps, declaration: undeclared });
    expect(JSON.parse(h.out.join(''))).toMatchObject({ matched: true, declared: false, suggestions: ['job.completed'] });
  });

  it('the timeout --json result gains declared, suggestions and lastSeenAt (null = never seen: a typo or a rename)', async () => {
    const h = harness(() => []);
    await eventWaitCommand({ ...base, json: true, timeoutMs: 1000 }, { ...h.deps, declaration: undeclared, lastSeenAt: () => null });
    const parsed = JSON.parse(h.out.join('')) as { lastSeenAt?: string | null };
    expect(parsed).toMatchObject({ matched: false, timedOut: true, declared: false, suggestions: ['job.completed'] });
    expect(parsed.lastSeenAt).toBeNull();
  });

  it('on timeout lastSeenAt is the ISO time the history reports, so a slow producer is distinguishable', async () => {
    const h = harness(() => []);
    await eventWaitCommand({ ...base, json: true, timeoutMs: 1000 }, { ...h.deps, declaration: { onStatusChange: { declared: true, suggestions: [] } }, lastSeenAt: () => '2026-10-18T11:59:00.000Z' });
    expect(JSON.parse(h.out.join(''))).toMatchObject({ declared: true, suggestions: [], lastSeenAt: '2026-10-18T11:59:00.000Z' });
  });

  it('a matched result does not carry lastSeenAt', async () => {
    const h = harness(() => [entry({}, T0 + 10)]);
    await eventWaitCommand({ ...base, json: true }, { ...h.deps, declaration: undeclared, lastSeenAt: () => null });
    expect(JSON.parse(h.out.join(''))).not.toHaveProperty('lastSeenAt');
  });

  it('without declaration info the result is unchanged', async () => {
    const h = harness(() => []);
    await eventWaitCommand({ ...base, json: true, timeoutMs: 1000 }, h.deps);
    const parsed = JSON.parse(h.out.join('')) as { declared?: boolean; lastSeenAt?: string | null };
    expect(parsed).not.toHaveProperty('declared');
    expect(parsed).not.toHaveProperty('lastSeenAt');
  });

  it('the human timeout message says when the name was last seen', async () => {
    const h = harness(() => []);
    await eventWaitCommand({ ...base, timeoutMs: 1000 }, { ...h.deps, declaration: undeclared, lastSeenAt: () => null });
    expect(h.err.join('')).toContain('never seen in the last 7 days');
  });
});

describe('eventWaitCommand: several events at once', () => {
  const two: EventWaitOptions = {
    ...base,
    targets: [
      { event: 'onTaskDone', whens: ['payload.taskId=abc'] },
      { event: 'onTaskFailed', whens: ['payload.taskId=abc'] },
    ],
  };
  const done = (atMs: number): HistoryEntry => entry({ event: 'onTaskDone', payload: { taskId: 'abc' } }, atMs);
  const failed = (atMs: number): HistoryEntry => entry({ event: 'onTaskFailed', payload: { taskId: 'abc' } }, atMs);

  it('any: ends at the first event that happens and says which wait it was', async () => {
    const h = harness((call) => (call >= 2 ? [failed(T0 + 800)] : []));
    const code = await eventWaitCommand(two, h.deps);
    expect(code).toBe(WAIT_EXIT.MATCHED);
    expect(h.out.join('')).toContain('onTaskFailed');
    expect(h.out.join('')).not.toContain('onTaskDone');
    expect(h.err.join('')).toContain('wait 2 of 2 matched: onTaskFailed where payload.taskId=abc');
  });

  it('any: when both already happened, the one that happened first wins', async () => {
    const h = harness(() => [failed(T0 + 900), done(T0 + 300)]);
    await eventWaitCommand({ ...two, json: true }, h.deps);
    expect(JSON.parse(h.out.join(''))).toMatchObject({ matched: true, target: 0, entry: { event: 'onTaskDone' } });
  });

  it('a filter of one wait does not apply to the other', async () => {
    const other = entry({ event: 'onTaskFailed', payload: { taskId: 'zzz' } }, T0 + 100);
    const h = harness(() => [other]);
    expect(await eventWaitCommand({ ...two, timeoutMs: 1000 }, h.deps)).toBe(WAIT_EXIT.TIMEOUT);
  });

  it('single wait: the json result does not carry a target (the shape agents already read)', async () => {
    const h = harness(() => [entry({}, T0 + 10)]);
    await eventWaitCommand({ ...base, json: true }, h.deps);
    expect(JSON.parse(h.out.join(''))).not.toHaveProperty('target');
  });

  it('all: keeps waiting while only one has happened, then returns both matches', async () => {
    const h = harness((call) => (call >= 3 ? [done(T0 + 200), failed(T0 + 1200)] : [done(T0 + 200)]));
    const code = await eventWaitCommand({ ...two, mode: 'all', json: true }, h.deps);
    expect(code).toBe(WAIT_EXIT.MATCHED);
    const parsed = JSON.parse(h.out.join('')) as { mode: string; entries: Array<{ target: number; entry: HistoryEntry }> };
    expect(parsed.mode).toBe('all');
    expect(parsed.entries.map((e) => [e.target, e.entry.event])).toEqual([[0, 'onTaskDone'], [1, 'onTaskFailed']]);
  });

  it('all: a match found on an early poll is kept even if the history no longer shows it later', async () => {
    const h = harness((call) => (call === 0 ? [done(T0 + 100)] : call >= 3 ? [failed(T0 + 1000)] : []));
    expect(await eventWaitCommand({ ...two, mode: 'all' }, h.deps)).toBe(WAIT_EXIT.MATCHED);
  });

  it('all: on a timeout, says how many waits were satisfied and which are still open', async () => {
    const h = harness(() => [done(T0 + 100)]);
    const code = await eventWaitCommand({ ...two, mode: 'all', timeoutMs: 1000 }, h.deps);
    expect(code).toBe(WAIT_EXIT.TIMEOUT);
    expect(h.err.join('')).toContain('1 of 2 waits were satisfied');
    expect(h.err.join('')).toContain('still waiting for: onTaskFailed where payload.taskId=abc');
  });

  it('a timeout with --json lists every wait and whether it matched, with lastSeenAt for the open ones', async () => {
    const h = harness(() => [done(T0 + 100)]);
    await eventWaitCommand({ ...two, mode: 'all', timeoutMs: 1000, json: true }, { ...h.deps, lastSeenAt: (event) => (event === 'onTaskFailed' ? null : '2026-10-18T11:00:00.000Z') });
    const parsed = JSON.parse(h.out.join('')) as { targets: Array<Record<string, unknown>> };
    expect(parsed).toMatchObject({ matched: false, timedOut: true, mode: 'all' });
    expect(parsed.targets).toEqual([
      { event: 'onTaskDone', whens: ['payload.taskId=abc'], matched: true },
      { event: 'onTaskFailed', whens: ['payload.taskId=abc'], matched: false, lastSeenAt: null },
    ]);
  });

  it('any: a timeout names every wait that stayed open and explains each name', async () => {
    const h = harness(() => []);
    await eventWaitCommand({ ...two, timeoutMs: 1000 }, { ...h.deps, lastSeenAt: () => null });
    const text = h.err.join('');
    expect(text).toContain('No onTaskDone where payload.taskId=abc and no onTaskFailed where payload.taskId=abc was recorded');
    expect(text).toContain('"onTaskDone" was never seen');
    expect(text).toContain('"onTaskFailed" was never seen');
  });
});

describe('eventWaitCommand: onMatched (what the waiters history records)', () => {
  it('any: reports the oldest entry that ended the wait, once', async () => {
    const h = harness(() => [entry({ event: 'onB' }, T0 + 3000), entry({ event: 'onA' }, T0 + 2000)]);
    const matched: HistoryEntry[] = [];
    const code = await eventWaitCommand({ ...base, targets: [{ event: 'onA', whens: [] }, { event: 'onB', whens: [] }] }, { ...h.deps, onMatched: (e) => { matched.push(e); } });
    expect(code).toBe(WAIT_EXIT.MATCHED);
    expect(matched.map((e) => e.event)).toEqual(['onA']);
  });

  it('all: reports the entry that completed the wait (the newest of the matches)', async () => {
    const h = harness(() => [entry({ event: 'onA' }, T0 + 2000), entry({ event: 'onB' }, T0 + 5000)]);
    const matched: HistoryEntry[] = [];
    await eventWaitCommand({ ...base, mode: 'all', targets: [{ event: 'onA', whens: [] }, { event: 'onB', whens: [] }] }, { ...h.deps, onMatched: (e) => { matched.push(e); } });
    expect(matched.map((e) => e.event)).toEqual(['onB']);
  });

  it('is not called on a timeout', async () => {
    const h = harness(() => []);
    const onMatched = vi.fn();
    expect(await eventWaitCommand({ ...base, timeoutMs: 1000 }, { ...h.deps, onMatched })).toBe(WAIT_EXIT.TIMEOUT);
    expect(onMatched).not.toHaveBeenCalled();
  });
});

describe('eventWaitCommand --after-id (a cursor for a poll loop)', () => {
  const e1 = entry({ eventId: 'id-1', payload: { n: 1 } }, T0 + 1000);
  const e2 = entry({ eventId: 'id-2', payload: { n: 2 } }, T0 + 2000);
  const e3 = entry({ eventId: 'id-3', payload: { n: 3 } }, T0 + 3000);
  const since = { ...base, sinceMs: T0 - 1000, timeoutMs: 1000 };

  it('the event of the cursor and the ones before it never match: the wait returns the next one', async () => {
    const h = harness(() => [e1, e2, e3]);
    expect(await eventWaitCommand({ ...since, afterId: 'id-1', json: true }, h.deps)).toBe(WAIT_EXIT.MATCHED);
    expect(JSON.parse(h.out.join('')).entry.eventId).toBe('id-2');
    expect(h.err).toEqual([]);
  });

  it('with the last event as cursor nothing matches, and it ends in a timeout', async () => {
    const h = harness(() => [e1, e2, e3]);
    expect(await eventWaitCommand({ ...since, afterId: 'id-3' }, h.deps)).toBe(WAIT_EXIT.TIMEOUT);
  });

  it('an event that arrives after the cursor ends the wait', async () => {
    const h = harness((call) => (call < 2 ? [e1, e2] : [e1, e2, e3]));
    expect(await eventWaitCommand({ ...since, afterId: 'id-2', timeoutMs: 60_000, json: true }, h.deps)).toBe(WAIT_EXIT.MATCHED);
    expect(JSON.parse(h.out.join('')).entry.eventId).toBe('id-3');
  });

  it('a cursor that is not in the window is said once and every event of the window counts (never a silent loss)', async () => {
    const h = harness(() => [e1, e2]);
    expect(await eventWaitCommand({ ...since, afterId: 'gone', json: true }, h.deps)).toBe(WAIT_EXIT.MATCHED);
    expect(JSON.parse(h.out.join('')).entry.eventId).toBe('id-1');
    expect(h.err.filter((l) => l.includes('--after-id gone was not found'))).toHaveLength(1);
    expect(h.err.join('')).toContain('Fix: widen --since');
  });

  it('the cursor can be an event of another target of the same wait', async () => {
    const other = entry({ eventId: 'id-b', event: 'onB' }, T0 + 2000);
    const mine = entry({ eventId: 'id-a', event: 'onA' }, T0 + 1000);
    const h = harness(() => [mine, other]);
    // onB is the cursor: onA (recorded before it) does not count either
    expect(await eventWaitCommand({ ...since, afterId: 'id-b', targets: [{ event: 'onA', whens: [] }, { event: 'onB', whens: [] }] }, h.deps)).toBe(WAIT_EXIT.TIMEOUT);
  });
});
