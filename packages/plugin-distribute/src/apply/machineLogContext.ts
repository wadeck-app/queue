// What `machine` tells a command it runs for the replicated log (`machine distribute run`): environment variables, never part of the replicated text
// (machine: tool-applier-contract.md, section 9.1). The queue reads them here and nowhere else.
import { originIdProblem } from '@wadeck-app/queue-core';

export interface MachineLogContext {
  /** MACHINE_LOG_PROPOSAL_ID: the id of the decided command, the same on every node. It is the `originId` of the push. */
  proposalId: string;
  /** MACHINE_LOG_AT (epoch seconds) in milliseconds: the time set by the proposer, not a certified clock. */
  atMs: number;
  /** MACHINE_LOG_PROPOSER: the authenticated proposer. */
  proposer?: string;
  /** MACHINE_LOG_SELF: this node. */
  self?: string;
  /** MACHINE_LOG_ORIGIN: NOT authenticated (machine says so); never used to decide anything. */
  origin?: string;
  /** MACHINE_LOG_INDEX. */
  index?: number;
  /** MACHINE_LOG_CATCHUP: a hint only (it cannot tell "decided while this node was off" from "old history of a new node"). Undefined: machine did not say. */
  catchup?: boolean;
}

export type MachineLogContextResult = { ok: true; context: MachineLogContext } | { ok: false; message: string };

const WHERE = 'This command is meant to be run by `machine distribute` (the alias command of the replicated log), which sets MACHINE_LOG_*; it cannot be run by hand.';

function optionalInteger(env: NodeJS.ProcessEnv, name: string): { ok: true; value?: number } | { ok: false; message: string } {
  const raw = env[name];
  if (raw === undefined || raw === '') {
    return { ok: true };
  }
  if (!/^\d{1,15}$/.test(raw)) {
    return { ok: false, message: `${name} is ${JSON.stringify(raw.slice(0, 40))}, a whole number was expected. ${WHERE}` };
  }
  return { ok: true, value: Number(raw) };
}

/** Reads the context from the environment of the command. Never guesses: a missing or malformed value is a failure naming the variable. */
export function readMachineLogContext(env: NodeJS.ProcessEnv): MachineLogContextResult {
  const proposalId = env['MACHINE_LOG_PROPOSAL_ID'];
  if (proposalId === undefined || proposalId === '') {
    return { ok: false, message: `MACHINE_LOG_PROPOSAL_ID is not set: there is no replicated command to take the id of the event from. ${WHERE}` };
  }
  const idProblem = originIdProblem(proposalId);
  if (idProblem !== undefined) {
    return { ok: false, message: `MACHINE_LOG_PROPOSAL_ID cannot be the id of an event: ${idProblem}. ${WHERE}` };
  }
  const at = env['MACHINE_LOG_AT'];
  if (at === undefined || at === '') {
    return { ok: false, message: `MACHINE_LOG_AT is not set: the age of the entry is needed to tell a live command from a replay. ${WHERE}` };
  }
  if (!/^\d{1,15}$/.test(at)) {
    return { ok: false, message: `MACHINE_LOG_AT is ${JSON.stringify(at.slice(0, 40))}, epoch seconds (a whole number) were expected. ${WHERE}` };
  }
  const index = optionalInteger(env, 'MACHINE_LOG_INDEX');
  if (!index.ok) {
    return index;
  }
  const catchupRaw = env['MACHINE_LOG_CATCHUP'];
  if (catchupRaw !== undefined && catchupRaw !== '' && catchupRaw !== '0' && catchupRaw !== '1') {
    return { ok: false, message: `MACHINE_LOG_CATCHUP is ${JSON.stringify(catchupRaw.slice(0, 40))}, 0 or 1 was expected. ${WHERE}` };
  }
  const context: MachineLogContext = { proposalId, atMs: Number(at) * 1000 };
  for (const [key, name] of [['proposer', 'MACHINE_LOG_PROPOSER'], ['self', 'MACHINE_LOG_SELF'], ['origin', 'MACHINE_LOG_ORIGIN']] as const) {
    const value = env[name];
    if (value !== undefined && value !== '') {
      context[key] = value;
    }
  }
  if (index.value !== undefined) {
    context.index = index.value;
  }
  if (catchupRaw === '0' || catchupRaw === '1') {
    context.catchup = catchupRaw === '1';
  }
  return { ok: true, context };
}

export type ReplayVerdict =
  | {
    kind: 'live' | 'replayed';
    replayed: boolean;
    /** The line for the audit: the age, the limit, and the catch-up hint when machine gave one. */
    audit: string;
  }
  | { kind: 'refused'; replayed: false; message: string };

export interface ReplayLimits {
  /** An entry older than this is a replay. */
  maxAgeMs: number;
  /** An entry dated further in the future than this is refused. */
  futureToleranceMs: number;
}

/** `1d 3h`-style text of a duration, for a human reading the audit. */
function spell(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
}

/**
 * An entry is a REPLAY when it is older than `maxAgeMs`: the node then records it (history, dedupe) and runs no subscriber. The age decides, not MACHINE_LOG_CATCHUP,
 * which cannot tell an entry decided while this node was off (its subscribers must run) from the old history of a new node. A date in the future is skew: within the
 * tolerance the entry is live, beyond it the entry is REFUSED (a far-future date would stay "live" and run again once the dedupe memory forgot it).
 */
export function replayVerdict(context: MachineLogContext, nowMs: number, limits: ReplayLimits): ReplayVerdict {
  const ageMs = nowMs - context.atMs;
  if (-ageMs > limits.futureToleranceMs) {
    return {
      kind: 'refused',
      replayed: false,
      message: `MACHINE_LOG_AT is ${spell(-ageMs)} in the future (this node accepts ${spell(limits.futureToleranceMs)}): the clock of the proposer or of this node is off, and a date in the future would keep the entry "live" past the dedupe memory. Fix: correct the clock; futureTolerance of distribute.yml widens the limit.`,
    };
  }
  const replayed = ageMs > limits.maxAgeMs;
  const hint = context.catchup === undefined ? '' : context.catchup ? ' (machine: catch-up)' : ' (machine: not a catch-up)';
  return {
    kind: replayed ? 'replayed' : 'live',
    replayed,
    audit: replayed
      ? `entry ${context.proposalId} is ${spell(ageMs)} old, over the replay limit of ${spell(limits.maxAgeMs)}: recorded as a replay, NO subscriber ran${hint}. If this entry is live, the clock of the proposer is behind: fix it, or raise replayMaxAge in distribute.yml`
      : `entry ${context.proposalId} is ${ageMs < 0 ? 'dated in the future (within the tolerance)' : `${spell(ageMs)} old`}, within the replay limit of ${spell(limits.maxAgeMs)}: runs like a live event${hint}`,
  };
}
