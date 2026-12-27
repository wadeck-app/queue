import { describe, it, expect } from 'vitest';
import { readGithubRunEntries, GithubRunsError, githubTokenFrom } from './ciGithubRuns.js';
import { WORKFLOW_RUN_EVENT } from './ciWait.js';

const SHA = '9d9c4f7a36576a2c268e42d0c7b372e64b30ea19';
const NOW = Date.parse('2026-12-24T17:00:00Z');

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>): { fetch: typeof fetch; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  return { calls, fetch: (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return respond(String(url), init); }) as unknown as typeof fetch };
}

const apiRun = (id: number, name: string, status: string, conclusion: string | null, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, name, head_sha: SHA, run_attempt: 1, status, conclusion, html_url: `https://github.com/o/r/actions/runs/${id}`, run_started_at: '2026-12-24T16:37:15Z', ...extra,
});

describe('readGithubRunEntries: one read of the runs of a commit', () => {
  it('asks the runs of the sha of the repository, once, and answers them as workflow_run history entries of the commit', async () => {
    const f = fakeFetch(() => answer(200, { total_count: 2, workflow_runs: [apiRun(11, 'CI / Publish', 'in_progress', null), apiRun(12, 'Cross-OS (advisory)', 'completed', 'success')] }));
    const entries = await readGithubRunEntries({ repo: 'o/r', sha: SHA, fetch: f.fetch, now: () => NOW });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`https://api.github.com/repos/o/r/actions/runs?head_sha=${SHA}&per_page=100`);
    expect(entries.map((entry) => [entry.event, entry.eventId])).toEqual([[WORKFLOW_RUN_EVENT, `github-api-11-1`], [WORKFLOW_RUN_EVENT, `github-api-12-1`]]);
    expect(entries[0]!.ts).toBe(new Date(NOW).toISOString());
    expect(entries[1]!.payload).toMatchObject({ action: 'completed', workflow_run: { id: 12, name: 'Cross-OS (advisory)', head_sha: SHA, status: 'completed', conclusion: 'success' }, repository: { full_name: 'o/r' } });
  });

  it('sends no credential without a token, and a bearer token with one; always a user agent (GitHub refuses a request without it)', async () => {
    const anonymous = fakeFetch(() => answer(200, { workflow_runs: [] }));
    await readGithubRunEntries({ repo: 'o/r', sha: SHA, fetch: anonymous.fetch, now: () => NOW });
    const withToken = fakeFetch(() => answer(200, { workflow_runs: [] }));
    await readGithubRunEntries({ repo: 'o/r', sha: SHA, token: 'tok-123', fetch: withToken.fetch, now: () => NOW });
    const head = (call: { init: RequestInit }): Record<string, string> => call.init.headers as Record<string, string>;
    expect(head(anonymous.calls[0]!).Authorization).toBeUndefined();
    expect(head(anonymous.calls[0]!)['User-Agent']).toContain('queue-cli');
    expect(head(withToken.calls[0]!).Authorization).toBe('Bearer tok-123');
  });

  it('keeps the attempt of a re-run and a run with no conclusion yet', async () => {
    const f = fakeFetch(() => answer(200, { workflow_runs: [apiRun(13, 'CI', 'queued', null, { run_attempt: 2 })] }));
    const [entry] = await readGithubRunEntries({ repo: 'o/r', sha: SHA, fetch: f.fetch, now: () => NOW });
    expect(entry!.payload).toMatchObject({ action: 'requested', workflow_run: { id: 13, run_attempt: 2, status: 'queued', conclusion: null } });
  });

  it('skips a run of another commit (an abbreviated sha can match more than one) and an object that is not a run', async () => {
    const f = fakeFetch(() => answer(200, { workflow_runs: [apiRun(14, 'CI', 'completed', 'success', { head_sha: 'ffffffffffffffffffffffffffffffffffffffff' }), 'junk', { id: 'x' }, apiRun(15, 'CI', 'completed', 'success')] }));
    const entries = await readGithubRunEntries({ repo: 'o/r', sha: SHA.slice(0, 7), fetch: f.fetch, now: () => NOW });
    expect(entries.map((entry) => entry.eventId)).toEqual(['github-api-15-1']);
  });

  // Found by the real run: GitHub answers 0 runs, with no error, to an abbreviated head_sha
  it('an abbreviated sha is never sent as the head_sha filter (GitHub needs the 40 characters): the recent runs are read and matched by prefix', async () => {
    const f = fakeFetch(() => answer(200, { workflow_runs: [apiRun(16, 'CI', 'completed', 'success'), apiRun(17, 'CI', 'completed', 'success', { head_sha: 'ffffffffffffffffffffffffffffffffffffffff' })] }));
    const entries = await readGithubRunEntries({ repo: 'o/r', sha: SHA.slice(0, 7), fetch: f.fetch, now: () => NOW });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe('https://api.github.com/repos/o/r/actions/runs?per_page=100');
    expect(entries.map((entry) => entry.eventId)).toEqual(['github-api-16-1']);
  });

  it('a limit reached without a token says when it resets and what to do', async () => {
    const reset = String(Math.floor(Date.parse('2026-12-24T17:29:29Z') / 1000));
    const f = fakeFetch(() => answer(403, { message: 'API rate limit exceeded for 1.2.3.4.' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }));
    const error = await readGithubRunEntries({ repo: 'o/r', sha: SHA, fetch: f.fetch, now: () => NOW }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubRunsError);
    const message = (error as Error).message;
    expect(message).toContain('60 requests an hour');
    expect(message).toContain('17:29:29Z');
    expect(message).toContain('GITHUB_TOKEN');
  });

  it('a limit reached WITH a token says so, without suggesting the token the user already gave', async () => {
    const f = fakeFetch(() => answer(429, { message: 'secondary rate limit' }, { 'retry-after': '60' }));
    const message = ((await readGithubRunEntries({ repo: 'o/r', sha: SHA, token: 't', fetch: f.fetch, now: () => NOW }).catch((e: unknown) => e)) as Error).message;
    expect(message).toContain('limit');
    expect(message).toContain('60 s');
    expect(message).not.toContain('Set GITHUB_TOKEN');
  });

  it.each([
    ['404 anonymous', 404, undefined, 'not found', 'GITHUB_TOKEN'],
    ['404 with a token', 404, 't', 'not found', 'repo'],
    ['401', 401, 't', 'refused the token', 'GITHUB_TOKEN'],
  ])('%s: a message with the repository and the fix', async (_name, status, token, expected, fix) => {
    const f = fakeFetch(() => answer(status, { message: 'x' }));
    const message = ((await readGithubRunEntries({ repo: 'o/r', sha: SHA, ...(token !== undefined && { token }), fetch: f.fetch, now: () => NOW }).catch((e: unknown) => e)) as Error).message;
    expect(message).toContain('o/r');
    expect(message.toLowerCase()).toContain(expected);
    expect(message).toContain(fix);
  });

  it('a network failure and an answer that is not JSON are errors that say what failed', async () => {
    const down = fakeFetch(() => { throw new Error('getaddrinfo ENOTFOUND api.github.com'); });
    expect(((await readGithubRunEntries({ repo: 'o/r', sha: SHA, fetch: down.fetch, now: () => NOW }).catch((e: unknown) => e)) as Error).message).toContain('ENOTFOUND');
    const html = fakeFetch(() => answer(200, '<html>proxy</html>'));
    expect(((await readGithubRunEntries({ repo: 'o/r', sha: SHA, fetch: html.fetch, now: () => NOW }).catch((e: unknown) => e)) as Error).message).toContain('not JSON');
  });
});

describe('githubTokenFrom', () => {
  it('reads GITHUB_TOKEN, then GH_TOKEN, and ignores an empty value', () => {
    expect(githubTokenFrom({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' })).toBe('a');
    expect(githubTokenFrom({ GITHUB_TOKEN: '  ', GH_TOKEN: 'b' })).toBe('b');
    expect(githubTokenFrom({})).toBeUndefined();
  });
});
