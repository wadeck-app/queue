import { describe, it, expect, vi } from 'vitest';
import type { ActionContext, EventEnvelope } from '@wadeck-app/queue-core';
import { createRemoteAction, remoteAction } from './remoteAction.js';
import type { MachineCall, MachineOutcome, MachineRunner } from './machineRunner.js';

const envelope: EventEnvelope = {
  id: 'wal-id',
  timestamp: '2026-01-02T03:04:05.000Z',
  event: 'task.status.changed',
  payload: { taskId: 'c4bd94c6', status: 'on-hold', note: 'a "quoted" \u00e9' },
  meta: { eventId: 'first-push' },
};

function context(over: Partial<ActionContext> = {}): ActionContext {
  return { signal: new AbortController().signal, subscriber: 'to-box', push: vi.fn(), ...over };
}

const ran = (over: Partial<Extract<MachineOutcome, { kind: 'ran' }>> = {}): MachineOutcome => ({ kind: 'ran', exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false, ...over });

function actionWith(outcome: MachineOutcome): { action: ReturnType<typeof createRemoteAction>; calls: MachineCall[] } {
  const calls: MachineCall[] = [];
  const runner: MachineRunner = { async run(call) { calls.push(call); return outcome; } };
  return { action: createRemoteAction(runner), calls };
}

const config = { to: 'thinkcentre', event: 'todo.task.updated', payload: { taskId: '{{ payload.taskId }}', status: '{{ payload.status }}', note: '{{ payload.note }}' } };
const validate = (c: Record<string, unknown>): string | undefined => remoteAction.validate(c, { event: 'x' });

describe('remote action: validate (when the configuration is loaded)', () => {
  it('accepts a peer, a literal event and a payload of templates', () => {
    expect(validate(config)).toBeUndefined();
    expect(validate({ to: 'box', event: 'a.b' })).toBeUndefined();
  });

  it.each([
    [{ event: 'a' }, /'with.to' is required/],
    [{ to: '', event: 'a' }, /'with.to' is required/],
    [{ to: '{{ payload.x }}', event: 'a' }, /literal peer/],
    [{ to: 'a b', event: 'a' }, /machine name, alias or uuid/],
    [{ to: 'box' }, /event name is required/],
    [{ to: 'box', event: '{{ payload.x }}' }, /literal event name/],
    [{ to: 'box', event: 'queue.dlq.added' }, /reserved/],
    [{ to: 'box', event: 'x'.repeat(65) }, /64 characters/],
    [{ to: 'box', event: 'a', extra: 1 }, /unknown field 'extra'/],
    [{ to: 'box', event: 'a', payload: 'text' }, /mapping of fields/],
    [{ to: 'box', event: 'a', payload: { x: '{{ nope' } }, /with\.payload/],
  ])('refuses %j', (bad, message) => {
    expect(validate(bad)).toMatch(message);
  });
});

