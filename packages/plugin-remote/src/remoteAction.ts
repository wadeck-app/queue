import {
  ActionTemplateError, EventRefError, getErrorMessage, isRecord, payloadTemplateProblem, renderPayload, reservedEventProblem,
  type ActionConfig, type ActionContext, type ActionPlugin, type ActionResult, type EventEnvelope,
} from '@wadeck-app/queue-core';
import { PUSH_ALLOW_ENTRY, RemoteCommandError, allowLine, firstLine, manifestPipeline, pushCommand, remoteEventProblem } from './remoteCommand.js';
import { createNodeMachineRunner, type MachineRunner } from './machineRunner.js';

const ALLOWED_KEYS = ['to', 'event', 'payload'];
const PEER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * What this action sends on machine's stdin channel (the entry declares `--stdin-max 64k`). Kept under 64000 bytes so the check holds whether machine reads "k" as
 * 1000 or 1024: a payload machine refuses would be a permanent failure, straight to the dead letters.
 */
const MAX_PAYLOAD_BYTES = 60_000;

const MAX_DEPTH_ERROR = 'with.payload';

function configProblem(config: ActionConfig): string | undefined {
  for (const key of Object.keys(config)) {
    if (!ALLOWED_KEYS.includes(key)) {
      return `unknown field '${key}' in 'with' (allowed: ${ALLOWED_KEYS.join(', ')}).`;
    }
  }
  const to = config['to'];
  if (typeof to !== 'string' || to === '') {
    return "'with.to' is required: the peer machine, as `machine peer list` shows it (a name, an alias or a uuid), e.g. to: thinkcentre.";
  }
  if (to.includes('{{')) {
    return `'with.to' must be a literal peer, not a template (${JSON.stringify(to)}): a payload must not choose which machine receives an event. Fix: write the peer itself.`;
  }
  if (!PEER_PATTERN.test(to)) {
    return `'with.to' must be a machine name, alias or uuid (letters, digits, "." "_" "-", at most 64 characters), got ${JSON.stringify(to.length > 80 ? `${to.slice(0, 80)}...` : to)}.`;
  }
  const event = config['event'];
  if (typeof event === 'string' && event.includes('{{')) {
    return `'with.event' must be a literal event name, not a template (${JSON.stringify(event)}): a payload must not choose which event is pushed. Fix: write the name itself.`;
  }
  const eventProblem = remoteEventProblem(event);
  if (eventProblem !== undefined) {
    return `'with.event': ${eventProblem}`;
  }
  const reserved = reservedEventProblem(event as string, "the 'remote' action");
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
 * `action: remote`: pushes an event into the queue of ANOTHER machine, by running `queue push <event> --stdin` there through `machine run` (the payload travels on
 * machine's stdin channel, never in the command text). `with.to` is the peer, `with.event` the literal event name, `with.payload` a mapping whose string values are
 * templates, like the `emit` action. The peer's admin must allow the command once (`machine admin allow <peer> --stdin json -- queue push <e:name(dot)> --stdin`): until
 * then every delivery fails with that exact line and is retried, then dead-lettered. Delivery is at-least-once: machine has no idempotence, so a retry after a lost answer
 * can push the event twice on the peer; the consumer there dedupes on a field of the payload.
 */
export function createRemoteAction(runner: MachineRunner): ActionPlugin {
  const plugin: ActionPlugin = {
    name: 'remote',

    validate(config: ActionConfig): string | undefined {
      return configProblem(config);
    },

    async run(config: ActionConfig, envelope: EventEnvelope, context: ActionContext): Promise<ActionResult> {
      // Checked again at run time: the plugin is the last line before an event leaves this machine, whoever built the config
      const problem = configProblem(config);
      if (problem !== undefined) {
        return { success: false, permanent: true, error: `action 'remote' is misconfigured: ${problem}` };
      }
      const peer = config['to'] as string;
      const event = config['event'] as string;
      let payload: unknown;
      try {
        payload = renderPayload(config['payload'] ?? {}, envelope, MAX_DEPTH_ERROR, 0, { subscriber: context.subscriber, ...(context.resolveRef !== undefined && { resolveRef: context.resolveRef }) });
      } catch (err) {
        // The history could not be read right now: a retry can work
        if (err instanceof EventRefError) {
          return { success: false, error: `action 'remote' cannot render 'with.payload': ${err.message}` };
        }
        if (err instanceof ActionTemplateError) {
          return { success: false, permanent: true, error: `action 'remote' cannot render ${err.message}` };
        }
        return { success: false, permanent: true, error: `action 'remote' cannot render 'with.payload': ${getErrorMessage(err)}` };
      }
      const body = JSON.stringify(payload);
      if (Buffer.byteLength(body, 'utf8') > MAX_PAYLOAD_BYTES) {
        return { success: false, permanent: true, error: `action 'remote': the payload is over ${MAX_PAYLOAD_BYTES} bytes, which this action sends on machine's stdin channel (declared 64k). Fix: send an id and a reference instead of the document.` };
      }
      let command: string;
      try {
        command = pushCommand(event);
      } catch (error) {
        return { success: false, permanent: true, error: `action 'remote': ${error instanceof RemoteCommandError ? error.message : getErrorMessage(error)}` };
      }
      // The signal stops `machine` when the daemon gives this run up (its retry sends the event): the push is not left running on its own. A push that did complete is
      // reported as done whatever the signal says, so the retry does not send it twice.
      const outcome = await runner.run({ peer, command, stdin: body, timeoutMs: 90_000, signal: context.signal });

      if (context.signal.aborted && outcome.kind !== 'ran') {
        return { success: false, error: 'superseded: this run was timed out, the retry sends the event' };
      }
      if (outcome.kind === 'timeout') {
        return { success: false, error: `machine run to ${peer} did not answer within 90 s: the event may or may not have been pushed there (a retry can push it twice).` };
      }
      if (outcome.kind === 'failed') {
        if (outcome.code === 'refused:not-allowed' || outcome.code === 'refused:input-not-allowed' || outcome.code === 'refused:input-declaration-missing') {
          return { success: false, error: `${peer} does not allow this command yet (${outcome.code}). Fix: send the whole set once with \`${manifestPipeline(peer)}\` (the admin of ${peer} signs it with \`machine admin allow-set\`), or on the admin machine of ${peer} run: ${allowLine(peer, PUSH_ALLOW_ENTRY, true)}\nIf the entries are already signed and it still refuses, the shell differs: 'machine run' uses the default shell set for ${peer} on this machine (else this platform's, 'cmd' on Windows), and an entry is signed for one shell. Compare 'machine allowed ${peer}' with it; set it with 'machine peer connect ${peer} --shell sh|bash|ps|cmd'.` };
        }
        const permanent = outcome.code === 'unknown-machine' || outcome.code === 'usage' || outcome.code === 'target-too-old' || outcome.code === 'refused:input-too-large' || outcome.code === 'refused:input-chars' || outcome.code === 'refused:input-format';
        const hint = outcome.code === 'unknown-machine' ? ' Fix: check the peer name with `machine peer list`.' : outcome.code === 'target-too-old' ? ' Fix: update machine on the peer (machine cli update).' : '';
        return { success: false, ...(permanent && { permanent: true as const }), error: `machine run to ${peer} failed${outcome.code === undefined ? '' : ` (${outcome.code})`}: ${firstLine(outcome.message)}${hint}` };
      }
      if (outcome.truncated || outcome.timedOut) {
        return { success: false, error: `queue push on ${peer} ${outcome.timedOut ? 'was killed at its time limit' : 'printed more than machine keeps'}: the event may or may not have been pushed there (a retry can push it twice).` };
      }
      if (outcome.exitCode !== 0) {
        const stderrLine = firstLine(outcome.stderr) || firstLine(outcome.stdout);
        const old = /unknown option|usage/i.test(outcome.stderr) ? ' Fix: update queue on the peer (queue cli update): "queue push --stdin" needs queue 2026.11.29-326 or later.' : '';
        return { success: false, error: `queue push on ${peer} exited ${outcome.exitCode === null ? 'killed' : outcome.exitCode}${stderrLine === '' ? '' : `: ${stderrLine}`}.${old}` };
      }
      return { success: true, detail: `pushed '${event}' to ${peer}${firstLine(outcome.stdout) === '' ? '' : ` (${firstLine(outcome.stdout, 120)})`}` };
    },
  };
  return plugin;
}

/** The built-in `remote` action: runs the real `machine` CLI. */
export const remoteAction: ActionPlugin = createRemoteAction(createNodeMachineRunner());
