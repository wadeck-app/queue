import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createQueueService } from './QueueService.js';
import { createActionRegistry } from '../actions/createActionRegistry.js';
import type { ActionPlugin } from '../actions/ActionPlugin.js';
import { Wal } from '../storage-queues/Wal.js';
import { HistoryReader } from '../storage-logs/HistoryReader.js';
import { listDlqEntries } from '../operations/operations.js';
import { ConfigLoader } from '../config/ConfigLoader.js';
import { waitFor } from '../operations/waitFor.testUtil.js';

// `disabled: true` in subscribers.yml: the daemon dispatches nothing to that subscriber (no WAL entry, so no retry and no dead letter) and the history says why.
let configDir: string;
let projectDir: string;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'queue-disabled-config-'));
  projectDir = mkdtempSync(join(tmpdir(), 'queue-disabled-project-'));
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const FILE = [
  'subscribers:',
  '  onA:',
  '    - { type: action, name: on, action: tagged, with: { tag: on } }',
  '    - { type: action, name: off, action: tagged, disabled: true, disabledReason: live tests of task-owner, with: { tag: off } }',
  '    - { type: action, name: off-no-reason, action: tagged, disabled: true, with: { tag: off-no-reason } }',
  '',
].join('\n');

function taggedPlugin(): { plugin: ActionPlugin; runs: string[] } {
  const runs: string[] = [];
  const plugin: ActionPlugin = {
    name: 'tagged',
    validate: () => undefined,
    run: (config) => {
      runs.push(String(config['tag']));
      return Promise.resolve({ success: true });
    },
  };
  return { plugin, runs };
}

describe('a disabled subscriber', () => {
  it('is not run, has no WAL entry (so nothing to retry, nothing for the DLQ), and the subscribers that are on still run', async () => {
    writeFileSync(join(configDir, 'subscribers.yml'), FILE);
    const { plugin, runs } = taggedPlugin();
    const service = createQueueService(configDir, { actions: createActionRegistry([plugin]) });

    const response = await service.commands.push({ event: 'onA', payload: {}, cwd: projectDir, protocol: '1.3.0' } as never);
    await waitFor('the dispatches to finish', () => service.isIdle());

    expect(response).toMatchObject({ status: 'queued', subscriberCount: 1 });
    expect(runs).toEqual(['on']);
    expect(new Wal(join(configDir, 'wal.ndjson')).readAll().map((entry) => entry.subscriberId)).toEqual(['on']);
    expect(listDlqEntries(configDir)).toEqual([]);
  });

  it('is recorded in the history as skipped, with its reason when the file gives one: never a silent loss', async () => {
    writeFileSync(join(configDir, 'subscribers.yml'), FILE);
    const { plugin } = taggedPlugin();
    const service = createQueueService(configDir, { actions: createActionRegistry([plugin]) });

    await service.commands.push({ event: 'onA', payload: {}, cwd: projectDir, protocol: '1.3.0' } as never);
    await waitFor('the dispatches to finish', () => service.isIdle());

    const [entry] = new HistoryReader(join(configDir, 'history')).read({ event: 'onA' });
    const skipped = entry!.subscribers.filter((outcome) => outcome.status === 'filtered');
    expect(skipped).toEqual([
      expect.objectContaining({ subscriberId: 'off', status: 'filtered', disabled: true, disabledReason: 'live tests of task-owner' }),
      expect.objectContaining({ subscriberId: 'off-no-reason', status: 'filtered', disabled: true }),
    ]);
    expect(skipped[1]).not.toHaveProperty('disabledReason');
    // Not a `when` miss: no filter is claimed
    expect(skipped[0]!.filter).toBeUndefined();
    expect(entry!.subscribers.find((outcome) => outcome.subscriberId === 'on')).toMatchObject({ status: 'success' });
  });

  it('the push of an event whose only subscriber is disabled records it and dispatches nothing, and the daemon is idle', async () => {
    writeFileSync(join(configDir, 'subscribers.yml'), 'subscribers:\n  onB:\n    - { type: action, name: only, action: tagged, disabled: true, with: { tag: only } }\n');
    const { plugin, runs } = taggedPlugin();
    const service = createQueueService(configDir, { actions: createActionRegistry([plugin]) });

    await service.commands.push({ event: 'onB', payload: {}, cwd: projectDir, protocol: '1.3.0' } as never);

    expect(runs).toEqual([]);
    expect(service.isIdle()).toBe(true);
    const [entry] = new HistoryReader(join(configDir, 'history')).read({ event: 'onB' });
    expect(entry!.subscribers).toEqual([expect.objectContaining({ subscriberId: 'only', status: 'filtered', disabled: true })]);
  });

  it('is listed with disabled and its reason', () => {
    writeFileSync(join(configDir, 'subscribers.yml'), FILE);
    const subscribers = new ConfigLoader(configDir).getSubscribers('onA', projectDir);
    expect(subscribers.map((sub) => [sub.subscriberId, sub.disabled, sub.disabledReason])).toEqual([
      ['on', undefined, undefined],
      ['off', true, 'live tests of task-owner'],
      ['off-no-reason', true, undefined],
    ]);
  });

  it('a reason without disabled: true is refused when the file loads, naming the file and the key', () => {
    writeFileSync(join(configDir, 'subscribers.yml'), 'subscribers:\n  onA:\n    - { type: action, name: x, action: tagged, disabledReason: because }\n');
    expect(() => new ConfigLoader(configDir).getSubscribers('onA', projectDir)).toThrow(/disabledReason' but is not disabled[\s\S]*subscribers\.yml|subscribers\.yml[\s\S]*disabledReason' but is not disabled/);
  });
});
