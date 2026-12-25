// `distribute.yml` in the config directory: the settings of the replicated-log transport. Absent file = defaults. A mistake is a failure that names the file, the key and the fix:
// nothing silently keeps a default when the user wrote something else.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import { ORIGIN_SEEN_TTL_MS } from '@wadeck-app/queue-core';

export class DistributeConfigError extends Error {}

export interface DistributeConfig {
  /** An entry of the log older than this is a replay: recorded, no subscriber runs. Default and maximum: the dedupe TTL of the queue. */
  replayMaxAgeMs: number;
}

export const DISTRIBUTE_CONFIG_FILE = 'distribute.yml';
const KNOWN_KEYS = ['replayMaxAge'];
const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const TTL_TEXT = `${ORIGIN_SEEN_TTL_MS / UNITS['d']!}d`;

function fail(file: string, message: string, fix: string): never {
  throw new DistributeConfigError(`${file}: ${message}\nFix: ${fix}`);
}

export function loadDistributeConfig(configDir: string): DistributeConfig {
  const file = join(configDir, DISTRIBUTE_CONFIG_FILE);
  if (!existsSync(file)) {
    return { replayMaxAgeMs: ORIGIN_SEEN_TTL_MS };
  }
  let parsed: unknown;
  try {
    parsed = yamlLoad(readFileSync(file, 'utf8'));
  } catch (error) {
    return fail(file, `not valid YAML (${(error as Error).message.split('\n')[0]}).`, 'fix the syntax, or delete the file to use the defaults.');
  }
  if (parsed === undefined || parsed === null) {
    return { replayMaxAgeMs: ORIGIN_SEEN_TTL_MS };
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail(file, 'the file must be a mapping (key: value lines).', `write for example "replayMaxAge: ${TTL_TEXT}".`);
  }
  const record = parsed as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!KNOWN_KEYS.includes(key)) {
      return fail(file, `unknown key '${key}' (known: ${KNOWN_KEYS.join(', ')}).`, `rename or remove '${key}'.`);
    }
  }
  const raw = record['replayMaxAge'];
  if (raw === undefined) {
    return { replayMaxAgeMs: ORIGIN_SEEN_TTL_MS };
  }
  const match = typeof raw === 'string' ? /^([1-9]\d{0,5})([mhd])$/.exec(raw.trim()) : null;
  if (match === null) {
    return fail(file, `replayMaxAge is ${JSON.stringify(raw)}, a duration such as 90m, 36h or 7d was expected.`, `write replayMaxAge: ${TTL_TEXT} (minutes m, hours h or days d; a whole number above 0).`);
  }
  const ms = Number(match[1]) * UNITS[match[2]!]!;
  if (ms > ORIGIN_SEEN_TTL_MS) {
    return fail(file, `replayMaxAge ${match[0]} is over the dedupe memory of the queue (${TTL_TEXT}): an entry between the two would run again once the queue forgot its id.`, `use ${TTL_TEXT} or less.`);
  }
  return { replayMaxAgeMs: ms };
}
