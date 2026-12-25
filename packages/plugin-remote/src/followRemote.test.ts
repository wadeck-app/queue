import { describe, it, expect } from 'vitest';
import { followRemote, type FollowRemoteOptions } from './followRemote.js';
import type { MachineCall, MachineOutcome, MachineRunner } from './machineRunner.js';

const ID_A = '3f2b1c9e-0d4a-4a53-9c1e-5b7d2a8f6e10';
const ID_B = '11111111-1111-4111-8111-111111111111';
const options: FollowRemoteOptions = { peer: 'box', event: 'task.done', whens: ['payload.taskId=abc'], sinceSeconds: 1800, name: 'remote.box', timeoutMs: 180_000 };

const ran = (over: Partial<Extract<MachineOutcome, { kind: 'ran' }>>): MachineOutcome => ({ kind: 'ran', exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, ...over });
const matched = (eventId: string): MachineOutcome => ran({ stdout: JSON.stringify({ matched: true, entry: { eventId, event: 'task.done', ts: '2026-11-29T10:00:00.000Z', payload: { taskId: 'abc' } } }) });
const sliceTimeout = (): MachineOutcome => ran({ exitCode: 2, stdout: JSON.stringify({ matched: false, timedOut: true }) });

function harness(script: MachineOutcome[]): { calls: MachineCall[]; warnings: string[]; sleeps: number[]; deps: Parameters<typeof followRemote>[1] } {
  const calls: MachineCall[] = [];
  const warnings: string[] = [];
  const sleeps: number[] = [];
  const clock = { now: 0 };
  let index = 0;
  const runner: MachineRunner = {
    async run(call) {
      calls.push(call);
      const outcome = script[Math.min(index++, script.length - 1)]!;
      // A slice that ends without a match took its whole length
      clock.now += outcome.kind === 'ran' && outcome.exitCode === 2 ? 50_000 : 1_000;
      return outcome;
    },
  };
  return { calls, warnings, sleeps, deps: { runner, now: () => clock.now, sleep: async (ms) => { sleeps.push(ms); clock.now += ms; }, warn: (line) => { warnings.push(line); } } };
}

