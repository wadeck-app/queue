import { Ajv } from 'ajv';
import { getErrorMessage, getEventDetail, reservedEventProblem, listEvents, listEventDetails, nearestEventNames, type CatalogEntry, type EventDetail, type EventListing, type PushResponse } from '@wadeck-app/queue-core';
import { InvalidPayloadError, InvalidQueryError, ReservedEventError, SchemaUnusableError, TestPayloadNotFoundError } from '../shared/errors.js';
import { pushEvent } from '../pending/push.js';
import { readRecentPushes, recentPushesOf, type RecentPushes } from './recentPushes.js';
import { validateSingleString, type QueryParams } from '../history/historyQuery.js';

export type EventStatus = 'declared' | 'undeclared';

export interface EventRow extends CatalogEntry, RecentPushes {
  status: EventStatus;
  /** True when the row can be pushed as a test: declared, with an example payload. */
  canPushTest: boolean;
  /** The first sentence of the description, plain text: what fits a table cell (the whole description is `description`, Markdown). */
  descriptionExcerpt: string;
  /** When it was last pushed, ISO to the minute and UTC ("2026-10-24T11:55Z"), "-" when not seen within the observed window. */
  lastSeenText: string;
  /** Source, last seen, flags, schema, example, filterable paths and a wait command, pretty-printed: what the expanded row shows under the description. */
  detailsText: string;
  /** Markdown: the declared description under its own title, empty when nothing is declared. */
  declaredText: string;
}

export interface EventsResponse extends Omit<EventListing, 'events'> {
  events: EventRow[];
  /** The declared sources as { value, label } for the source select; whatever the filters. */
  sourceOptions: Array<{ value: string; label: string }>;
  /** One line per unreadable declaration file (file name and what is wrong), empty when all are readable: it drives the warning badge. */
  problemsText: string;
}

/** A parameter that was given and not empty (the page sends it empty when a control is cleared), once. */
function optionalString(query: QueryParams, name: string): string | undefined {
  const raw = query[name];
  if (raw === undefined) {
    return undefined;
  }
  const value = validateSingleString(raw, name);
  return value === '' ? undefined : value;
}

function optionalBoolean(query: QueryParams, name: string): boolean | undefined {
  const value = optionalString(query, name);
  if (value === undefined) {
    return undefined;
  }
  if (value !== 'true' && value !== 'false') {
    throw new InvalidQueryError(`${name} must be true or false, got: "${value}"`);
  }
  return value === 'true';
}

function parseStatus(query: QueryParams): EventStatus | undefined {
  const value = optionalString(query, 'status');
  if (value === undefined) {
    return undefined;
  }
  if (value !== 'declared' && value !== 'undeclared') {
    throw new InvalidQueryError(`status must be declared or undeclared, got: "${value}"`);
  }
  return value;
}

const EXCERPT_LENGTH = 110;

/** The runnable wait command (no --when, whose value is a placeholder) and the sentence that explains how to filter. */
export function waitPartsOf(example: string): { waitCommand: string; waitHint: string } {
  const match = / --when "([^"]*)"/.exec(example);
  if (match === null) {
    return { waitCommand: example, waitHint: '' };
  }
  return {
    waitCommand: example.replace(match[0], ''),
    waitHint: `Runs as is for any push of this event. To wait for one value, add \`--when "${match[1]}"\` and replace the placeholder.`,
  };
}

