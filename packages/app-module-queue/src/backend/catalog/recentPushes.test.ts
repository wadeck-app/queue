import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeSourceDeclaration } from '@wadeck-app/queue-core';
import { getEvents, getEventPage } from './events.js';
import { MAX_STRING_CHARS } from './recentPushes.js';
import { makeTempDir, removeTempDir, writeHistoryDay } from '../shared/tempDir.testUtil.js';

const NOW = Date.parse('2026-10-24T12:00:00.000Z');
const HOUR = 3_600_000;

let configDir: string;

beforeEach(() => {
  configDir = makeTempDir('app-module-recent-');
  writeSourceDeclaration(configDir, { source: 'flow', events: [{ name: 'job.done', description: 'job.done { jobId }' }] as never }, new Date(NOW - HOUR));
});

afterEach(() => {
  removeTempDir(configDir);
});

/** One history file per day, as the daemon writes them. */
function push(pushes: Array<[number, unknown]>): void {
  const days = new Map<string, object[]>();
  for (const [atMs, payload] of pushes) {
    const ts = new Date(atMs).toISOString();
    const day = days.get(ts.slice(0, 10)) ?? [];
    day.push({ ts, type: 'trigger', eventId: `e${atMs}`, event: 'job.done', payload, matchedCount: 0, totalCount: 0 });
    days.set(ts.slice(0, 10), day);
  }
  for (const [day, records] of days) {
    writeHistoryDay(configDir, day, records);
  }
}

const row = () => getEvents(configDir, {}, NOW).events[0]!;
const shown = (): Array<{ pushedAt: string; payload: unknown }> => JSON.parse(row().recentText) as Array<{ pushedAt: string; payload: unknown }>;

describe('latest payloads of an event', () => {
  it('shows the values sent, newest first, three of them, with their time', () => {
    push([1, 2, 3, 4].map((n): [number, unknown] => [NOW - (5 - n) * 60_000, { jobId: `run-${n}` }]));
    expect(shown().map((entry) => entry.payload)).toEqual([{ jobId: 'run-4' }, { jobId: 'run-3' }, { jobId: 'run-2' }]);
    expect(shown()[0]!.pushedAt).toBe(new Date(NOW - 60_000).toISOString());
    expect(row().recentSummary).toContain('latest 3 of 4 pushes');
    expect(row().recentSummary).not.toContain('cut');
    expect(row().declaredText).toContain('job.done { jobId }');
    expect(getEventPage(configDir, 'job.done', NOW).recentText).toBe(row().recentText);
  });

  it('says there is no event in the last 24 h, with the last push when one is known', () => {
    expect(row()).toMatchObject({ recentSummary: '**No event in the last 24 h.**', recentText: '' });
    push([[NOW - 30 * HOUR, { jobId: 'old' }]]);
    expect(row().recentSummary).toBe(`**No event in the last 24 h.** The last push was at ${new Date(NOW - 30 * HOUR).toISOString()}.`);
    expect(row().recentText).toBe('');
  });

  it('cuts long values and says so, in the text and in the summary', () => {
    push([[NOW - HOUR, { text: 'x'.repeat(MAX_STRING_CHARS + 100), list: Array.from({ length: 25 }, (_, i) => i) }]]);
    expect(row().recentText).toContain(`[truncated: ${MAX_STRING_CHARS} of ${MAX_STRING_CHARS + 100} characters shown]`);
    expect(row().recentText).toContain('[truncated: 10 of 25 items shown]');
    expect(row().recentSummary).toContain('Long values are cut');
  });

  it('caps a payload made of many short values', () => {
    push([[NOW - HOUR, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`field${i}`, 'y'.repeat(400)]))]]);
    expect(row().recentText).toContain('characters of the payload shown');
    expect(row().recentText.length).toBeLessThan(6000);
  });
});
