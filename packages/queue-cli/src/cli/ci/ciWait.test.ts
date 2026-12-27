import { describe, it, expect } from 'vitest';
import type { HistoryEntry } from '@wadeck-app/queue-core';
import { ciRecordReducer, collectRuns, evaluateRuns, repositoriesSeen, shaMatches, WORKFLOW_RUN_EVENT, type CiWaitOptions } from './ciWait.js';

const SHA = '9d9c4f7a36576a2c268e42d0c7b372e64b30ea19';

function entry(ts: string, run: Record<string, unknown>, repo = 'wadeck-app/queue', event = WORKFLOW_RUN_EVENT): HistoryEntry {
  return {
    ts,
    eventId: `${ts}-${String(run.id)}-${String(run.status)}`,
    event,
    subscribers: [],
    orphan: false,
    payload: { action: run.status, workflow_run: { head_sha: SHA, run_attempt: 1, ...run }, repository: { full_name: repo } },
  };
}

const options: CiWaitOptions = { sha: SHA.slice(0, 7), workflows: [], settleMs: 20_000 };
const at = (iso: string) => Date.parse(iso);

describe('shaMatches', () => {
  it('accepts a prefix, case-insensitively', () => {
    expect(shaMatches('9D9C4F7', SHA)).toBe(true);
    expect(shaMatches('abc1234', SHA)).toBe(false);
  });
});

describe('collectRuns', () => {
  it('keeps the latest state per run id', () => {
    const runs = collectRuns([
      entry('2026-10-17T10:00:00Z', { id: 1, name: 'CI', status: 'in_progress' }),
      entry('2026-10-17T10:01:00Z', { id: 1, name: 'CI', status: 'completed', conclusion: 'success' }),
    ], options);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'completed', conclusion: 'success' });
  });

  it('ignores other commits, other events and other repositories', () => {
    const runs = collectRuns([
      entry('2026-10-17T10:00:00Z', { id: 1, name: 'CI', status: 'completed', conclusion: 'success', head_sha: 'f'.repeat(40) }),
      entry('2026-10-17T10:00:00Z', { id: 2, name: 'CI', status: 'completed', conclusion: 'success' }, 'wadeck-app/queue', 'on.github.check_run'),
      entry('2026-10-17T10:00:00Z', { id: 3, name: 'CI', status: 'completed', conclusion: 'success' }, 'someone/else'),
    ], { ...options, repo: 'wadeck-app/queue' });
    expect(runs).toEqual([]);
  });

  it('a re-run (higher attempt) replaces the completed first attempt, and a late attempt-1 event does not win back', () => {
    const runs = collectRuns([
      entry('2026-10-17T10:00:00Z', { id: 1, name: 'CI', status: 'completed', conclusion: 'failure' }),
      entry('2026-10-17T10:05:00Z', { id: 1, name: 'CI', status: 'in_progress', run_attempt: 2 }),
      entry('2026-10-17T10:06:00Z', { id: 1, name: 'CI', status: 'completed', conclusion: 'failure', run_attempt: 1 }),
    ], options);
    expect(runs[0]).toMatchObject({ attempt: 2, status: 'in_progress' });
  });
});

