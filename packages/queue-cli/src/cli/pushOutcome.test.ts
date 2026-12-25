import { describe, it, expect } from 'vitest';
import { pushFailure } from './pushOutcome.js';

describe('pushFailure (the stderr line when a push did not go through, or null when it did)', () => {
  it.each(['queued', 'dispatched'] as const)('is null for %s', (status) => {
    expect(pushFailure({ status }, 'Event')).toBeNull();
  });

  it('keeps the existing wording for an aborted event and an aborted replay', () => {
    expect(pushFailure({ status: 'aborted', reason: 'hook rejected' }, 'Event')).toBe('[queue] Event aborted: hook rejected');
    expect(pushFailure({ status: 'aborted' }, 'Replay')).toBe('[queue] Replay aborted: unknown reason');
  });

  it('says a rejected push was not recorded, why, which clients the daemon accepts, and what to update', () => {
    const line = pushFailure({ status: 'rejected', reason: 'push protocol 2.0.0 is not accepted by this daemon (it accepts ^1.0.0): update the client', supported: '^1.0.0' }, 'Event');
    expect(line).toContain('[queue] Event rejected (nothing was recorded)');
    expect(line).toContain('push protocol 2.0.0 is not accepted');
    expect(line).toContain('^1.0.0');
    expect(line).toMatch(/update queue-cli/i);
  });

  it('still explains a rejected push whose daemon gave no reason', () => {
    expect(pushFailure({ status: 'rejected' }, 'Replay')).toContain('[queue] Replay rejected (nothing was recorded): unknown reason');
  });
});

describe('pushFailure with an origin id (protocol 1.8.0: the exactly-once of a relayed event)', () => {
  it('is fine when the daemon echoes the id, a first run or a duplicate', () => {
    expect(pushFailure({ status: 'queued', originId: 'o-1' }, 'Event', 'o-1')).toBeNull();
    expect(pushFailure({ status: 'queued', duplicate: true, originId: 'o-1', eventId: 'e-1' }, 'Event', 'o-1')).toBeNull();
  });

  it('fails loudly, with the fix, when the daemon ignored the id (it predates 1.8.0 and ran the event without the check)', () => {
    const line = pushFailure({ status: 'queued', subscriberCount: 1 }, 'Event', 'o-1');
    expect(line).toContain('WITHOUT the exactly-once check');
    expect(line).toContain('queue stop');
  });

  it('has nothing to say about a push that carried no origin id', () => {
    expect(pushFailure({ status: 'queued' }, 'Event')).toBeNull();
  });
});

describe('pushFailure with a replay (protocol 1.9.0: an old entry of a replicated log runs no subscriber)', () => {
  it('is fine when the daemon says it replayed', () => {
    expect(pushFailure({ status: 'queued', originId: 'o-1', replayed: true }, 'Event', 'o-1', true)).toBeNull();
  });

  it('fails loudly when the daemon ignored `replayed` (it predates 1.9.0 and ran the subscribers of an old event)', () => {
    const line = pushFailure({ status: 'queued', originId: 'o-1', subscriberCount: 2 }, 'Event', 'o-1', true);
    expect(line).toContain('predates push protocol 1.9.0');
    expect(line).toContain('subscribers');
    expect(line).toContain('queue stop');
  });

  it('a duplicate of a replayed entry is fine (nothing ran)', () => {
    expect(pushFailure({ status: 'queued', duplicate: true, originId: 'o-1', eventId: 'e-1' }, 'Event', 'o-1', true)).toBeNull();
  });
});
