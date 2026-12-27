/**
 * `queue wait ci`: decides, from the `on.github.workflow_run` entries of the history, whether the CI of a commit is done.
 * Pure logic only (no I/O, no clock): the caller feeds the entries and the current time.
 *
 * The `on.github.workflow_job` entries only prove that a run exists and is not over: GitHub sends `workflow_run` `requested` once, at the push, and nothing more
 * until the run starts, so a run that stays queued (no runner) or whose `requested` was delivered while no relay client was connected is seen through its jobs.
 * A job never completes a run: only a `workflow_run` entry does, so a lost `completed` ends in a timeout, never in a false pass.
 *
 * GitHub exposes no "whole commit" status, so "done" is defined here:
 *  - with --workflow names: exactly those workflows have a completed run for the SHA;
 *  - otherwise: every run seen for the SHA is completed, and nothing new happened for `settleMs`
 *    (a workflow that has not emitted `requested` yet must not make us fire too early).
 */

import type { HistoryEntry } from '@wadeck-app/queue-core';

export const WORKFLOW_RUN_EVENT = 'on.github.workflow_run';

/** Conclusions that count as a green CI. */
export const PASSING_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);

export const CI_EXIT = {
  PASSED: 0,
  FAILED: 1,
  TIMEOUT: 2,
  NO_RUN: 3,
  USAGE: 4,
} as const;

export interface CiRun {
  id: number;
  name: string;
  attempt: number;
  status: string;
  conclusion: string | null;
  url: string;
  startedAt: string | null;
  /** Timestamp of the history entry that carried this state (not the GitHub one). */
  seenAt: string;
}

export interface CiWaitOptions {
  /** Full or abbreviated (>= 7 chars) commit SHA. */
  sha: string;
  /** `owner/name`; when absent, any repository matches. */
  repo?: string;
  /** Exact workflow names that must have completed; when empty, every run seen for the SHA counts. */
  workflows: string[];
  settleMs: number;
}

export type CiVerdict =
  | { state: 'pending'; runs: CiRun[]; reason: string }
  | { state: 'passed' | 'failed'; runs: CiRun[]; failed: CiRun[]; /** Runs of "(advisory)" workflows: reported, never decisive, never waited for. */ advisory: CiRun[] };

/** A workflow whose name ends with "(advisory)" (e.g. "Cross-OS (advisory)") is information: it neither fails nor delays the wait unless it is named with --workflow. */
export function isAdvisoryName(name: string): boolean {
  return /\(advisory\)\s*$/i.test(name);
}

interface WorkflowRunPayload {
  action?: string;
  workflow_run?: {
    id?: number;
    name?: string;
    head_sha?: string;
    run_attempt?: number;
    status?: string;
    conclusion?: string | null;
    html_url?: string;
    run_started_at?: string;
  };
  repository?: { full_name?: string };
}

export const WORKFLOW_JOB_EVENT = 'on.github.workflow_job';

interface WorkflowJobPayload {
  workflow_job?: {
    run_id?: number;
    workflow_name?: string | null;
    head_sha?: string;
    run_attempt?: number;
    status?: string;
  };
  repository?: { full_name?: string };
}

/**
 * What a wait for `sha` keeps of a record of the history: the few fields `collectRuns` and `repositoriesSeen` read, and only for the commit it waits for. A webhook payload
 * is 10 to 30 KB and a day holds thousands of them (every run and every job of every repository of the relay), which a wait polling for minutes would otherwise keep in
 * memory: the other commits keep the name of their repository alone, which is all the "who delivered" hint of exit 3 needs.
 */
