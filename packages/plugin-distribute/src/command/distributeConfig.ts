// `distribute.yml` in the config directory: the settings of the replicated-log transport. Absent file = defaults. A mistake is a failure that names the file, the key and the fix:
// nothing silently keeps a default when the user wrote something else.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import { ORIGIN_SEEN_TTL_MS } from '@wadeck-app/queue-core';
import { distributeEventProblem } from './distributeCommand.js';

export class DistributeConfigError extends Error {}

export interface DistributeConfig {
  /** An entry of the log older than this is a replay: recorded, no subscriber runs. */
  replayMaxAgeMs: number;
  /** An entry dated further in the future than this is refused. */
  futureToleranceMs: number;
  /** The event names this node announces or applies: one literal allow entry each. Any other name is refused. */
  events: string[];
}

export const DISTRIBUTE_CONFIG_FILE = 'distribute.yml';
const KNOWN_KEYS = ['replayMaxAge', 'futureTolerance', 'events'];
const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const DAY = UNITS['d']!;
/**
 * The dedupe memory runs from the moment this node CLAIMED an id, not from the date of the entry. A proposer whose clock is ahead dates entries later than they are, so an
 * entry can look younger than the memory that holds it: one day of margin below the TTL absorbs that skew (futureTolerance is bounded far under it).
 */
export const REPLAY_MAX_AGE_LIMIT_MS = ORIGIN_SEEN_TTL_MS - DAY;
/** Under this a proposer clock a little behind would turn live entries into replays. */
export const REPLAY_MAX_AGE_FLOOR_MS = 3_600_000;
const FUTURE_TOLERANCE_DEFAULT_MS = 5 * 60_000;
const FUTURE_TOLERANCE_FLOOR_MS = 60_000;
const FUTURE_TOLERANCE_LIMIT_MS = 3_600_000;

const spell = (ms: number): string => (ms % DAY === 0 ? `${ms / DAY}d` : ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : `${ms / 60_000}m`);

function fail(file: string, message: string, fix: string): never {
  throw new DistributeConfigError(`${file}: ${message}\nFix: ${fix}`);
}

function duration(file: string, key: string, raw: unknown, min: number, max: number): number {
  const match = typeof raw === 'string' ? /^([1-9]\d{0,5})([mhd])$/.exec(raw.trim()) : null;
  if (match === null) {
    return fail(file, `${key} is ${JSON.stringify(raw)}, a duration such as 90m, 36h or 5d was expected.`, `write ${key}: ${spell(max)} (minutes m, hours h or days d; a whole number above 0).`);
  }
  const ms = Number(match[1]) * UNITS[match[2]!]!;
  if (ms > max) {
    return fail(file, `${key} ${match[0]} is over the limit of ${spell(max)}.`, `use ${spell(max)} or less.`);
  }
  if (ms < min) {
    return fail(file, `${key} ${match[0]} is under the minimum of ${spell(min)}.`, `use ${spell(min)} or more.`);
  }
  return ms;
}

function eventList(file: string, raw: unknown): string[] {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw) || raw.some((name) => typeof name !== 'string')) {
    return fail(file, `events is ${JSON.stringify(raw)}, a list of event names was expected.`, 'write "events:" then one "  - <event name>" line per announced event.');
  }
  for (const name of raw as string[]) {
    const problem = distributeEventProblem(name);
    if (problem !== undefined) {
      return fail(file, `events: ${JSON.stringify(name)}: ${problem}`, 'rename or remove it.');
    }
  }
  return [...new Set(raw as string[])];
}

export function loadDistributeConfig(configDir: string): DistributeConfig {
  const file = join(configDir, DISTRIBUTE_CONFIG_FILE);
  const defaults: DistributeConfig = { replayMaxAgeMs: REPLAY_MAX_AGE_LIMIT_MS, futureToleranceMs: FUTURE_TOLERANCE_DEFAULT_MS, events: [] };
  if (!existsSync(file)) {
    return defaults;
  }
  let parsed: unknown;
  try {
    parsed = yamlLoad(readFileSync(file, 'utf8'));
  } catch (error) {
    return fail(file, `not valid YAML (${(error as Error).message.split('\n')[0]}).`, 'fix the syntax, or delete the file to use the defaults.');
  }
  if (parsed === undefined || parsed === null) {
    return defaults;
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail(file, 'the file must be a mapping (key: value lines).', `write for example "replayMaxAge: ${spell(REPLAY_MAX_AGE_LIMIT_MS)}".`);
  }
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(parsed));
  for (const key of Object.keys(record)) {
    if (!KNOWN_KEYS.includes(key)) {
      return fail(file, `unknown key '${key}' (known: ${KNOWN_KEYS.join(', ')}).`, `rename or remove '${key}'.`);
    }
  }
  return {
    events: eventList(file, record['events']),
    replayMaxAgeMs: record['replayMaxAge'] === undefined ? defaults.replayMaxAgeMs : duration(file, 'replayMaxAge', record['replayMaxAge'], REPLAY_MAX_AGE_FLOOR_MS, REPLAY_MAX_AGE_LIMIT_MS),
    futureToleranceMs: record['futureTolerance'] === undefined ? defaults.futureToleranceMs : duration(file, 'futureTolerance', record['futureTolerance'], FUTURE_TOLERANCE_FLOOR_MS, FUTURE_TOLERANCE_LIMIT_MS),
  };
}