describe('evaluateRuns', () => {
  const done = (id: number, name: string, conclusion: string, ts = '2026-10-17T10:00:00Z') =>
    collectRuns([entry(ts, { id, name, status: 'completed', conclusion })], options)[0]!;

  it('is pending with an explicit reason when no run was seen', () => {
    const verdict = evaluateRuns([], options, at('2026-10-17T10:10:00Z'));
    expect(verdict).toMatchObject({ state: 'pending' });
    expect((verdict as { reason: string }).reason).toContain('no workflow run seen');
  });

  it('is pending while a run is in progress', () => {
    const running = collectRuns([entry('2026-10-17T10:00:00Z', { id: 1, name: 'CI', status: 'in_progress' })], options);
    const verdict = evaluateRuns(running, options, at('2026-10-17T10:10:00Z'));
    expect(verdict.state).toBe('pending');
  });

  it('waits for the settle window after the last completion, then passes', () => {
    const runs = [done(1, 'CI', 'success')];
    expect(evaluateRuns(runs, options, at('2026-10-17T10:00:05Z')).state).toBe('pending');
    expect(evaluateRuns(runs, options, at('2026-10-17T10:00:21Z')).state).toBe('passed');
  });

  it('answers at once when the CI finished long before the command started (no race)', () => {
    expect(evaluateRuns([done(1, 'CI', 'success', '2026-10-17T09:00:00Z')], options, at('2026-10-17T10:00:00Z')).state).toBe('passed');
  });

  it('fails when any run is not success/skipped/neutral and lists it', () => {
    const verdict = evaluateRuns([done(1, 'CI', 'success'), done(2, 'Lint', 'failure'), done(3, 'Docs', 'skipped')], options, at('2026-10-17T11:00:00Z'));
    expect(verdict.state).toBe('failed');
    expect((verdict as { failed: { name: string }[] }).failed.map((r) => r.name)).toEqual(['Lint']);
  });

  it('cancelled and timed_out count as failures', () => {
    expect(evaluateRuns([done(1, 'CI', 'cancelled')], options, at('2026-10-17T11:00:00Z')).state).toBe('failed');
    expect(evaluateRuns([done(1, 'CI', 'timed_out')], options, at('2026-10-17T11:00:00Z')).state).toBe('failed');
  });

  describe('advisory workflows (name ends with "(advisory)")', () => {
    it('a failed advisory run does not fail the wait; it is listed apart', () => {
      const verdict = evaluateRuns([done(1, 'CI / Publish', 'success'), done(2, 'Cross-OS (advisory)', 'failure')], options, at('2026-10-17T11:00:00Z'));
      expect(verdict.state).toBe('passed');
      expect(verdict.runs.map((r) => r.name)).toEqual(['CI / Publish']);
      expect((verdict as { advisory: { name: string }[] }).advisory.map((r) => r.name)).toEqual(['Cross-OS (advisory)']);
    });

    it('an advisory run still in progress is not waited for', () => {
      const running = collectRuns([entry('2026-10-17T10:00:00Z', { id: 2, name: 'Cross-OS (advisory)', status: 'in_progress' })], options);
      const verdict = evaluateRuns([done(1, 'CI / Publish', 'success'), ...running], options, at('2026-10-17T11:00:00Z'));
      expect(verdict.state).toBe('passed');
      expect((verdict as { advisory: { status: string }[] }).advisory[0]!.status).toBe('in_progress');
    });

    it('only advisory runs seen: still pending (no blocking run yet), with a reason that says so', () => {
      const verdict = evaluateRuns([done(2, 'Cross-OS (advisory)', 'success')], options, at('2026-10-17T11:00:00Z'));
      expect(verdict.state).toBe('pending');
      expect((verdict as { reason: string }).reason).toContain('advisory');
    });

    it('a blocking failure still fails, and the advisory run is listed apart', () => {
      const verdict = evaluateRuns([done(1, 'CI', 'failure'), done(2, 'Cross-OS (advisory)', 'success')], options, at('2026-10-17T11:00:00Z'));
      expect(verdict.state).toBe('failed');
      expect((verdict as { failed: { name: string }[] }).failed.map((r) => r.name)).toEqual(['CI']);
    });

    it('a workflow named with --workflow is blocking even with the suffix', () => {
      const named: CiWaitOptions = { ...options, workflows: ['Cross-OS (advisory)'] };
      expect(evaluateRuns([done(2, 'Cross-OS (advisory)', 'failure')], named, at('2026-10-17T11:00:00Z')).state).toBe('failed');
    });
  });

  describe('with --workflow', () => {
    const named: CiWaitOptions = { ...options, workflows: ['CI'] };

    it('is pending until the named workflow has a run, whatever else completed', () => {
      const verdict = evaluateRuns([done(2, 'Docs', 'success')], named, at('2026-10-17T11:00:00Z'));
      expect(verdict.state).toBe('pending');
      expect((verdict as { reason: string }).reason).toContain('"CI"');
    });

    it('needs no settle window and ignores the unrelated failing workflow', () => {
      const runs = [done(1, 'CI', 'success', '2026-10-17T10:00:00Z'), done(2, 'Docs', 'failure', '2026-10-17T10:00:00Z')];
      expect(evaluateRuns(runs, named, at('2026-10-17T10:00:01Z')).state).toBe('passed');
    });
  });
});