export function ciRecordReducer(sha: string): <T extends object>(record: T) => T {
  return <T extends object>(record: T): T => {
    if (!isPlainRecord(record)) {
      return record;
    }
    const payload = record['payload'];
    if (!isPlainRecord(payload) || (record['event'] !== WORKFLOW_RUN_EVENT && record['event'] !== WORKFLOW_JOB_EVENT)) {
      return record;
    }
    const repository = isPlainRecord(payload['repository']) && typeof payload['repository']['full_name'] === 'string' ? { full_name: payload['repository']['full_name'] } : undefined;
    const mine = (fields: Record<string, unknown> | undefined): fields is Record<string, unknown> =>
      fields !== undefined && typeof fields['head_sha'] === 'string' && shaMatches(sha, fields['head_sha']);
    const reduced: Record<string, unknown> = { ...(repository !== undefined && { repository }) };
    if (record['event'] === WORKFLOW_RUN_EVENT) {
      const run = isPlainRecord(payload['workflow_run']) ? payload['workflow_run'] : undefined;
      if (mine(run)) {
        reduced['action'] = payload['action'];
        reduced['workflow_run'] = pick(run, ['id', 'name', 'head_sha', 'run_attempt', 'status', 'conclusion', 'html_url', 'run_started_at']);
      }
    } else {
      const job = isPlainRecord(payload['workflow_job']) ? payload['workflow_job'] : undefined;
      if (mine(job)) {
        reduced['action'] = payload['action'];
        reduced['workflow_job'] = pick(job, ['run_id', 'workflow_name', 'head_sha', 'run_attempt', 'status']);
      }
    }
    return { ...record, payload: reduced };
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pick(source: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

/** The repositories (`owner/name`) that delivered a workflow_run event to the relay, in the entries given. */
export function repositoriesSeen(entries: HistoryEntry[]): string[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    if ((entry.event !== WORKFLOW_RUN_EVENT && entry.event !== WORKFLOW_JOB_EVENT) || entry.orphan) {
      continue;
    }
    const name = (entry.payload as WorkflowRunPayload | undefined)?.repository?.full_name;
    if (typeof name === 'string') {
      seen.add(name);
    }
  }
  return [...seen].sort();
}

export function shaMatches(wanted: string, actual: string): boolean {
  return actual.toLowerCase().startsWith(wanted.toLowerCase());
}

/**
 * Collapses the history entries of a commit into the latest known state per workflow run.
 * A re-run keeps the same run id with a higher attempt, which replaces the previous attempt.
 */
export function collectRuns(entries: HistoryEntry[], options: Pick<CiWaitOptions, 'sha' | 'repo'>): CiRun[] {
  const byId = new Map<number, CiRun>();
  // Run id -> the attempt a workflow_run entry spoke for: that state is the run's own, a job entry of the same attempt never replaces it
  const fromRunEvent = new Map<number, number>();
  const chronological = [...entries].sort((a, b) => a.ts.localeCompare(b.ts));

  for (const entry of chronological) {
    if (entry.event === WORKFLOW_JOB_EVENT && !entry.orphan) {
      const payload = entry.payload as WorkflowJobPayload | undefined;
      const job = payload?.workflow_job;
      if (!job || typeof job.run_id !== 'number' || typeof job.head_sha !== 'string' || !shaMatches(options.sha, job.head_sha)) {
        continue;
      }
      const repository = payload?.repository?.full_name;
      if (options.repo && repository?.toLowerCase() !== options.repo.toLowerCase()) {
        continue;
      }
      const attempt = job.run_attempt ?? 1;
      const known = byId.get(job.run_id);
      if (known && known.attempt > attempt) {
        continue;
      }
      if (fromRunEvent.get(job.run_id) === attempt) {
        continue;
      }
      // The jobs say the run exists and is not over (a finished job is not a finished run): queued while GitHub has not started any, running otherwise
      byId.set(job.run_id, {
        id: job.run_id,
        name: job.workflow_name ?? known?.name ?? `run ${job.run_id}`,
        attempt,
        status: job.status === 'queued' || job.status === 'waiting' ? 'queued' : 'in_progress',
        conclusion: null,
        url: repository ? `https://github.com/${repository}/actions/runs/${job.run_id}` : '',
        startedAt: null,
        seenAt: entry.ts,
      });
      continue;
    }
    if (entry.event !== WORKFLOW_RUN_EVENT || entry.orphan) {
      continue;
    }
    const payload = entry.payload as WorkflowRunPayload | undefined;
    const run = payload?.workflow_run;
    if (!run || typeof run.id !== 'number' || typeof run.head_sha !== 'string') {
      continue;
    }
    if (!shaMatches(options.sha, run.head_sha)) {
      continue;
    }
    if (options.repo && payload?.repository?.full_name?.toLowerCase() !== options.repo.toLowerCase()) {
      continue;
    }

    const attempt = run.run_attempt ?? 1;
    const known = byId.get(run.id);
    if (known && known.attempt > attempt) {
      continue;
    }

    byId.set(run.id, {
      id: run.id,
      name: run.name ?? `run ${run.id}`,
      attempt,
      status: run.status ?? 'unknown',
      conclusion: run.conclusion ?? null,
      url: run.html_url ?? '',
      startedAt: run.run_started_at ?? null,
      seenAt: entry.ts,
    });
    fromRunEvent.set(run.id, attempt);
  }

  return [...byId.values()];
}

export function evaluateRuns(runs: CiRun[], options: CiWaitOptions, nowMs: number): CiVerdict {
  const required = options.workflows;
  // With an explicit list, the list is the blocking set (named = blocking, whatever the name); else everything not advisory is
  const advisory = required.length > 0 ? [] : runs.filter((r) => isAdvisoryName(r.name));
  const relevant = required.length > 0 ? runs.filter((r) => required.includes(r.name)) : runs.filter((r) => !isAdvisoryName(r.name));

  if (required.length > 0) {
    const missing = required.filter((name) => !relevant.some((r) => r.name === name));
    if (missing.length > 0) {
      return { state: 'pending', runs: relevant, reason: `no run seen yet for workflow(s): ${missing.map((m) => `"${m}"`).join(', ')}` };
    }
  } else if (relevant.length === 0) {
    return {
      state: 'pending',
      runs: relevant,
      reason: advisory.length > 0 ? `only advisory run(s) seen (${advisory.map((r) => `"${r.name}"`).join(', ')}), no blocking workflow run seen yet for this commit` : 'no workflow run seen yet for this commit',
    };
  }

  const running = relevant.filter((r) => r.status !== 'completed');
  if (running.length > 0) {
    return { state: 'pending', runs: relevant, reason: `still running: ${running.map((r) => `"${r.name}" (${r.status})`).join(', ')}` };
  }

  // Explicit workflows are a complete list; otherwise wait for the quiet window so a late-starting workflow is not missed
  if (required.length === 0) {
    const lastActivityMs = Math.max(...relevant.map((r) => Date.parse(r.seenAt)));
    const quietMs = nowMs - lastActivityMs;
    if (quietMs < options.settleMs) {
      // Constant text on purpose: the caller prints a line only when the reason changes, not once per second
      return {
        state: 'pending',
        runs: relevant,
        reason: `all seen runs completed, waiting ${Math.round(options.settleMs / 1000)}s of quiet for late workflows (--settle)`,
      };
    }
  }

  const failed = relevant.filter((r) => !PASSING_CONCLUSIONS.has(r.conclusion ?? ''));
  return { state: failed.length === 0 ? 'passed' : 'failed', runs: relevant, failed, advisory };
}

export function formatDuration(run: CiRun): string {
  if (!run.startedAt) {
    return '';
  }
  const ms = Date.parse(run.seenAt) - Date.parse(run.startedAt);
  if (!Number.isFinite(ms) || ms < 0) {
    return '';
  }
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

export function formatRunLine(run: CiRun): string {
  const outcome = run.status === 'completed' ? (run.conclusion ?? 'completed') : run.status;
  const duration = formatDuration(run);
  return `  ${outcome.padEnd(10)} ${run.name}${run.attempt > 1 ? ` (attempt ${run.attempt})` : ''}${duration ? `  ${duration}` : ''}${run.url ? `  ${run.url}` : ''}`;
}
