import { join } from 'node:path';
import { HistoryReader, DEFAULT_HISTORY_LIMIT } from '@wadeck-app/queue-core';
import type { HistoryEntry, HistoryFilter, HistoryPage } from '@wadeck-app/queue-core';

/**
 * Reads one page of event history (newest first), optionally filtered by event/subscriber/
 * status/since. Works even if the daemon is not running -- it reads history/*.ndjson directly.
 * Paginated by default (same limit/offset convention as `queue history`'s CLI flags and
 * flow-cli's history pagination) so a dashboard view never has to render the entire journal.
 *
 * Pagination via page/limit: if page is given, it is converted to offset = page * effectiveLimit
 * where effectiveLimit = limit or DEFAULT_HISTORY_LIMIT if absent. Offset (if given without page)
 * is used directly. Response always uses offset (no page field).
 */
export function listHistory(
  configDir: string,
  filter: HistoryFilter = {},
  pagination: { limit?: number; offset?: number; page?: number } = {},
): ApiHistoryPage {
  // Convert page to offset if page is provided
  let finalPagination = { limit: pagination.limit, offset: pagination.offset };
  if (pagination.page !== undefined) {
    const effectiveLimit = pagination.limit ?? DEFAULT_HISTORY_LIMIT;
    finalPagination.offset = pagination.page * effectiveLimit;
  }

  const reader = new HistoryReader(join(configDir, 'history'));
  const page = reader.readPage(filter, finalPagination);
  // The DSL cannot join a list: the page shows warningText in a badge, API clients read warnings
  return { ...page, entries: page.entries.map(withPayloadText), ...(page.warnings !== undefined && { warningText: page.warnings.join(' ') }) };
}

/** Cap on the payload text sent to the dashboard; the full payload stays available via GET /history/<eventId>. */
export const MAX_PAYLOAD_TEXT_CHARS = 20_000;

/** First app-core that matches `:name` route segments; before it GET /history/:eventId answers 404. */
const MIN_APP_CORE_FOR_ROUTE_PARAMS = '2026.10.17-023';

/**
 * `detailsText`: the facts the row expansion shows next to the payload (JSON text, see {@link detailsOf}); `expandable`: true when the row has a payload or details, which is what
 * the DataTable tests to offer the expand toggle.
 */
export type ApiHistoryEntry = Omit<HistoryEntry, 'payload'> & { payloadText?: string; detailsText?: string; expandable?: true };
export type ApiHistoryPage = Omit<HistoryPage, 'entries'> & {
  entries: ApiHistoryEntry[];
  /** `warnings` as one text, for the page's warning badge; absent with it. */
  warningText?: string;
};

/**
 * The DSL JsonViewer reads `String(row[field])` then JSON.parse, so it needs TEXT, not an object
 * (an object would render as "[object Object]"). The list carries ONLY this text (no `payload`
 * object next to it: two copies doubled the response size); the full payload stays on
 * GET /history/<eventId>. `payloadText` is absent -- not empty -- when no payload was recorded,
 * because the DataTable only shows the expand toggle for a truthy field.
 */
function withPayloadText(entry: HistoryEntry): ApiHistoryEntry {
  const { payload, ...base } = entry;
  const detailsText = detailsOf(entry);
  const rest = detailsText === undefined ? base : { ...base, detailsText };
  if (payload === undefined) {
    return detailsText === undefined ? rest : { ...rest, expandable: true };
  }
  const text = JSON.stringify(payload, null, 2);
  if (text.length <= MAX_PAYLOAD_TEXT_CHARS) {
    return { ...rest, payloadText: text, expandable: true };
  }
  const marker = `\n... truncated (${MAX_PAYLOAD_TEXT_CHARS} of ${text.length} characters shown). Full payload: GET /api/modules/queue/history/${entry.eventId} (needs app-core >= ${MIN_APP_CORE_FOR_ROUTE_PARAMS})`;
  return { ...rest, payloadText: text.slice(0, MAX_PAYLOAD_TEXT_CHARS) + marker, expandable: true };
}

/**
 * The facts of an entry that no column shows, as the JSON text a JsonViewer renders: who emitted it (causedBy), what it replays, why it has no payload (orphan) and the outcome of
 * each subscriber (what the Outcome filter filters on). Only facts of the entry, never the payload. Undefined when there is nothing to say.
 */
function detailsOf(entry: HistoryEntry): string | undefined {
  const details: Record<string, unknown> = {};
  if (entry.causedBy !== undefined) {
    details['causedBy'] = `emitted by ${entry.causedBy.subscriberId} of event ${entry.causedBy.eventId}`;
  }
  if (entry.replayOf !== undefined) {
    details['replayOf'] = `replay of event ${entry.replayOf}`;
  }
  if (entry.orphan) {
    details['orphan'] = 'no push record for this id, only the outcome of a delivery: it is a retry, or its push is older than the history retention. There is no payload, so it cannot be replayed from here.';
  }
  if (entry.subscribers.length > 0) {
    details['subscribers'] = entry.subscribers.map((outcome) => {
      if (outcome.status === 'filtered' && outcome.disabled === true) {
        return `${outcome.subscriberId}: skipped, subscriber disabled${outcome.disabledReason !== undefined ? ` (${outcome.disabledReason})` : ''}`;
      }
      const reason = outcome.status === 'filtered' && outcome.filter !== undefined ? ` (when: ${outcome.filter}${outcome.actual !== undefined ? `, actual: ${outcome.actual}` : ''})` : '';
      return `${outcome.subscriberId}: ${outcome.status}${reason}`;
    });
  }
  return Object.keys(details).length === 0 ? undefined : JSON.stringify(details, null, 2);
}

/** Looks up a single event by its eventId, e.g. to populate a replay confirmation dialog. */
export function getHistoryEntry(configDir: string, eventId: string): HistoryEntry | undefined {
  const reader = new HistoryReader(join(configDir, 'history'));
  return reader.findByEventId(eventId);
}
