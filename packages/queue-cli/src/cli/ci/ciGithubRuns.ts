import type { HistoryEntry } from '@wadeck-app/queue-core';
import { WORKFLOW_RUN_EVENT, shaMatches } from './ciWait.js';

/** A read of the runs of a commit from GitHub that did not give them; the message says what failed and what to do. */
export class GithubRunsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GithubRunsError';
  }
}

/** The token a wait may use for the one GitHub read: `GITHUB_TOKEN`, else `GH_TOKEN` (the variables `gh` and CI use); undefined when neither is set. */
export function githubTokenFrom(env: NodeJS.ProcessEnv): string | undefined {
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const value = env[name]?.trim();
    if (value !== undefined && value !== '') {
      return value;
    }
  }
  return undefined;
}

export interface GithubRunsRequest {
  /** `owner/name`. */
  repo: string;
  /** Full or abbreviated commit SHA. */
  sha: string;
  token?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

interface ApiRun {
  id?: unknown;
  name?: unknown;
  head_sha?: unknown;
  run_attempt?: unknown;
  status?: unknown;
  conclusion?: unknown;
  html_url?: unknown;
  run_started_at?: unknown;
}

const NO_TOKEN_FIX = 'Fix: set GITHUB_TOKEN (any token that can read the repository; a public repository needs no scope) in the environment of this command, or wait for the reset.';

/**
 * ONE read of `GET /repos/<repo>/actions/runs?head_sha=<sha>`: the runs GitHub holds for the commit, whatever this machine received. They come back as `workflow_run`
 * history entries (in memory, never pushed into the queue) stamped with the time of the read, so a delivery that arrives afterwards replaces them. A relay delivers a run
 * only to a client that is connected when GitHub sends it, and the relay's own history has no payload to recover it from: this read is what a wait started after the push
 * relies on. Anonymous calls are limited to 60 an hour per IP (shared by everything behind it), which is why it is a single call per wait.
 */
export async function readGithubRunEntries(request: GithubRunsRequest): Promise<HistoryEntry[]> {
  const doFetch = request.fetch ?? fetch;
  const nowMs = (request.now ?? Date.now)();
  // GitHub answers 0 runs, without an error, to an abbreviated head_sha: only a full sha is a filter, else the 100 latest runs are read and matched by prefix below
  const isFullSha = /^[0-9a-f]{40}$/i.test(request.sha);
  const url = `https://api.github.com/repos/${request.repo}/actions/runs?${isFullSha ? `head_sha=${request.sha}&` : ''}per_page=100`;
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'queue-cli (queue wait ci)', 'X-GitHub-Api-Version': '2022-11-28' };
  if (request.token !== undefined) {
    headers['Authorization'] = `Bearer ${request.token}`;
  }

  let response: Response;
  try {
    response = await doFetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw new GithubRunsError(`GitHub could not be reached (${err instanceof Error ? err.message : String(err)}). Fix: check the network; the wait goes on with what the relay delivers.`);
  }

  if (response.status === 401) {
    throw new GithubRunsError(`GitHub refused the token (HTTP 401) for ${request.repo}. Fix: correct or unset GITHUB_TOKEN / GH_TOKEN.`);
  }
  if (response.status === 404) {
    throw new GithubRunsError(
      request.token === undefined
        ? `GitHub answers not found for ${request.repo} without a token (HTTP 404): a private repository, or a wrong name. Fix: set GITHUB_TOKEN with read access to it, or pass the right --repo.`
        : `GitHub answers not found for ${request.repo} with this token (HTTP 404). Fix: the token needs read access to the repository (scope "repo" for a classic token, "Actions: read" for a fine-grained one), or pass the right --repo.`,
    );
  }
  if (response.status === 403 || response.status === 429) {
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    const retryAfter = Number(response.headers.get('retry-after'));
    const exhausted = response.headers.get('x-ratelimit-remaining') === '0';
    const when = exhausted && Number.isFinite(reset) && reset > 0 ? ` until ${new Date(reset * 1000).toISOString().slice(11, 19)}Z` : Number.isFinite(retryAfter) && retryAfter > 0 ? ` for ${retryAfter} s` : '';
    throw new GithubRunsError(
      request.token === undefined
        ? `GitHub's limit of 60 requests an hour without a token is used up${when} (HTTP ${response.status}); the limit is per IP, so everything behind this one counts. ${NO_TOKEN_FIX}`
        : `GitHub's rate limit is reached${when} even with the token (HTTP ${response.status}). Fix: wait for the reset.`,
    );
  }
  if (!response.ok) {
    throw new GithubRunsError(`GitHub answered HTTP ${response.status} to the read of the runs of ${request.sha.slice(0, 12)} in ${request.repo}.`);
  }

  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    throw new GithubRunsError('GitHub answered something that is not JSON (a proxy or a captive portal?). Fix: check the network.');
  }
  const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs;
  if (!Array.isArray(runs)) {
    throw new GithubRunsError('GitHub answered without a workflow_runs list.');
  }

  const stamp = new Date(nowMs).toISOString();
  const entries: HistoryEntry[] = [];
  for (const candidate of runs) {
    const run = candidate as ApiRun | null;
    if (typeof run !== 'object' || run === null || typeof run.id !== 'number' || typeof run.head_sha !== 'string' || !shaMatches(request.sha, run.head_sha)) {
      continue;
    }
    const attempt = typeof run.run_attempt === 'number' ? run.run_attempt : 1;
    const status = typeof run.status === 'string' ? run.status : 'unknown';
    entries.push({
      ts: stamp,
      eventId: `github-api-${run.id}-${attempt}`,
      event: WORKFLOW_RUN_EVENT,
      subscribers: [],
      orphan: false,
      payload: {
        action: status === 'completed' ? 'completed' : status === 'in_progress' ? 'in_progress' : 'requested',
        workflow_run: {
          id: run.id,
          name: typeof run.name === 'string' ? run.name : undefined,
          head_sha: run.head_sha,
          run_attempt: attempt,
          status,
          conclusion: typeof run.conclusion === 'string' ? run.conclusion : null,
          html_url: typeof run.html_url === 'string' ? run.html_url : undefined,
          run_started_at: typeof run.run_started_at === 'string' ? run.run_started_at : undefined,
        },
        repository: { full_name: request.repo },
      },
    });
  }
  return entries;
}
