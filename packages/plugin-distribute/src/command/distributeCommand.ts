// The commands `distribute` replicates through `machine distribute`, the alias that stands for the queue install on every node, and the manifest of the allow entries.
// A command text is SIGNED by the admins (alias table and allow entries): it only ever takes the shapes listed here, and a new shape is a new row, a new entry, a new signature.

/** The alias name: `<@queue>` in a command text, defined on each node by `machine admin cmd-alias set <machine> queue "<text>"`. */
export const ALIAS_NAME = 'queue';
/**
 * The number of the apply format of a replicated command. It is part of the signed text (`--apply-schema 1`): a node that does not know it refuses to apply the command, loudly.
 * Upgrade rule: update queue on EVERY node before any proposer emits a command of a higher number; a lower number stays valid as long as this node knows it.
 */
export const APPLY_SCHEMA = 1;
export const SUPPORTED_APPLY_SCHEMAS: readonly number[] = [1];
/** What a replicated payload may weigh (bytes of its JSON): machine's `log.maxCommandBytes` default is 6000. Over it the push is refused, never cut. */
export const DISTRIBUTE_PAYLOAD_MAX_BYTES = 6000;
/** machine's `<e:name(dot)>` accepts 64 characters. */
export const DISTRIBUTE_EVENT_MAX_CHARS = 64;
/** The characters a replicated payload may hold on stdin. */
export const DISTRIBUTE_STDIN_CHARS = 'utf8-text';

const WORD = /^[A-Za-z0-9._/:@+-]+$/;
const EVENT = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

export class DistributeCommandError extends Error {}

/** The flags every replicated push ends with. `--cli-foreground`: machine starts the command with pipes and the shim would discard stdin and output without it. */
const PUSH_FLAGS = `--stdin --apply-schema ${APPLY_SCHEMA} --cli-foreground`;
/** The allow entry of the replicated push of ONE event: the name is literal (machine's templates cannot hold a literal prefix plus a typed name), so a name nobody listed is not allowed. */
export const pushAllowEntry = (event: string): string => `<@${ALIAS_NAME}> apply push ${event} ${PUSH_FLAGS}`;

/** Why `event` cannot be replicated, undefined when it can. */
export function distributeEventProblem(event: unknown): string | undefined {
  if (typeof event !== 'string' || event === '') {
    return 'the event name is required.';
  }
  if (event.length > DISTRIBUTE_EVENT_MAX_CHARS || !EVENT.test(event)) {
    return `the event name must be dot-separated segments of letters, digits, "_" or "-" and at most ${DISTRIBUTE_EVENT_MAX_CHARS} characters (machine's <name(dot)> type), got ${JSON.stringify(event.length > 80 ? `${event.slice(0, 80)}...` : event)}.`;
  }
  if (event === 'queue' || event.startsWith('queue.')) {
    return `the event name ${JSON.stringify(event)} is in the reserved "queue." namespace, which only the daemon emits.`;
  }
  return undefined;
}

/** The replicated command text of a push: what `machine distribute run` proposes (the payload goes on stdin, never in the text). */
export function pushCommandText(event: string): string {
  const problem = distributeEventProblem(event);
  if (problem !== undefined) {
    throw new DistributeCommandError(problem);
  }
  return `<@${ALIAS_NAME}> apply push ${event} ${PUSH_FLAGS}`;
}

/** Why a payload cannot be replicated, undefined when it can. `json` is the serialised payload. */
export function distributePayloadProblem(json: string): string | undefined {
  const bytes = Buffer.byteLength(json, 'utf8');
  return bytes <= DISTRIBUTE_PAYLOAD_MAX_BYTES
    ? undefined
    : `the payload is ${bytes} bytes, over the ${DISTRIBUTE_PAYLOAD_MAX_BYTES} a replicated command may carry (the log of machine seals every command). Fix: send an id or a path, not the document.`;
}

/** Why `--apply-schema <raw>` cannot be applied by this queue, undefined when it can. */
export function applySchemaProblem(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return `--apply-schema is missing: a replicated command names the format it was written for. Fix: use the command text printed by 'queue plugin distribute manifest' (it carries --apply-schema ${APPLY_SCHEMA}).`;
  }
  const value = /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : undefined;
  if (value === undefined) {
    return `--apply-schema ${JSON.stringify(raw.slice(0, 40))} is not a schema number (a whole number from 1).`;
  }
  if (!SUPPORTED_APPLY_SCHEMAS.includes(value)) {
    return `this command uses apply schema ${value}, this queue knows ${SUPPORTED_APPLY_SCHEMAS.join(', ')}: it was written by a newer queue. Fix: update queue on this node ('queue cli update'); the command stays in the log and is not applied until then.`;
  }
  return undefined;
}

