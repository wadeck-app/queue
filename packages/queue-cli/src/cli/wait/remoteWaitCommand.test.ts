import { describe, it, expect } from 'vitest';
import type { FollowRemoteDeps, FollowRemoteOptions, FollowRemoteResult } from '@wadeck-app/plugin-remote';
import { WAIT_EXIT, type EventWaitOptions } from './eventWaitCommand.js';
import { REMOTE_START_MARGIN_SECONDS, remoteWaitCommand } from './remoteWaitCommand.js';
import { parseEventWaitArgs } from './eventWaitArgs.js';

const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const options: EventWaitOptions = { targets: [{ event: 'task.done', whens: ['payload.taskId=abc'] }], mode: 'any', sinceMs: NOW, remote: 'box', timeoutMs: 120_000, pollMs: 500, json: false };

function run(over: Partial<EventWaitOptions>, result: FollowRemoteResult): Promise<{ code: number; out: string; err: string; followed: FollowRemoteOptions[]; warn: FollowRemoteDeps['warn'] }> {
  const followed: FollowRemoteOptions[] = [];
  let out = '';
  let err = '';
  const deps = {
    follow: async (followOptions: FollowRemoteOptions) => { followed.push(followOptions); return result; },
    runner: { run: async () => ({ kind: 'timeout' as const }) },
    now: () => NOW,
    sleep: async () => undefined,
    io: { stdout: { write: (s: string) => { out += s; } }, stderr: { write: (s: string) => { err += s; } } },
    pid: 4242,
  };
  return remoteWaitCommand({ ...options, ...over }, deps).then((code) => ({ code, out, err, followed, warn: () => undefined }));
}

const entry = { eventId: '3f2b1c9e-0d4a-4a53-9c1e-5b7d2a8f6e10', event: 'task.done', ts: '2026-11-29T12:00:05.000Z', payload: { taskId: 'abc' } };

describe('remoteWaitCommand', () => {
  it('a match prints what a local wait prints, with the peer, and exits 0', async () => {
    const r = await run({}, { kind: 'matched', entry });
    expect(r.code).toBe(WAIT_EXIT.MATCHED);
    expect(r.out).toBe(`[ok] task.done at 2026-11-29T12:00:05.000Z (eventId ${entry.eventId}) on box\n{"taskId":"abc"}\n`);
  });

  it('--json prints the entry with the peer', async () => {
    const r = await run({ json: true }, { kind: 'matched', entry });
    expect(JSON.parse(r.out)).toEqual({ matched: true, remote: 'box', entry });
  });

  it('asks the peer for the event, the filters, the cursor, the whole timeout and a name of its own', async () => {
    const r = await run({ afterId: entry.eventId }, { kind: 'timeout' });
    expect(r.followed[0]).toMatchObject({ peer: 'box', event: 'task.done', whens: ['payload.taskId=abc'], afterId: entry.eventId, name: 'remote.4242', timeoutMs: 120_000 });
  });

  it('keeps the name the user gave', async () => {
    const r = await run({ name: 'agent.todo-done' }, { kind: 'timeout' });
    expect(r.followed[0]!.name).toBe('agent.todo-done');
  });

  it('turns --since into seconds back from now plus the margin the first slice needs to reach the peer', async () => {
    const r = await run({ sinceMs: NOW - 5 * 60_000 }, { kind: 'timeout' });
    expect(r.followed[0]!.sinceSeconds).toBe(300 + REMOTE_START_MARGIN_SECONDS);
    const none = await run({}, { kind: 'timeout' });
    expect(none.followed[0]!.sinceSeconds).toBe(REMOTE_START_MARGIN_SECONDS);
  });

  it('a timeout exits 2 and says no event was recorded on the peer', async () => {
    const r = await run({}, { kind: 'timeout' });
    expect(r.code).toBe(WAIT_EXIT.TIMEOUT);
    expect(r.err).toContain('[timeout] No task.done was recorded on box within 120s.');
  });

  it('a timeout while the peer was unreachable says so and how to check, never "no event"', async () => {
    const r = await run({ json: true }, { kind: 'timeout', unreachable: 'no answer from box' });
    expect(r.code).toBe(WAIT_EXIT.TIMEOUT);
    expect(r.err).toContain('could not be reached');
    expect(r.err).toContain('machine ping box');
    expect(JSON.parse(r.out)).toMatchObject({ matched: false, timedOut: true, remote: 'box', unreachable: 'no answer from box' });
  });

  it('a failure exits 1 with its message (a usage error exits 4)', async () => {
    const failed = await run({}, { kind: 'failed', failure: 'not-allowed', message: 'box does not allow this command yet' });
    expect(failed.code).toBe(1);
    expect(failed.err).toContain('[fail] box does not allow this command yet');
    const usage = await run({}, { kind: 'failed', failure: 'usage', message: 'bad --when' });
    expect(usage.code).toBe(WAIT_EXIT.USAGE);
  });
});

describe('--remote in the arguments', () => {
  const NOW_MS = Date.parse('2026-11-29T12:00:00.000Z');

  it('is carried to the options', () => {
    expect(parseEventWaitArgs(['task.done', '--remote', 'thinkcentre'], NOW_MS)).toMatchObject({ ok: true, options: { remote: 'thinkcentre' } });
  });

  it.each([
    [['a', 'b', '--remote', 'box'], 'several events'],
    [['dep.*', '--remote', 'box'], 'the pattern'],
    [['a', '--all', '--remote', 'box'], '--all'],
    [['a', '--strict', '--remote', 'box'], '--strict'],
  ])('refuses %j because %s is not supported, never waiting here instead', (args, what) => {
    const parsed = parseEventWaitArgs(args, NOW_MS);
    expect(parsed).toMatchObject({ ok: false, message: expect.stringContaining(what) });
  });

  it.each(['a b', '-x', '', 'x'.repeat(65)])('refuses the peer %j', (peer) => {
    expect(parseEventWaitArgs(['a', '--remote', peer], NOW_MS).ok).toBe(false);
  });

  it('refuses an event name over the 64 characters the peer entry types', () => {
    expect(parseEventWaitArgs(['x'.repeat(65), '--remote', 'box'], NOW_MS)).toMatchObject({ ok: false, message: expect.stringContaining('64 characters') });
  });
});

describe('--remote checks what the commands for the peer need, before the first slice', () => {
  const NOW_MS = Date.parse('2026-11-29T12:00:00.000Z');

  it('a cursor that is not an event id (a UUID) is refused at once', () => {
    expect(parseEventWaitArgs(['a', '--remote', 'box', '--after-id', 'abc'], NOW_MS)).toMatchObject({ ok: false, message: expect.stringContaining('not an event id') });
  });

  it('a filter a peer entry cannot type is refused at once', () => {
    expect(parseEventWaitArgs(['a', '--when', 'payload.a!=b', '--remote', 'box'], NOW_MS)).toMatchObject({ ok: false, message: expect.stringContaining('cannot be sent to a peer') });
  });
});