describe('followRemote', () => {
  it('returns the event of the first slice that matches, asking for a 50 s slice of queue wait on the peer', async () => {
    const h = harness([matched(ID_A)]);
    const result = await followRemote(options, h.deps);
    expect(result).toMatchObject({ kind: 'matched', entry: { eventId: ID_A } });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ peer: 'box', command: 'queue wait task.done --when payload.taskId=abc --since 1800s --timeout 50s --name remote.box --json --cli-foreground' });
    expect(h.calls[0]!.stdin).toBeUndefined();
  });

  it('goes on with the next slice when a slice ends without a match, up to the whole timeout, then times out', async () => {
    const h = harness([sliceTimeout()]);
    const result = await followRemote({ ...options, timeoutMs: 120_000 }, h.deps);
    expect(result).toEqual({ kind: 'timeout' });
    expect(h.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('shortens the last slice to what remains of the timeout', async () => {
    const h = harness([sliceTimeout()]);
    await followRemote({ ...options, timeoutMs: 70_000 }, h.deps);
    expect(h.calls.map((call) => /--timeout (\d+)s/.exec(call.command)![1])).toEqual(['50', '20']);
  });

  it('widens the window of each slice by the time already spent, so what the peer records between two slices is still inside it', async () => {
    const h = harness([sliceTimeout()]);
    await followRemote({ ...options, sinceSeconds: 10, timeoutMs: 120_000 }, h.deps);
    expect(h.calls.map((call) => /--since (\d+)s/.exec(call.command)![1])).toEqual(['10', '60', '110']);
  });

  it('passes the cursor the caller gave in every slice', async () => {
    const h = harness([matched(ID_B)]);
    await followRemote({ ...options, afterId: ID_A }, h.deps);
    expect(h.calls[0]!.command).toContain(`--after-id ${ID_A}`);
  });

  it('never hands back the event of the cursor (a peer that ignored it): it is skipped and the wait goes on', async () => {
    const h = harness([matched(ID_A), matched(ID_B)]);
    const result = await followRemote({ ...options, afterId: ID_A }, h.deps);
    expect(result).toMatchObject({ kind: 'matched', entry: { eventId: ID_B } });
    expect(h.calls).toHaveLength(2);
  });

  describe('the peer cannot be reached', () => {
    it('waits with a growing delay, says so once, and finds the event when the peer answers again', async () => {
      const h = harness([{ kind: 'failed', code: 'unreachable', message: 'could not connect to box' }, { kind: 'failed', code: 'unreachable', message: 'could not connect to box' }, matched(ID_A)]);
      const result = await followRemote(options, h.deps);
      expect(result).toMatchObject({ kind: 'matched' });
      expect(h.sleeps).toEqual([5_000, 10_000]);
      expect(h.warnings).toHaveLength(1);
      expect(h.warnings[0]).toContain('box is not reachable');
    });

    it('ends in a timeout that remembers why, never a silent success', async () => {
      const h = harness([{ kind: 'failed', code: 'unreachable', message: 'no answer from box' }]);
      const result = await followRemote({ ...options, timeoutMs: 60_000 }, h.deps);
      expect(result).toMatchObject({ kind: 'timeout', unreachable: expect.stringContaining('no answer') });
    });

    it('a machine run that never answers (local timeout) is retried like an unreachable peer', async () => {
      const h = harness([{ kind: 'timeout' }, matched(ID_A)]);
      expect(await followRemote(options, h.deps)).toMatchObject({ kind: 'matched' });
      expect(h.warnings[0]).toContain('not reachable');
    });
  });

  describe('failures that retrying cannot fix', () => {
    it('refused:not-allowed says which entries the admin signs, with the path of each filter in the entry', async () => {
      const h = harness([{ kind: 'failed', code: 'refused:not-allowed', message: 'refused by box' }]);
      const result = await followRemote(options, h.deps);
      expect(result).toMatchObject({ kind: 'failed', failure: 'not-allowed' });
      const message = (result as { message: string }).message;
      expect(message).toContain('machine admin allow box -- queue wait <e:name(dot)> --when payload.taskId=<v:name(dot)> --since <d:duration(1,31536000)> --timeout');
      expect(message).toContain('--after-id <a:uuid>');
      expect(message).toContain('queue plugin remote manifest --when payload.taskId --cli-foreground | machine batch-allow box --manifest -');
      // Entries signed for one shell do not cover a run in another: the refusal says where the shell comes from and how to set it
      expect(message).toContain("machine peer connect box --shell sh|bash|ps|cmd");
      // Refused at once first, then once more as a request held for the admin of the peer (which refuses again here): never a third time
      expect(h.calls).toHaveLength(2);
      expect(h.calls[0]!.hold).toBeUndefined();
      expect(h.calls[1]!.hold).toMatchObject({ ms: expect.any(Number) });
    });

    it.each([
      ['unknown-machine', 'machine peer list'],
      ['target-too-old', 'machine cli update'],
    ])('%s gives its own fix', async (code, fix) => {
      const result = await followRemote(options, harness([{ kind: 'failed', code, message: 'x' }]).deps);
      expect(result).toMatchObject({ kind: 'failed', failure: 'error', message: expect.stringContaining(fix) });
    });

    it('a truncated answer is refused instead of parsed', async () => {
      const result = await followRemote(options, harness([ran({ truncated: true, stdout: '{"matched":tr' })]).deps);
      expect(result).toMatchObject({ kind: 'failed', message: expect.stringContaining('cut by machine') });
    });

    it('an exit 4 of queue on the peer (an older queue without the cursor) tells to update it', async () => {
      const result = await followRemote(options, harness([ran({ exitCode: 4, stderr: 'unknown option --after-id for queue wait' })]).deps);
      expect(result).toMatchObject({ kind: 'failed', failure: 'usage', message: expect.stringContaining('queue cli update') });
    });

    it('an answer that is not the JSON of queue wait is refused with the fix', async () => {
      const result = await followRemote(options, harness([ran({ stdout: 'hello' })]).deps);
      expect(result).toMatchObject({ kind: 'failed', message: expect.stringContaining('not the JSON of') });
    });

    it('a --when that cannot be typed is a usage error before anything is sent', async () => {
      const h = harness([matched(ID_A)]);
      const result = await followRemote({ ...options, whens: ['payload.x=a b'] }, h.deps);
      expect(result).toMatchObject({ kind: 'failed', failure: 'usage' });
      expect(h.calls).toEqual([]);
    });
  });

  it('a name still held by a wait of the peer (exit 4, seen on a real peer) is retried after a delay, not reported as a usage error', async () => {
    const h = harness([ran({ exitCode: 4, stderr: "[fail] --name 'remote.box' is already used by a live wait (pid 1): each concurrent wait needs its own name." }), matched(ID_A)]);
    expect(await followRemote(options, h.deps)).toMatchObject({ kind: 'matched' });
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toContain('still holds a wait named remote.box');
    expect(h.sleeps.length).toBeGreaterThan(0);
  });

  it('a command killed at the peer limit is said once and retried with the same cursor', async () => {
    const h = harness([ran({ timedOut: true, exitCode: null }), matched(ID_A)]);
    expect(await followRemote(options, h.deps)).toMatchObject({ kind: 'matched' });
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toContain('time limit');
  });
});

describe('followRemote: a peer that kills its commands at once', () => {
  it('waits between two slices instead of starting one machine run after another', async () => {
    const h = harness([ran({ timedOut: true, exitCode: null })]);
    await followRemote({ ...options, timeoutMs: 20_000 }, h.deps);
    expect(h.sleeps.length).toBeGreaterThan(0);
    expect(h.calls.length).toBeLessThan(6);
  });
});

describe('followRemote: a long window', () => {
  it('a window over what 6 digits of seconds spell goes in minutes, so a 30-day --since is not refused', async () => {
    const h = harness([matched(ID_A)]);
    const result = await followRemote({ ...options, sinceSeconds: 30 * 86_400 }, h.deps);
    expect(result).toMatchObject({ kind: 'matched' });
    expect(h.calls[0]!.command).toContain('--since 43200m');
  });
});

describe('followRemote: a peer that does not allow the command yet', () => {
  it('asks its admin once with a held request, says so, and goes on when it is approved', async () => {
    const h = harness([{ kind: 'failed', code: 'refused:not-allowed', message: 'refused by box' }, matched(ID_A)]);
    const result = await followRemote(options, h.deps);
    expect(result).toMatchObject({ kind: 'matched', entry: { eventId: ID_A } });
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.command).toBe(h.calls[0]!.command);
    expect(h.calls[1]!.hold!.why).toContain('queue wait task.done --remote');
    expect(h.calls[1]!.timeoutMs).toBeGreaterThan(h.calls[1]!.hold!.ms);
    expect(h.warnings[0]).toContain('is held for its admin');
  });

  it('holds for at most an hour, and never longer than what remains of the wait', async () => {
    const long = harness([{ kind: 'failed', code: 'refused:not-allowed', message: 'x' }, matched(ID_A)]);
    await followRemote({ ...options, timeoutMs: 7_200_000 }, long.deps);
    expect(long.calls[1]!.hold!.ms).toBe(3_600_000);
    const short = harness([{ kind: 'failed', code: 'refused:not-allowed', message: 'x' }, matched(ID_A)]);
    await followRemote({ ...options, timeoutMs: 90_000 }, short.deps);
    expect(short.calls[1]!.hold!.ms).toBeLessThanOrEqual(90_000);
  });

  it('a refusal that comes back after the admin looked at it ends the wait with the exact lines to sign, no third request', async () => {
    const h = harness([{ kind: 'failed', code: 'refused:not-allowed', message: 'x' }, { kind: 'failed', code: 'denied', message: 'the owner refused it' }]);
    const result = await followRemote(options, h.deps);
    expect(result).toMatchObject({ kind: 'failed', failure: 'error', message: expect.stringContaining('the owner refused it') });
    expect(h.calls).toHaveLength(2);
  });
});

describe('followRemote: what machine said when the held request ended', () => {
  it('a held request that ends refused tells why (machine says what happened to it), next to the lines to sign', async () => {
    const h = harness([{ kind: 'failed', code: 'refused:not-allowed', message: 'x' }, { kind: 'failed', code: 'refused:not-allowed', message: 'refused: the request expired' }]);
    const result = await followRemote(options, h.deps);
    expect((result as { message: string }).message).toContain('the request held for its admin ended with: refused: the request expired');
  });
});