/** The one line of a description that fits a table cell: its first sentence, as plain text, cut at 110 characters. */
export function excerptOf(description: string | undefined): string {
  const firstLine = (description ?? '').split('\n').map((line) => line.trim()).find((line) => line !== '') ?? '';
  const plain = firstLine
    .replace(/^(#+|>|[-*])\s+/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1');
  const end = /[.!?](\s|$)/.exec(plain);
  const sentence = end === null ? plain : plain.slice(0, end.index + 1);
  return sentence.length > EXCERPT_LENGTH ? `${sentence.slice(0, EXCERPT_LENGTH - 3).trimEnd()}...` : sentence;
}

function lastSeenTextOf(lastSeenAt: string | null): string {
  return lastSeenAt === null ? '-' : `${new Date(lastSeenAt).toISOString().slice(0, 16)}Z`;
}

function detailsTextOf(entry: CatalogEntry, detail: EventDetail | undefined): string {
  return JSON.stringify(
    {
      source: entry.source,
      lastSeenAt: entry.lastSeenAt,
      terminal: entry.terminal,
      outcome: entry.outcome,
      correlationKey: entry.correlationKey,
      schema: detail?.schema,
      example: detail?.example,
      filterable: detail?.filterable,
      waitExample: detail?.waitExample,
    },
    null,
    2,
  );
}

/** The event catalog joined with the history, filtered, one row per event ready for a DataTable. `nowMs` is for tests. */
export function getEvents(configDir: string, query: QueryParams, nowMs: number = Date.now()): EventsResponse {
  const source = optionalString(query, 'source');
  const prefix = optionalString(query, 'prefix');
  const match = optionalString(query, 'match');
  const declaredOnly = optionalBoolean(query, 'declaredOnly');
  const terminal = optionalBoolean(query, 'terminal');
  const status = parseStatus(query);
  const text = optionalString(query, 'q')?.toLowerCase();

  // One pass over the catalog and the history for the whole page: the detail of each row comes with the listing
  const { listing, details } = listEventDetails(configDir, {
    nowMs,
    ...(source !== undefined && { source }),
    ...(prefix !== undefined && { prefix }),
    ...(match !== undefined && { match }),
    ...(declaredOnly !== undefined && { declaredOnly }),
    ...(terminal !== undefined && { terminal }),
  });

  const recent = readRecentPushes(configDir, nowMs);

  const rows: EventRow[] = [];
  for (const [index, entry] of listing.events.entries()) {
    const rowStatus: EventStatus = entry.declared ? 'declared' : 'undeclared';
    if (status !== undefined && status !== rowStatus) {
      continue;
    }
    if (text !== undefined && !entry.name.toLowerCase().includes(text) && !(entry.description ?? '').toLowerCase().includes(text)) {
      continue;
    }
    const detail: EventDetail | undefined = details[index];
    rows.push({
      ...entry,
      status: rowStatus,
      descriptionExcerpt: excerptOf(entry.description),
      lastSeenText: lastSeenTextOf(entry.lastSeenAt),
      canPushTest: entry.declared && detail?.example !== undefined && reservedPushProblem(entry.name) === undefined,
      detailsText: detailsTextOf(entry, detail),
      ...recentPushesOf(recent.byEvent.get(entry.name) ?? [], entry.lastSeenAt),
      declaredText: entry.description ? `**Declared format**\n\n${entry.description}` : '',
    });
  }

  return {
    events: rows,
    total: rows.length,
    sources: listing.sources,
    sourceOptions: listing.sources.map((summary) => ({ value: summary.source, label: summary.source })),
    problems: listing.problems,
    problemsText: [...listing.problems.map((problem) => `${problem.file}: ${problem.message}`), ...recent.warnings].join(' | '),
  };
}

/**
 * Why an event cannot be pushed as a test from the dashboard, undefined when it can: the `queue.` namespace is the daemon's own (a push of it is refused), so the
 * page shows no push button for those events and says why. The decision is the shared one (reservedEventProblem); only the wording is the dashboard's.
 */
export function reservedPushProblem(name: string): string | undefined {
  if (reservedEventProblem(name, 'a test push') === undefined) {
    return undefined;
  }
  return `${name} is emitted by the queue daemon itself, so it cannot be pushed as a test: the 'queue.' namespace is reserved and a push of it is refused. To see one, let a delivery fail or clear the dead-letter queue, then open its history; to try a subscriber on it, push an event of your own name that carries the same fields.`;
}

export interface PayloadValidation {
  valid: boolean;
  /** One entry per problem: { path: "payload.attempts", message: "must be number" }; the JSON parser message (empty path) when the text is not JSON. */
  errors: Array<{ path: string; message: string }>;
  /** The one-line verdict the page shows. (Not called "message": the notifier of the shell turns a `message` of a response into a green toast.) */
  verdict: string;
}

/** The declared event or the error a test push and a validation both start with. */
function declaredDetailOrThrow(configDir: string, name: string, purpose: string): NonNullable<ReturnType<typeof getEventDetail>> {
  const detail = getEventDetail(configDir, name);
  if (detail === undefined || !detail.entry.declared) {
    const declared = listEvents(configDir, { declaredOnly: true }).events.map((entry) => entry.name);
    const near = nearestEventNames(name, declared);
    throw new TestPayloadNotFoundError(
      `${name} is not declared by any program, so it has no ${purpose}${near.length > 0 ? ` (did you mean ${near.join(', ')}?)` : ''}: ` +
        'the program that pushes it declares its events with queue.registerEvents (@wadeck-app/queue-sdk) or `queue events register`, or push it by hand with `queue push`',
    );
  }
  return detail;
}

/** What the validator says about a schema it refuses, without its prefix and internal paths ("schema is invalid: data/type must be ..." becomes "type must be ..."). */
function schemaProblemOf(err: unknown): string {
  return getErrorMessage(err).replace(/^schema is invalid:\s*/i, '').replace(/\bdata\//g, '').split('\n')[0]!.slice(0, 200);
}

function problemsOf(name: string, schema: Record<string, unknown>, payload: unknown): Array<{ path: string; message: string }> {
  let validate: ReturnType<Ajv['compile']>;
  try {
    // strict: false, the schemas come from programs and may carry keywords this validator does not know
    validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  } catch (err) {
    throw new SchemaUnusableError(
      `The schema declared by ${name} cannot be used to check a payload (${schemaProblemOf(err)}). ` +
        'Fix: correct the "schema" in the declaration of the event (queue.registerEvents in @wadeck-app/queue-sdk, or the file given to `queue events register`) so that it is a valid JSON Schema.',
    );
  }
  if (validate(payload)) {
    return [];
  }
  return (validate.errors ?? []).map((issue) => {
    const where = issue.instancePath === '' ? 'payload' : `payload${issue.instancePath.split('/').slice(1).map((part) => `.${part}`).join('')}`;
    return { path: where, message: issue.message ?? 'is invalid' };
  });
}

/** Checks the text of an edited example payload: valid JSON first, then the schema the event declares (when it declares one). */
export function validateEventPayload(configDir: string, name: string, payloadText: string): PayloadValidation {
  const detail = declaredDetailOrThrow(configDir, name, 'schema to validate against');
  let payload: unknown;
  try {
    payload = JSON.parse(payloadText);
  } catch (err) {
    return { valid: false, errors: [{ path: '', message: `The text is not valid JSON: ${getErrorMessage(err)}` }], verdict: 'Not valid JSON' };
  }
  if (detail.schema === undefined) {
    return { valid: true, errors: [], verdict: `Valid JSON; ${name} declares no schema, so nothing else was checked` };
  }
  const errors = problemsOf(name, detail.schema, payload);
  return errors.length === 0
    ? { valid: true, errors: [], verdict: 'The payload matches the schema' }
    : { valid: false, errors, verdict: `${errors.length} problem${errors.length === 1 ? '' : 's'} against the schema` };
}

/** The options argument of pushEvent, only when there is something in it (the daemon-side default is the dashboard's working directory). */
function pushOptions(opts: { cwd?: string }): [] | [{ cwd: string }] {
  return opts.cwd === undefined ? [] : [{ cwd: opts.cwd }];
}

/**
 * Pushes the declared example payload of an event through the daemon (or, with `payloadText`, the edited one, validated here again:
 * the page is not trusted): it runs the real subscribers of that event.
 */
export async function pushTestEvent(configDir: string, name: string, payloadText?: string, opts: { cwd?: string } = {}): Promise<PushResponse> {
  // Before anything else: the daemon would refuse it anyway, this says why in the dashboard's own words and never reaches the daemon
  const reserved = reservedPushProblem(name);
  if (reserved !== undefined) {
    throw new ReservedEventError(reserved);
  }
  if (payloadText !== undefined) {
    const verdict = validateEventPayload(configDir, name, payloadText);
    if (!verdict.valid) {
      throw new InvalidPayloadError(`The payload was not pushed: ${verdict.errors.map((problem) => (problem.path === '' ? problem.message : `${problem.path}: ${problem.message}`)).join('; ')}`);
    }
    const parsed: unknown = JSON.parse(payloadText);
    return pushEvent(configDir, name, parsed, ...pushOptions(opts));
  }
  const detail = declaredDetailOrThrow(configDir, name, 'example payload to push');
  if (detail.example === undefined) {
    throw new TestPayloadNotFoundError(
      `${name} declares no example payload: add an "example" to its declaration (queue.registerEvents in @wadeck-app/queue-sdk, or the file given to \`queue events register\`), or push it by hand with \`queue push ${name} '<json>'\``,
    );
  }
  return pushEvent(configDir, name, detail.example, ...pushOptions(opts));
}

export interface EventPageResponse extends RecentPushes {
  found: boolean;
  /** Why nothing is shown (unknown name, no name), with the closest declared names; empty when found. */
  message: string;
  name: string;
  source: string;
  status: EventStatus;
  /** Markdown, as the program declared it. */
  description: string;
  count24h: number;
  lastSeenText: string;
  lastSeenAt: string | null;
  /** Empty when the declaration does not say (an unset flag is not "not terminal"). */
  terminalText: string;
  correlationKeyText: string;
  /** The compact facts of the page header, each empty when there is nothing to show. */
  sourceBadge: string;
  sourceHref: string;
  countBadge: string;
  lastSeenBadge: string;
  correlationBadge: string;
  hasSchema: boolean;
  schemaText: string;
  hasExample: boolean;
  exampleText: string;
  /** What to do when there is no example to show or push. */
  exampleHint: string;
  canPushTest: boolean;
  filterable: Array<{ path: string; type: string; requiredText: string }>;
  waitExample: string;
  /** The wait command as it runs: the example without its --when filter (its value is a placeholder to fill in). */
  waitCommand: string;
  /** Markdown sentence telling how to filter on one value, empty when the example has no filter. */
  waitHint: string;
  /** The dispatches of this event in the History page. */
  historyHref: string;
}

const NOT_FOUND: Omit<EventPageResponse, 'message' | 'name'> = {
  found: false,
  source: '',
  status: 'undeclared',
  description: '',
  count24h: 0,
  lastSeenText: '-',
  lastSeenAt: null,
  terminalText: '',
  correlationKeyText: '-',
  sourceBadge: '',
  sourceHref: '',
  countBadge: '',
  lastSeenBadge: '',
  correlationBadge: '',
  hasSchema: false,
  schemaText: '',
  hasExample: false,
  exampleText: '',
  exampleHint: '',
  canPushTest: false,
  filterable: [],
  waitExample: '',
  waitCommand: '',
  waitHint: '',
  historyHref: '',
  recentSummary: '',
  recentText: '',
};

function terminalTextOf(entry: CatalogEntry): string {
  if (entry.terminal === true) {
    return entry.outcome === undefined ? 'terminal' : `terminal, outcome ${entry.outcome}`;
  }
  return entry.terminal === false ? 'not terminal' : '';
}

function exampleHintOf(entry: CatalogEntry, hasExample: boolean, reservedHint: string | undefined): string {
  if (reservedHint !== undefined) {
    return reservedHint;
  }
  if (hasExample) {
    return '';
  }
  return entry.declared
    ? 'This event declares no example payload: add an "example" to its declaration (queue.registerEvents in @wadeck-app/queue-sdk, or the file given to `queue events register`) to push a test from here.'
    : 'Nobody declared this event, so it has no example: the program that pushes it declares its events with queue.registerEvents (@wadeck-app/queue-sdk) or `queue events register`.';
}

/** Everything the page of one event shows, split by part (description, flags, schema, example, filterable paths, wait command). */
export function getEventPage(configDir: string, name: string, nowMs: number = Date.now()): EventPageResponse {
  if (name === '') {
    return { ...NOT_FOUND, name, message: 'No event given: open this page from the Events list, or add ?name=<event name> to the address.' };
  }
  const detail = getEventDetail(configDir, name, nowMs);
  if (detail === undefined) {
    const known = listEvents(configDir, { nowMs }).events.map((entry) => entry.name);
    const near = nearestEventNames(name, known);
    return {
      ...NOT_FOUND,
      name,
      message: `'${name}' is not declared and was not pushed in the last 7 days${near.length > 0 ? `; did you mean ${near.join(', ')}?` : ''}`,
    };
  }
  const { entry } = detail;
  const hasExample = detail.example !== undefined;
  const reservedHint = reservedPushProblem(entry.name);
  const recent = readRecentPushes(configDir, nowMs, entry.name);
  return {
    found: true,
    // A history line that could not be read may be a missing push: say so where the other problems of the page are said
    message: recent.warnings.join(' '),
    name: entry.name,
    source: entry.source ?? '',
    status: entry.declared ? 'declared' : 'undeclared',
    description: entry.description ?? '',
    count24h: entry.count24h,
    lastSeenText: lastSeenTextOf(entry.lastSeenAt),
    lastSeenAt: entry.lastSeenAt,
    terminalText: terminalTextOf(entry),
    correlationKeyText: entry.correlationKey === undefined || entry.correlationKey.length === 0 ? '-' : entry.correlationKey.join(', '),
    sourceBadge: entry.source === null ? '' : `source: ${entry.source}`,
    sourceHref: entry.source === null ? '' : `/modules/queue/events?source=${encodeURIComponent(entry.source)}`,
    countBadge: `${entry.count24h} pushed in 24 h`,
    lastSeenBadge: entry.lastSeenAt === null ? 'not seen in 7 days' : `last seen ${lastSeenTextOf(entry.lastSeenAt)}`,
    correlationBadge: entry.correlationKey === undefined || entry.correlationKey.length === 0 ? '' : `key: ${entry.correlationKey.join(', ')}`,
    hasSchema: detail.schema !== undefined,
    schemaText: detail.schema === undefined ? '' : JSON.stringify(detail.schema, null, 2),
    hasExample,
    exampleText: hasExample ? JSON.stringify(detail.example, null, 2) : '',
    exampleHint: exampleHintOf(entry, hasExample, reservedHint),
    canPushTest: entry.declared && hasExample && reservedPushProblem(entry.name) === undefined,
    filterable: detail.filterable.map((field) => ({ path: field.path, type: field.type, requiredText: field.required ? 'required' : 'optional' })),
    waitExample: detail.waitExample,
    ...waitPartsOf(detail.waitExample),
    historyHref: `/modules/queue/history?event=${encodeURIComponent(entry.name)}`,
    ...recentPushesOf(recent.byEvent.get(entry.name) ?? [], entry.lastSeenAt),
  };
}
