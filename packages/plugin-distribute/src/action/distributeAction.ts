import {
  ActionTemplateError, EventRefError, getErrorMessage, isRecord, payloadTemplateProblem, renderPayload, reservedEventProblem,
  type ActionConfig, type ActionContext, type ActionPlugin, type ActionResult, type EventEnvelope,
} from '@wadeck-app/queue-core';
import { DistributeCommandError, distributeEventProblem, distributePayloadProblem, pushCommandText } from '../command/distributeCommand.js';
import type { DistributeRunner } from './distributeRunner.js';

const ALLOWED_KEYS = ['event', 'payload'];
const PROPOSE_TIMEOUT_MS = 60_000;

function firstLine(text: string, max = 300): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== '') ?? '';
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

function configProblem(config: ActionConfig): string | undefined {
  for (const key of Object.keys(config)) {
    if (!ALLOWED_KEYS.includes(key)) {
      return `unknown field '${key}' in 'with' (allowed: ${ALLOWED_KEYS.join(', ')}); there is no 'to': the event goes to every node of the network.`;
    }
  }
  const event = config['event'];
  if (typeof event === 'string' && event.includes('{{')) {
    return `'with.event' must be a literal event name, not a template (${JSON.stringify(event)}): a payload must not choose which event is pushed. Fix: write the name itself.`;
  }
  const eventProblem = distributeEventProblem(event);
  if (eventProblem !== undefined) {
    return `'with.event': ${eventProblem}`;
  }
  const reserved = reservedEventProblem(event as string, "the 'distribute' action");
  if (reserved !== undefined) {
    return `'with.event': ${reserved}`;
  }
  const payload = config['payload'];
  if (payload === undefined) {
    return undefined;
  }
  if (!isRecord(payload)) {
    return "'with.payload' must be a mapping of fields, e.g. payload: { taskId: \"{{ payload.taskId }}\" }.";
  }
  return payloadTemplateProblem(payload, 'with.payload', 0);
}

/**
 * `action: distribute`: pushes an event into the queue of EVERY node of the network, by proposing `<@queue> push <event> --stdin ...` to the replicated log of
 * `machine distribute` (the payload on stdin). Delivery to the log is at-least-once: a retry after a lost answer proposes again, a NEW proposal id, so the event can run
 * twice on every node; the consumer dedupes on a field of the payload. What is exactly-once is each proposal on each node (queue dedupes on the proposal id).
 */
export function createDistributeAction(runner: DistributeRunner): ActionPlugin {
  return {
    name: 'distribute',

    validate(config: ActionConfig): string | undefined {
      return configProblem(config);
    },

    async run(config: ActionConfig, envelope: EventEnvelope, context: ActionContext): Promise<ActionResult> {
      const problem = configProblem(config);
      if (problem !== undefined) {
        return { success: false, permanent: true, error: `action 'distribute' is misconfigured: ${problem}` };
      }
      const event = config['event'] as string;
      let payload: unknown;
      try {
        payload = renderPayload(config['payload'] ?? {}, envelope, 'with.payload', 0, { subscriber: context.subscriber, ...(context.resolveRef !== undefined && { resolveRef: context.resolveRef }) });
      } catch (err) {
        if (err instanceof EventRefError) {
          return { success: false, error: `action 'distribute' cannot render 'with.payload': ${err.message}` };
        }
        if (err instanceof ActionTemplateError) {
          return { success: false, permanent: true, error: `action 'distribute' cannot render ${err.message}` };
        }
        return { success: false, permanent: true, error: `action 'distribute' cannot render 'with.payload': ${getErrorMessage(err)}` };
      }
      const body = JSON.stringify(payload);
      const sizeProblem = distributePayloadProblem(body);
      if (sizeProblem !== undefined) {
        return { success: false, permanent: true, error: `action 'distribute': ${sizeProblem}` };
      }
      let command: string;
      try {
        command = pushCommandText(event);
      } catch (error) {
        return { success: false, permanent: true, error: `action 'distribute': ${error instanceof DistributeCommandError ? error.message : getErrorMessage(error)}` };
      }
      const outcome = await runner.run({ command, stdin: body, timeoutMs: PROPOSE_TIMEOUT_MS, signal: context.signal });

      if (context.signal.aborted && outcome.kind !== 'proposed') {
        return { success: false, error: 'superseded: this run was timed out, the retry proposes the event' };
      }
      if (outcome.kind === 'timeout') {
        return { success: false, error: `machine distribute did not answer within ${PROPOSE_TIMEOUT_MS / 1000} s: the event may or may not be in the log (a retry can propose it a second time, with a new proposal id).` };
      }
      if (outcome.kind === 'failed') {
        const detail = firstLine(outcome.message);
        return { success: false, error: `machine distribute failed${outcome.code === undefined ? '' : ` (${outcome.code})`}${detail === '' ? '' : `: ${detail}`}` };
      }
      return { success: true, detail: `proposed '${event}' to the network${outcome.proposalId === undefined ? '' : ` (proposal ${outcome.proposalId})`}` };
    },
  };
}
