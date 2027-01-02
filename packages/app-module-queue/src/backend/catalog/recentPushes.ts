import { join } from 'node:path';
import { HistoryReader, isRecord, type HistoryEntry } from '@wadeck-app/queue-core';

// The real payloads of the latest pushes of an event, bounded for the dashboard: every cut is written in the text where it happens, never silent.

export const RECENT_PUSHES_SHOWN = 3;
export const MAX_STRING_CHARS = 500;
export const MAX_ARRAY_ITEMS = 10;
export const MAX_OBJECT_FIELDS = 30;
export const MAX_NESTING = 6;
/** Cap on one payload once its long values are cut (a payload of many short values can still be large). */
export const MAX_PAYLOAD_CHARS = 4000;

const WINDOW_MS = 24 * 3_600_000;

export interface RecentPushes {
  /** Markdown, never empty: how many pushes are shown out of how many, whether something was cut, or that there was none. */
  recentSummary: string;
  /** JSON text of the latest pushes, newest first (what a JsonViewer renders); empty when there was none. */
  recentText: string;
}

interface Bounded {
  value: unknown;
  truncated: boolean;
}

function boundValue(value: unknown, depth: number, cut: { done: boolean }): unknown {
  if (typeof value === 'string') {
    if (value.length <= MAX_STRING_CHARS) {
      return value;
    }
    cut.done = true;
    return `${value.slice(0, MAX_STRING_CHARS)}... [truncated: ${MAX_STRING_CHARS} of ${value.length} characters shown]`;
  }
  if (!Array.isArray(value) && !isRecord(value)) {
    return value;
  }
  if (depth >= MAX_NESTING) {
    cut.done = true;
    return `[truncated: nested deeper than ${MAX_NESTING} levels]`;
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => boundValue(item, depth + 1, cut));
    if (value.length > MAX_ARRAY_ITEMS) {
      cut.done = true;
      items.push(`[truncated: ${MAX_ARRAY_ITEMS} of ${value.length} items shown]`);
    }
    return items;
  }
  const entries = Object.entries(value);
  const fields: Array<[string, unknown]> = entries.slice(0, MAX_OBJECT_FIELDS).map(([key, field]) => [key, boundValue(field, depth + 1, cut)]);
  if (entries.length > MAX_OBJECT_FIELDS) {
    cut.done = true;
    fields.push(['[truncated]', `${MAX_OBJECT_FIELDS} of ${entries.length} fields shown`]);
  }
  return Object.fromEntries(fields);
}

function boundPayload(payload: unknown): Bounded {
  if (payload === undefined) {
    return { value: '(pushed without a payload)', truncated: false };
  }
  const cut = { done: false };
  const value = boundValue(payload, 0, cut);
  const text = JSON.stringify(value);
  if (text.length <= MAX_PAYLOAD_CHARS) {
    return { value, truncated: cut.done };
  }
  return {
    value: { '[truncated]': `first ${MAX_PAYLOAD_CHARS} of ${text.length} characters of the payload shown`, start: text.slice(0, MAX_PAYLOAD_CHARS) },
    truncated: true,
  };
}

/** What one event shows, from its pushes of the last 24 h (newest first) and its last push at all (null when none is known). */
export function recentPushesOf(pushes: readonly HistoryEntry[], lastSeenAt: string | null): RecentPushes {
  if (pushes.length === 0) {
    const last = lastSeenAt === null ? '' : ` The last push was at ${lastSeenAt}.`;
    return { recentSummary: `**No event in the last 24 h.**${last}`, recentText: '' };
  }
  let truncated = false;
  const shown = pushes.slice(0, RECENT_PUSHES_SHOWN).map((push) => {
    const bounded = boundPayload(push.payload);
    truncated ||= bounded.truncated;
    return { pushedAt: push.ts, eventId: push.eventId, payload: bounded.value };
  });
  const count = pushes.length > shown.length ? `latest ${shown.length} of ${pushes.length} pushes` : `${shown.length} push${shown.length === 1 ? '' : 'es'}`;
  const cutNote = truncated ? ' **Long values are cut**, see the `[truncated]` marks; whole payload: `GET /api/modules/queue/history/<eventId>`.' : '';
  return {
    recentSummary: `**Payloads sent** (${count} in the last 24 h, newest first).${cutNote}`,
    recentText: JSON.stringify(shown, null, 2),
  };
}

/**
 * The pushes of the last 24 h, newest first, by event name (only `event` when given), read in one pass over the history.
 * `warnings` names the history files with unreadable lines.
 */
export function readRecentPushes(configDir: string, nowMs: number, event?: string): { byEvent: Map<string, HistoryEntry[]>; warnings: string[] } {
  const reader = new HistoryReader(join(configDir, 'history'));
  const sinceMs = nowMs - WINDOW_MS;
  const entries = reader.readRecent(event === undefined ? { match: { key: '*', test: () => true }, sinceMs } : { event, sinceMs });
  const byEvent = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    // An orphan is the outcome of a delivery without its push: it has no payload and is not a push
    if (entry.orphan) {
      continue;
    }
    const known = byEvent.get(entry.event);
    if (known === undefined) {
      byEvent.set(entry.event, [entry]);
    } else {
      known.push(entry);
    }
  }
  return { byEvent, warnings: reader.malformedWarnings() };
}
