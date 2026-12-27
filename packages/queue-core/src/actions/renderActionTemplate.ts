import type { EventEnvelope } from '../types.js';
import { FORBIDDEN_PATH_SEGMENTS, walkPayloadPath, type WalkOptions } from '../util/walkPayloadPath.js';
import { EventRefError } from '../dispatch/templating/refResolver.js';

/**
 * Templates of the `with:` values of a `type: action` subscriber. Rendered in Node, never in a shell, in one pass (a value
 * that holds `{{ ... }}` is not rendered again). Scope: `{{ payload.a.b }}` (an own key named `a.b` first, else nested, own properties only: walkPayloadPath), `{{ payload }}`
 * (the whole payload as JSON), `{{ event }}`, `{{ id }}`, `{{ timestamp }}`, `{{ subscriber }}` (the id of the subscriber being run, given by the host). A bare `{{ x }}` is an error: write `payload.x`
 * (the `cli` rule, a bare name is a payload field, is not applied here, so the two cannot be mixed up).
 */

/** Largest rendered value of one field, in bytes. */
export const MAX_RENDERED_FIELD_BYTES = 64 * 1024;

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const PAYLOAD_SEGMENT = /^[\w-]+$/;
const ENVELOPE_FIELDS = new Set(['event', 'id', 'timestamp', 'subscriber']);

/** What the host gives a render besides the payload walk: the id of the subscriber being run, for `{{ subscriber }}`. */
export interface RenderOptions extends WalkOptions {
  subscriber?: string;
}

/** A template cannot be rendered (or never will be). The message names the field and the placeholder, never a value of the event. */
export class ActionTemplateError extends Error {
  /** The `with:` field being rendered, e.g. `with.payload.text`. */
  readonly field: string;

  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = 'ActionTemplateError';
    this.field = field;
  }
}

/** Why one placeholder expression (the text between the braces) is not in scope, undefined when it is. */
function expressionProblem(raw: string): string | undefined {
  const expression = raw.trim();
  if (expression === '') {
    return 'an empty placeholder {{ }}. Fix: write the field to insert, e.g. {{ payload.text }}.';
  }
  if (ENVELOPE_FIELDS.has(expression) || expression === 'payload') {
    return undefined;
  }
  const segments = expression.split('.');
  if (segments[0] !== 'payload') {
    const field = segments.join('.');
    return /^[\w-]+(\.[\w-]+)*$/.test(expression)
      ? `the placeholder {{ ${expression} }} is not in scope: a payload field is written {{ payload.${field} }} (the other fields are event, id, timestamp, subscriber).`
      : `the placeholder {{ ${expression} }} is not valid: use {{ payload.<field> }}, {{ event }}, {{ id }}, {{ timestamp }} or {{ subscriber }}.`;
  }
  for (const segment of segments.slice(1)) {
    if (!PAYLOAD_SEGMENT.test(segment)) {
      return `the placeholder {{ ${expression} }} is not valid: each part after 'payload.' must be letters, digits, '_' or '-' (a nested field is {{ payload.a.b }}).`;
    }
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      return `the placeholder {{ ${expression} }} is refused: '${segment}' is never read from a payload.`;
    }
  }
  return undefined;
}

/** The problem of the template syntax and scope, undefined when it is fine. Checked when the configuration is loaded, so a typo is not discovered per event. */
export function findActionTemplateProblem(template: string): string | undefined {
  for (const match of template.matchAll(PLACEHOLDER)) {
    const problem = expressionProblem(match[1]!);
    if (problem !== undefined) {
      return problem;
    }
  }
  if (template.replace(PLACEHOLDER, '').includes('{{')) {
    return "a '{{' without its closing '}}' (or a placeholder that holds braces). Fix: close it, e.g. {{ payload.text }}.";
  }
  return undefined;
}

function stringify(value: unknown, field: string, expression: string): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      throw new ActionTemplateError(field, `the placeholder {{ ${expression} }} holds a value that cannot be written as JSON.`);
    }
  }
  return String(value);
}

/**
 * Reads a payload placeholder. A reference that cannot be followed for good becomes an ActionTemplateError naming the field and the placeholder;
 * one that failed for now (history unreadable) is rethrown as a retryable EventRefError.
 */
function walkWithRefs(envelope: EventEnvelope, expression: string, field: string, options: WalkOptions): unknown {
  try {
    return walkPayloadPath(envelope.payload, expression.slice('payload.'.length), options);
  } catch (err) {
    if (err instanceof EventRefError) {
      const located = err.withContext(`the placeholder {{ ${expression} }}`);
      throw located.permanent ? new ActionTemplateError(field, located.message) : located.withContext(field);
    }
    throw err;
  }
}

/**
 * Renders one template string against the envelope. `field` names where the template sits (`with.payload.text`) for the errors.
 * Throws ActionTemplateError: syntax or scope (also found by findActionTemplateProblem at load time), a NUL character,
 * or a rendered value over 64 KB. Every message names the field and the placeholder, never the value.
 */
export function renderActionTemplate(template: string, envelope: EventEnvelope, field: string, options: RenderOptions = {}): string {
  const syntax = findActionTemplateProblem(template);
  if (syntax !== undefined) {
    throw new ActionTemplateError(field, syntax);
  }
  const rendered = template.replace(PLACEHOLDER, (_whole, raw: string) => {
    const expression = raw.trim();
    switch (expression) {
      case 'event': return envelope.event;
      // The id of the first push, so a retry or a dlq-replay renders the same value (the WAL id changes)
      case 'id': return envelope.meta.eventId ?? envelope.id;
      case 'timestamp': return envelope.timestamp;
      case 'subscriber': {
        if (options.subscriber === undefined) {
          throw new ActionTemplateError(field, 'the placeholder {{ subscriber }} cannot be rendered: the host gave no subscriber to this run. Fix: remove the placeholder.');
        }
        return options.subscriber;
      }
      case 'payload': return stringify(envelope.payload, field, expression);
      default: return stringify(walkWithRefs(envelope, expression, field, options), field, expression);
    }
  });
  if (rendered.includes('\0')) {
    throw new ActionTemplateError(field, 'the rendered value holds a NUL character, which is refused. Fix: clean the value at its source, or do not insert that field.');
  }
  const bytes = Buffer.byteLength(rendered, 'utf8');
  if (bytes > MAX_RENDERED_FIELD_BYTES) {
    throw new ActionTemplateError(field, `the rendered value is ${bytes} bytes, over the ${MAX_RENDERED_FIELD_BYTES} bytes allowed for one field. Fix: insert a smaller field of the payload.`);
  }
  return rendered;
}
