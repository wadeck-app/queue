import { describe, expect, it, vi } from 'vitest';
import type { ActionContext, EventEnvelope } from '@wadeck-app/queue-core';
import { createDistributeAction } from './distributeAction.js';
import type { DistributeCall, DistributeOutcome, DistributeRunner } from './distributeRunner.js';

const envelope: EventEnvelope = {
  id: 'wal-id',
  timestamp: '2026-01-02T03:04:05.000Z',
  event: 'task.status.changed',
  payload: { taskId: 'c4bd94c6', note: 'a "quoted" é' },
  meta: { eventId: 'first-push' },
};

const context = (over: Partial<ActionContext> = {}): ActionContext => ({ signal: new AbortController().signal, subscriber: 'to-all', push: vi.fn(), ...over });

function actionWith(outcome: DistributeOutcome): { action: ReturnType<typeof createDistributeAction>; calls: DistributeCall[] } {
  const calls: DistributeCall[] = [];
  const runner: DistributeRunner = { async run(call) { calls.push(call); return outcome; } };
  return { action: createDistributeAction(runner), calls };
}

const config = { event: 'todo.task.updated', payload: { taskId: '{{ payload.taskId }}', note: '{{ payload.note }}' } };
const validate = (c: Record<string, unknown>): string | undefined => actionWith({ kind: 'timeout' }).action.validate(c, { event: 'x' });

describe('distribute action: validate', () => {
  it('accepts a literal event and a payload of templates', () => {
    expect(validate(config)).toBeUndefined();
    expect(validate({ event: 'a.b' })).toBeUndefined();
  });

  it.each([
    [{}, /event name is required/],
    [{ event: '{{ payload.x }}' }, /literal event name/],
    [{ event: 'queue.dlq.added' }, /reserved/],
    [{ event: 'x'.repeat(65) }, /64 characters/],
    [{ event: 'a', to: 'box' }, /unknown field 'to'.*every node/],
    [{ event: 'a', payload: 'text' }, /mapping of fields/],
    [{ event: 'a', payload: { x: '{{ nope' } }, /with\.payload/],
  ])('refuses %j', (bad, message) => {
    expect(validate(bad)).toMatch(message);
  });
});

describe('distribute action: run', () => {
  it('proposes the typed command, the rendered payload on stdin and never in the text', async () => {
    const { action, calls } = actionWith({ kind: 'proposed', proposalId: 'p-9' });
    const result = await action.run(config, envelope, context());
    expect(result).toEqual({ success: true, detail: "proposed 'todo.task.updated' to the network (proposal p-9)" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe('<@queue> push todo.task.updated --stdin --from-machine-log --apply-schema 1 --cli-foreground');
    expect(calls[0]!.command).not.toContain('c4bd94c6');
    expect(JSON.parse(calls[0]!.stdin)).toEqual({ taskId: 'c4bd94c6', note: 'a "quoted" é' });
  });

  it('refuses a payload over 6000 bytes for good, before anything is proposed', async () => {
    const { action, calls } = actionWith({ kind: 'proposed' });
    const big = { event: 'a.b', payload: { text: 'x'.repeat(6100) } };
    const result = await action.run(big, envelope, context());
    expect(result).toMatchObject({ success: false, permanent: true });
    expect((result as { error: string }).error).toContain('send an id');
    expect(calls).toHaveLength(0);
  });

  it('a failure of machine says its code and sentence, and is retried', async () => {
    const { action } = actionWith({ kind: 'failed', code: 'denied', message: 'not allowed to propose\nsecond line' });
    const result = await action.run(config, envelope, context());
    expect(result).toEqual({ success: false, error: 'machine distribute failed (denied): not allowed to propose' });
  });

  it('a timeout warns that a retry may propose twice', async () => {
    const { action } = actionWith({ kind: 'timeout' });
    const result = await action.run(config, envelope, context());
    expect((result as { error: string }).error).toContain('a retry can propose it a second time');
  });

  it('an aborted run that did not finish is reported as superseded, one that proposed stays done', async () => {
    const controller = new AbortController();
    controller.abort();
    const timedOut = await actionWith({ kind: 'timeout' }).action.run(config, envelope, context({ signal: controller.signal }));
    expect((timedOut as { error: string }).error).toContain('superseded');
    const done = await actionWith({ kind: 'proposed' }).action.run(config, envelope, context({ signal: controller.signal }));
    expect(done).toMatchObject({ success: true });
  });

  it('a configuration that skipped validation is refused at run time, for good', async () => {
    const { action, calls } = actionWith({ kind: 'proposed' });
    const result = await action.run({ event: 'queue.x' }, envelope, context());
    expect(result).toMatchObject({ success: false, permanent: true });
    expect(calls).toHaveLength(0);
  });
});
