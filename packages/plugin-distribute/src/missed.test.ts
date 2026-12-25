import { describe, expect, it } from 'vitest';
import { ageText, missedText } from './missed.js';

const NOW = Date.parse('2026-12-25T12:00:00Z');
describe('ageText', () => {
  it.each([
    ['2026-12-22T12:00:00Z', '3d'],
    ['2026-12-25T07:00:00Z', '5h'],
    ['2026-12-25T11:48:00Z', '12m'],
    ['2026-12-25T11:59:50Z', '<1m'],
    ['not a date', '?'],
  ])('%s is %s', (ts, expected) => expect(ageText(NOW, ts)).toBe(expected));
});

describe('missedText', () => {
  it('says there is nothing, as a fact', () => expect(missedText([], NOW)).toBe('[ok] no event was recorded as replayed in the last 7 days.\n'));
  it('lists age, event and id, and says how to run one', () => {
    const text = missedText([{ eventId: 'e-1', event: 'on.a', ts: '2026-12-24T12:00:00Z' }], NOW);
    expect(text).toContain('[warn] 1 event recorded as replayed');
    expect(text).toContain('  1d  on.a  e-1');
    expect(text).toContain('queue replay <eventId>');
  });
});
