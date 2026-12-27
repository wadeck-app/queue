import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { getErrorMessage } from '../util/errors.js';
import { appendLine } from '../storage-files/AppendLine.js';

/** How long an origin id is remembered: a late copy older than this is run again. */
export const ORIGIN_SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The longest origin id accepted: an id is a key of this set, not a payload. */
export const ORIGIN_ID_MAX_LENGTH = 200;

/** Why an origin id cannot be used, or undefined when it can. */
export function originIdProblem(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === '') {
    return `'originId' must be a non-empty string (the id of the event on the machine that first pushed it), got ${value === '' ? 'an empty string' : JSON.stringify(value) ?? typeof value}`;
  }
  if (value.length > ORIGIN_ID_MAX_LENGTH) {
    return `'originId' is ${value.length} characters long, the limit is ${ORIGIN_ID_MAX_LENGTH}`;
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    return "'originId' holds a control character";
  }
  return undefined;
}

export type OriginClaim = { claimed: true } | { claimed: false; eventId: string | undefined };

interface Seen { ts: number; eventId: string | undefined }

export interface OriginSeenOptions {
  ttlMs?: number;
  now?: () => number;
  onDiagnostic?: (diagnostic: { source: string; level?: 'info' | 'warn'; message: string }) => void;
}

/**
 * The origin ids already run on this machine, for the exactly-once of a relayed event: the network delivers an event at least once, a second copy of
 * the same origin id must not run the subscribers a second time. One ndjson line per id (`{ id, ts, eventId }`), loaded whole at start (ids older than the
 * ttl are dropped and the file is rewritten without them), kept in memory afterwards. `claim` is synchronous: two pushes of one id arriving together
 * cannot both win. A claim that did not end in a recorded event is given back with `release`.
 */
export class OriginSeenStore {
  private readonly seen = new Map<string, Seen>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(private readonly file: string, private readonly options: OriginSeenOptions = {}) {
    this.ttlMs = options.ttlMs ?? ORIGIN_SEEN_TTL_MS;
    this.now = options.now ?? Date.now;
    this.load();
  }

  /** True when this call owns the id and must run the event; false when it was already claimed, with the event id of that first run (undefined while it is still being recorded). */
  claim(originId: string): OriginClaim {
    const known = this.seen.get(originId);
    if (known !== undefined) {
      if (this.now() - known.ts <= this.ttlMs) {
        return { claimed: false, eventId: known.eventId };
      }
      this.seen.delete(originId);
    }
    this.seen.set(originId, { ts: this.now(), eventId: undefined });
    return { claimed: true };
  }

  /** The event was recorded under `eventId`: the claim becomes permanent (written to the file; a file that cannot be written is said, the id stays known until the next restart). */
  commit(originId: string, eventId: string): void {
    const entry = this.seen.get(originId);
    const ts = entry?.ts ?? this.now();
    this.seen.set(originId, { ts, eventId });
    try {
      appendLine(this.file, `${JSON.stringify({ id: originId, ts, eventId })}\n`);
    } catch (err) {
      this.options.onDiagnostic?.({ source: 'OriginSeenStore', level: 'warn', message: `the origin id ${originId} could not be written to ${this.file}: ${getErrorMessage(err)}. It is remembered until the daemon restarts only: a copy of the event arriving after a restart would run again. Fix: check that the folder is writable.` });
    }
  }

  /** The push failed before anything was recorded: the id is free again, so the sender's retry runs. */
  release(originId: string): void {
    const entry = this.seen.get(originId);
    if (entry !== undefined && entry.eventId === undefined) {
      this.seen.delete(originId);
    }
  }

  get size(): number {
    return this.seen.size;
  }

  private load(): void {
    if (!existsSync(this.file)) {
      return;
    }
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf-8');
    } catch (err) {
      throw new Error(`cannot read ${this.file}: ${getErrorMessage(err)}. Without it a relayed event could run twice, so the daemon does not start. Fix: check its permissions, or delete it to forget every origin id.`, { cause: err });
    }
    const limit = this.now() - this.ttlMs;
    let dropped = 0;
    for (const line of raw.split('\n')) {
      if (line.trim() === '') {
        continue;
      }
      try {
        const row = JSON.parse(line) as { id?: unknown; ts?: unknown; eventId?: unknown };
        if (typeof row.id !== 'string' || typeof row.ts !== 'number') {
          dropped++;
          continue;
        }
        if (row.ts < limit) {
          dropped++;
          continue;
        }
        this.seen.set(row.id, { ts: row.ts, eventId: typeof row.eventId === 'string' ? row.eventId : undefined });
      } catch {
        // A line cut short by a crash: it is lost, the sender's copy of that one event may run again
        dropped++;
      }
    }
    if (dropped > 0) {
      this.rewrite();
    }
  }

  private rewrite(): void {
    const lines = [...this.seen.entries()].map(([id, entry]) => JSON.stringify({ id, ts: entry.ts, eventId: entry.eventId }));
    const temp = `${this.file}.tmp`;
    try {
      writeFileSync(temp, lines.length === 0 ? '' : `${lines.join('\n')}\n`, 'utf-8');
      renameSync(temp, this.file);
    } catch (err) {
      this.options.onDiagnostic?.({ source: 'OriginSeenStore', level: 'warn', message: `${this.file} could not be compacted (${getErrorMessage(err)}); expired origin ids stay in it until the next start.` });
    }
  }
}