export interface DistributeManifestEntry {
  id: string;
  text: string;
  why: string;
  stdin: { format: 'json'; chars: string[]; max: string };
}

export interface DistributeManifest {
  v: 1;
  name: string;
  entries: DistributeManifestEntry[];
}

/**
 * machine accepts 1 to 40 characters from [a-z0-9-] for an entry id (it only names the entry in messages): the name lower-cased, anything else a hyphen,
 * cut to fit, and a number when two names give the same id.
 */
function entryId(event: string, events: readonly string[], index: number): string {
  const slug = `push-${event.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 36).replace(/-+$/, '');
  const same = events.map((other, at) => (`push-${other.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 36).replace(/-+$/, '') === slug ? at : -1)).filter((at) => at >= 0);
  return same.length === 1 ? slug : `${slug}-${same.indexOf(index) + 1}`;
}

/** The allow entries of `distribute`, as the manifest v1 of `machine batch-allow`. It grants nothing: the admin signs the entries it picks. */
export function distributeManifest(events: readonly string[]): DistributeManifest {
  if (events.length === 0) {
    throw new DistributeCommandError("no event is announced: distribute.yml has no 'events' list. Fix: write \"events:\" then one \"  - <event name>\" line per event this cluster announces, then run this again.");
  }
  for (const event of events) {
    const problem = distributeEventProblem(event);
    if (problem !== undefined) {
      throw new DistributeCommandError(problem);
    }
  }
  return {
    v: 1,
    name: 'queue distribute',
    entries: [
      ...events.map((event, index) => ({ id: entryId(event, events, index), text: pushAllowEntry(event), why: `queue distribute: push the event ${event} into the queue of every node, the payload on stdin`, stdin: { format: 'json' as const, chars: [DISTRIBUTE_STDIN_CHARS], max: '8k' } })),
    ],
  };
}

export interface AliasDefinition {
  /** The text of `<@queue>` on this node. */
  text: string;
  /** The line the admin of this node runs. */
  line: string;
  warnings: string[];
}

function wordProblem(label: string, path: string): string | undefined {
  return WORD.test(path)
    ? undefined
    : `${label} ${JSON.stringify(path)} cannot be part of an alias: only letters, digits and . _ / : @ + - are allowed, no space.`;
}

/**
 * What `<@queue>` expands to on this node: `<node> <bin/queue.js of the global install> plugin distribute`, forward slashes. A path with a version number in it (a Node folder that
 * moves at the next upgrade) is refused unless `allowVersionedNode`: the alias is signed, a move needs a new signature on every node. Nothing compensates a move.
 */
export function aliasDefinition(input: { nodePath: string; shimPath: string; machine?: string; allowVersionedNode?: boolean }): AliasDefinition {
  const node = input.nodePath.replace(/\\/g, '/');
  const shim = input.shimPath.replace(/\\/g, '/');
  const problem = wordProblem('the Node path', node) ?? wordProblem('the queue install path', shim);
  if (problem !== undefined) {
    throw new DistributeCommandError(`${problem} Fix: use a Node and a global install whose path has no space (--node <path> and --bin <path> name others).`);
  }
  for (const [label, path] of [['Node path', node], ['queue install path', shim]] as const) {
    if (/\/v?\d+\.\d+(\.\d+)?(\/|$)/.test(path) && input.allowVersionedNode !== true) {
      throw new DistributeCommandError(`the ${label} ${JSON.stringify(path)} holds a version number: it moves at the next Node upgrade, and the signed alias would be stale on every node. Fix: give a stable path (--node <path> / --bin <path>, e.g. through a link that survives upgrades), or --allow-versioned-node to sign it anyway.`);
    }
  }
  const text = `${node} ${shim} plugin distribute`;
  const machine = input.machine ?? '<this-machine>';
  return { text, line: `machine admin cmd-alias set ${machine} ${ALIAS_NAME} "${text}"`, warnings: [] };
}

/** Why the alias as signed no longer is the one of this install, undefined when it is. */
export function aliasMismatch(expected: string, signed: string): string | undefined {
  const normalised = signed.trim().replace(/\\/g, '/');
  return normalised === expected ? undefined : `the signed alias ${JSON.stringify(normalised)} is not the one of this install ${JSON.stringify(expected)} (if the install moved, a node running the signed one fails before queue starts).`;
}
