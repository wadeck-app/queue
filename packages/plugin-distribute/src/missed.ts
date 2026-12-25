// `queue plugin distribute missed`: the entries this node recorded as replayed (an old event seen again: in the history, no subscriber ran) in the last 7 days.
export interface MissedRow {
  eventId: string;
  event: string;
  /** ISO time the node recorded it. */
  ts: string;
}

const UNITS: Array<[string, number]> = [['d', 86_400_000], ['h', 3_600_000], ['m', 60_000]];

/** "3d", "5h", "12m", "<1m": how long ago. */
export function ageText(nowMs: number, ts: string): string {
  const age = nowMs - Date.parse(ts);
  if (!Number.isFinite(age)) {
    return '?';
  }
  for (const [unit, size] of UNITS) {
    if (age >= size) {
      return `${Math.floor(age / size)}${unit}`;
    }
  }
  return '<1m';
}

/** The text printed for the rows (newest first as given). */
export function missedText(rows: readonly MissedRow[], nowMs: number): string {
  if (rows.length === 0) {
    return '[ok] no event was recorded as replayed in the last 7 days.\n';
  }
  const lines = rows.map((row) => `${ageText(nowMs, row.ts).padStart(4)}  ${row.event}  ${row.eventId}`);
  return [
    `[warn] ${rows.length} event${rows.length === 1 ? '' : 's'} recorded as replayed in the last 7 days: no subscriber ran for them.`,
    ' age  event  eventId',
    ...lines,
    "To run one: queue replay <eventId>",
    '',
  ].join('\n');
}