describe('collectRuns: workflow_job entries (a run whose workflow_run was never received)', () => {
  function jobEntry(ts: string, status: string, over: Record<string, unknown> = {}, repo = 'wadeck-app/queue'): HistoryEntry {
    return {
      ts,
      eventId: `${ts}-job-${status}`,
      event: 'on.github.workflow_job',
      subscribers: [],
      orphan: false,
      payload: { action: status, workflow_job: { run_id: 7, workflow_name: 'CI / Publish', head_sha: SHA, run_attempt: 1, status, ...over }, repository: { full_name: repo } },
    };
  }

  it('a queued job proves the run exists: it is pending as queued, not "no run seen"', () => {
    const runs = collectRuns([jobEntry('2026-10-17T10:00:00Z', 'queued')], options);
    expect(runs).toMatchObject([{ id: 7, name: 'CI / Publish', status: 'queued', conclusion: null, url: 'https://github.com/wadeck-app/queue/actions/runs/7' }]);
    expect(evaluateRuns(runs, options, at('2026-10-17T10:00:30Z'))).toMatchObject({ state: 'pending', reason: 'still running: "CI / Publish" (queued)' });
  });

  it('a finished job is not a finished run: the run stays in progress, so a lost workflow_run completed ends in a timeout, never in a pass', () => {
    const runs = collectRuns([jobEntry('2026-10-17T10:00:00Z', 'completed', { conclusion: 'success' })], options);
    expect(runs).toMatchObject([{ status: 'in_progress', conclusion: null }]);
    expect(evaluateRuns(runs, options, at('2026-10-17T11:00:00Z')).state).toBe('pending');
  });

  it('the workflow_run state of the same attempt wins, whatever order the jobs arrive in (a late job never reopens a completed run)', () => {
    const runs = collectRuns([
      jobEntry('2026-10-17T10:00:00Z', 'in_progress'),
      entry('2026-10-17T10:05:00Z', { id: 7, name: 'CI / Publish', status: 'completed', conclusion: 'success' }),
      jobEntry('2026-10-17T10:05:01Z', 'completed'),
    ], options);
    expect(runs).toMatchObject([{ id: 7, status: 'completed', conclusion: 'success' }]);
  });

  it('a re-run (higher attempt) seen through its jobs replaces the completed earlier attempt', () => {
    const runs = collectRuns([
      entry('2026-10-17T10:05:00Z', { id: 7, name: 'CI / Publish', status: 'completed', conclusion: 'failure' }),
      jobEntry('2026-10-17T10:10:00Z', 'queued', { run_attempt: 2 }),
    ], options);
    expect(runs).toMatchObject([{ id: 7, attempt: 2, status: 'queued', conclusion: null }]);
  });

  it('ignores the jobs of another commit or another repository', () => {
    expect(collectRuns([jobEntry('2026-10-17T10:00:00Z', 'queued', { head_sha: 'f'.repeat(40) })], options)).toEqual([]);
    expect(collectRuns([jobEntry('2026-10-17T10:00:00Z', 'queued')], { ...options, repo: 'wadeck-app/other' })).toEqual([]);
  });
});