describe('remote action: run', () => {
  it('runs queue push --stdin on the peer, the rendered payload on the stdin channel and never in the command text', async () => {
    const { action, calls } = actionWith(ran({ stdout: '[ok] pushed' }));
    const result = await action.run(config, envelope, context());
    expect(result).toEqual({ success: true, detail: "pushed 'todo.task.updated' to thinkcentre ([ok] pushed)" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.peer).toBe('thinkcentre');
    expect(calls[0]!.command).toBe('queue push todo.task.updated --stdin --cli-foreground');
    expect(JSON.parse(calls[0]!.stdin!)).toEqual({ taskId: 'c4bd94c6', status: 'on-hold', note: 'a "quoted" \u00e9' });
    expect(calls[0]!.command).not.toContain('c4bd94c6');
  });

  it('an event with no payload mapping sends an empty object', async () => {
    const { action, calls } = actionWith(ran());
    await action.run({ to: 'box', event: 'a.b' }, envelope, context());
    expect(calls[0]!.stdin).toBe('{}');
  });

  it('refuses a payload over what the stdin channel keeps, without calling machine', async () => {
    const { action, calls } = actionWith(ran());
    const result = await action.run({ to: 'box', event: 'a.b', payload: { a: '{{ payload.a }}', b: '{{ payload.b }}' } }, { ...envelope, payload: { a: 'x'.repeat(40 * 1024), b: 'y'.repeat(40 * 1024) } }, context());
    expect(result).toMatchObject({ success: false, permanent: true, error: expect.stringContaining('over 60000 bytes') });
    expect(calls).toEqual([]);
  });

  describe('what each machine outcome becomes', () => {
    it('not allowed: a retryable failure that carries the exact line the admin runs, with the JSON input declared', async () => {
      const { action } = actionWith({ kind: 'failed', code: 'refused:not-allowed', message: 'refused' });
      const result = await action.run(config, envelope, context());
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('machine admin allow thinkcentre --stdin json --stdin-max 64k --stdin-chars utf8-text -- queue push <e:name(dot)> --stdin --cli-foreground') });
      expect((result as { error: string }).error).toContain('queue plugin remote manifest --cli-foreground | machine batch-allow thinkcentre --manifest -');
      expect((result as { permanent?: true }).permanent).toBeUndefined();
    });

    it.each(['unknown-machine', 'usage', 'target-too-old', 'refused:input-too-large'])('%s will not work on a retry: permanent, straight to the dead letters', async (code) => {
      const result = await actionWith({ kind: 'failed', code, message: 'x' }).action.run(config, envelope, context());
      expect(result).toMatchObject({ success: false, permanent: true });
    });

    it('unreachable is retried (not permanent) and names the peer', async () => {
      const result = await actionWith({ kind: 'failed', code: 'unreachable', message: 'no answer from thinkcentre' }).action.run(config, envelope, context());
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('thinkcentre') });
      expect((result as { permanent?: true }).permanent).toBeUndefined();
    });

    it('a machine run that never answers says the event may have been pushed, so a retry can duplicate it', async () => {
      const result = await actionWith({ kind: 'timeout' }).action.run(config, envelope, context());
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('may or may not have been pushed') });
    });

    it('a push killed at the peer limit or cut by machine says the same, never success', async () => {
      for (const over of [{ timedOut: true, exitCode: null }, { truncated: true }]) {
        const result = await actionWith(ran(over)).action.run(config, envelope, context());
        expect(result).toMatchObject({ success: false, error: expect.stringContaining('may or may not have been pushed') });
      }
    });

    it('a non-zero exit of queue push on the peer is a failure with its first stderr line; an older queue gets the update fix', async () => {
      const failed = await actionWith(ran({ exitCode: 1, stderr: '[fail] daemon refused\nmore' })).action.run(config, envelope, context());
      expect(failed).toMatchObject({ success: false, error: expect.stringContaining('exited 1: [fail] daemon refused') });
      const old = await actionWith(ran({ exitCode: 1, stderr: 'Usage: queue push <event> <json>' })).action.run(config, envelope, context());
      expect(old).toMatchObject({ error: expect.stringContaining('queue cli update') });
    });
  });

  describe('a run the daemon gives up (its signal aborts)', () => {
    it('hands the signal to the runner so machine is stopped, and answers superseded when the push did not complete: the retry sends it', async () => {
      const controller = new AbortController();
      const seen: Array<AbortSignal | undefined> = [];
      const runner: MachineRunner = { async run(call) { seen.push(call.signal); controller.abort(); return { kind: 'timeout' }; } };
      const result = await createRemoteAction(runner).run(config, envelope, context({ signal: controller.signal }));
      expect(seen[0]).toBe(controller.signal);
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('superseded') });
    });

    it('a push that did complete is reported as done, so the retry does not send the event twice', async () => {
      const controller = new AbortController();
      const runner: MachineRunner = { async run() { controller.abort(); return ran({ stdout: '[ok] queued' }); } };
      const result = await createRemoteAction(runner).run(config, envelope, context({ signal: controller.signal }));
      expect(result).toMatchObject({ success: true });
    });
  });

  it('a misconfiguration found at run time is permanent and calls nothing', async () => {
    const { action, calls } = actionWith(ran());
    const result = await action.run({ to: 'box' }, envelope, context());
    expect(result).toMatchObject({ success: false, permanent: true, error: expect.stringContaining('misconfigured') });
    expect(calls).toEqual([]);
  });
});