describe('ciRecordReducer: what a wait keeps of the webhook payloads it reads', () => {
  const BIG = 'x'.repeat(30_000);
  const runRecord = (sha: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    ts: '2026-10-17T10:00:00Z',
    type: 'trigger',
    eventId: `run-${sha.slice(0, 4)}`,
    event: WORKFLOW_RUN_EVENT,
    payload: {
      action: 'completed',
      workflow_run: { id: 7, name: 'CI', head_sha: sha, run_attempt: 1, status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/7', run_started_at: '2026-10-17T09:55:00Z', head_commit: { message: BIG }, pull_requests: [BIG] },
      repository: { full_name: 'o/r', description: BIG },
      sender: { login: BIG },
      ...over,
    },
  });
  const jobRecord = (sha: string): Record<string, unknown> => ({
    ts: '2026-10-17T10:00:00Z',
    type: 'trigger',
    eventId: `job-${sha.slice(0, 4)}`,
    event: 'on.github.workflow_job',
    payload: { action: 'queued', workflow_job: { run_id: 7, workflow_name: 'CI', head_sha: sha, run_attempt: 1, status: 'queued', steps: [BIG], labels: [BIG] }, repository: { full_name: 'o/r' } },
  });
  const asEntry = (record: Record<string, unknown>): HistoryEntry => ({ subscribers: [], orphan: false, ...record }) as unknown as HistoryEntry;
  const mine = SHA;
  const other = 'f'.repeat(40);

  it('keeps the fields of this commit and drops the rest of the payload: a 30 KB record becomes a few hundred bytes', () => {
    const reduce = ciRecordReducer(SHA.slice(0, 7));
    const run = reduce(runRecord(mine));
    expect(JSON.stringify(run).length).toBeLessThan(700);
    expect(run['payload']).toEqual({
      action: 'completed',
      workflow_run: { id: 7, name: 'CI', head_sha: mine, run_attempt: 1, status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/7', run_started_at: '2026-10-17T09:55:00Z' },
      repository: { full_name: 'o/r' },
    });
    const job = reduce(jobRecord(mine));
    expect(JSON.stringify(job).length).toBeLessThan(500);
  });

  it('another commit keeps the name of its repository alone (the hint of exit 3 says who delivered), no run data', () => {
    const reduced = ciRecordReducer(SHA.slice(0, 7))(runRecord(other));
    expect(reduced['payload']).toEqual({ repository: { full_name: 'o/r' } });
    expect(JSON.stringify(reduced).length).toBeLessThan(300);
    expect(repositoriesSeen([asEntry(reduced)])).toEqual(['o/r']);
  });

  it('the verdict is the same on the reduced records as on the full ones, runs and jobs, mine and the others', () => {
    const records = [
      { ...runRecord(mine), ts: '2026-10-17T10:00:00Z' },
      { ...jobRecord(mine), ts: '2026-10-17T10:00:05Z' },
      { ...runRecord(other), ts: '2026-10-17T10:00:06Z' },
      { ...jobRecord(other), ts: '2026-10-17T10:00:07Z' },
    ];
    const reduce = ciRecordReducer(SHA.slice(0, 7));
    const full = records.map(asEntry);
    const reduced = records.map((record) => asEntry(reduce(record)));
    const wait = { ...options, repo: 'o/r' };
    expect(collectRuns(reduced, wait)).toEqual(collectRuns(full, wait));
    expect(evaluateRuns(collectRuns(reduced, wait), wait, at('2026-10-17T11:00:00Z'))).toEqual(evaluateRuns(collectRuns(full, wait), wait, at('2026-10-17T11:00:00Z')));
    expect(repositoriesSeen(reduced)).toEqual(repositoriesSeen(full));
  });

  it('leaves a record that is not a run or a job, or has no payload, as it is', () => {
    const reduce = ciRecordReducer(SHA.slice(0, 7));
    const outcome = { ts: 'x', type: 'outcome', eventId: 'e', event: WORKFLOW_RUN_EVENT, subscriberId: 's', status: 'success' };
    expect(reduce(outcome)).toBe(outcome);
    const push = { ts: 'x', type: 'trigger', eventId: 'e', event: 'on.github.push', payload: { big: BIG } };
    expect(reduce(push)).toBe(push);
  });
});
