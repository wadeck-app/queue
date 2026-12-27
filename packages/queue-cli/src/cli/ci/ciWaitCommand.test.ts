import { describe, it, expect } from 'vitest';
import type { HistoryEntry } from '@wadeck-app/queue-core';
import { ciWaitCommand, parseGithubRepo, type CiWaitCommandOptions, type CiWaitDeps, type RelayLiveness } from './ciWaitCommand.js';
import { CI_EXIT, WORKFLOW_RUN_EVENT } from './ciWait.js';

const SHA = '9d9c4f7a36576a2c268e42d0c7b372e64b30ea19';
const T0 = Date.parse('2026-10-17T10:00:00Z');

function runEntry(ts: number, status: string, conclusion: string | null = null, name = 'CI'): HistoryEntry {
  const iso = new Date(ts).toISOString();
  return {
    ts: iso,
    eventId: `${iso}-${status}-${name}`,
    event: WORKFLOW_RUN_EVENT,
    subscribers: [],
    orphan: false,
    payload: { workflow_run: { id: 1, name, head_sha: SHA, run_attempt: 1, status, conclusion, html_url: 'https://github.com/o/r/actions/runs/1' }, repository: { full_name: 'o/r' } },
  };
}

interface Harness {
  deps: CiWaitDeps;
  out: string[];
  err: string[];
  clock: { now: number };
  relayCalls: number;
}

/** A virtual clock: sleeping advances time, and `script(now)` returns what the history holds at that moment. */
function harness(script: (now: number) => HistoryEntry[], relay: RelayLiveness = { running: true, connected: true }): Harness {
  const h = { out: [] as string[], err: [] as string[], clock: { now: T0 }, relayCalls: 0 } as Harness;
  h.deps = {
    readEntries: () => script(h.clock.now),
    relayStatus: async () => { h.relayCalls++; return relay; },
    now: () => h.clock.now,
    sleep: async (ms) => { h.clock.now += ms; },
    io: { stdout: { write: (s) => { h.out.push(s); } }, stderr: { write: (s) => { h.err.push(s); } } },
  };
  return h;
}

const base: CiWaitCommandOptions = {
  sha: SHA,
  workflows: [],
  settleMs: 20_000,
  timeoutMs: 15 * 60_000,
  startGraceMs: 90_000,
  pollMs: 1000,
  lookbackMs: 24 * 3600_000,
  json: false,
};

describe('ciWaitCommand: advisory workflows', () => {
  const withId = (entry: HistoryEntry, id: number): HistoryEntry => {
    const payload = entry.payload as { workflow_run: Record<string, unknown> };
    return { ...entry, eventId: `${entry.eventId}-${id}`, payload: { ...payload, workflow_run: { ...payload.workflow_run, id } } };
  };

  it('exit 0 when the blocking workflow passed and the advisory one failed; the advisory failure is printed as information', async () => {
    const h = harness(() => [
      withId(runEntry(T0 - 3600_000, 'completed', 'success', 'CI / Publish'), 1),
      withId(runEntry(T0 - 3600_000, 'completed', 'failure', 'Cross-OS (advisory)'), 2),
    ]);
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.out.join('')).toContain('CI passed');
    expect(h.out.join('')).toContain('Advisory (does not decide the result)');
    expect(h.err.join('')).toContain('[info] advisory failed: "Cross-OS (advisory)" (failure)');
  });

  it('--json carries the advisory runs apart from the blocking ones', async () => {
    const h = harness(() => [
      withId(runEntry(T0 - 3600_000, 'completed', 'success', 'CI / Publish'), 1),
      withId(runEntry(T0 - 3600_000, 'completed', 'failure', 'Cross-OS (advisory)'), 2),
    ]);
    expect(await ciWaitCommand({ ...base, json: true }, h.deps)).toBe(CI_EXIT.PASSED);
    const result = JSON.parse(h.out.join('')) as { runs: { name: string }[]; advisory: { name: string }[] };
    expect(result.runs.map((r) => r.name)).toEqual(['CI / Publish']);
    expect(result.advisory.map((r) => r.name)).toEqual(['Cross-OS (advisory)']);
  });
});

describe('ciWaitCommand', () => {
  it('returns 0 immediately when the CI already finished before the command started', async () => {
    const h = harness(() => [runEntry(T0 - 3600_000, 'completed', 'success')]);
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.relayCalls).toBe(0);
    expect(h.out.join('')).toContain('CI passed');
  });

  it('waits for a run that starts and completes later, then passes after the settle window', async () => {
    const h = harness((now) => {
      const entries: HistoryEntry[] = [];
      if (now >= T0 + 5_000) {
        entries.push(runEntry(T0 + 5_000, 'in_progress'));
      }
      if (now >= T0 + 60_000) {
        entries.push(runEntry(T0 + 60_000, 'completed', 'success'));
      }
      return entries;
    });
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.clock.now).toBeGreaterThanOrEqual(T0 + 80_000);
  });

  it('returns 1 and names the failing run', async () => {
    const h = harness(() => [runEntry(T0 - 60_000, 'completed', 'failure', 'Lint')]);
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.FAILED);
    expect(h.out.join('')).toContain('FAILED');
    expect(h.out.join('')).toContain('Lint');
  });

  it('prints parseable JSON with --json', async () => {
    const h = harness(() => [runEntry(T0 - 60_000, 'completed', 'success')]);
    await ciWaitCommand({ ...base, json: true }, h.deps);
    const parsed = JSON.parse(h.out.join('')) as { result: string; runs: unknown[] };
    expect(parsed.result).toBe('passed');
    expect(parsed.runs).toHaveLength(1);
  });

  it('returns 3 at once, with the fix, when nothing was seen and the relay is not running', async () => {
    const h = harness(() => [], { running: false, connected: false });
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.NO_RUN);
    expect(h.err.join('')).toContain('queue relay start');
    expect(h.clock.now).toBe(T0);
  });

  it('returns 3 with the likely causes when no run shows up within the start grace', async () => {
    const h = harness(() => []);
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.NO_RUN);
    expect(h.clock.now - T0).toBeGreaterThanOrEqual(90_000);
    expect(h.clock.now - T0).toBeLessThan(95_000);
    expect(h.err.join('')).toContain('path/branch filter');
    expect(h.err.join('')).toContain('gh run list --commit');
  });

  it('warns but keeps waiting when the relay runs without being connected', async () => {
    const h = harness((now) => (now >= T0 + 10_000 ? [runEntry(T0 - 100_000, 'completed', 'success')] : []), { running: true, connected: false });
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.err.join('')).toContain('not connected');
  });

  it('returns 2 (distinct from a failure) when a run never completes', async () => {
    const h = harness(() => [runEntry(T0, 'in_progress')]);
    expect(await ciWaitCommand({ ...base, timeoutMs: 30_000 }, h.deps)).toBe(CI_EXIT.TIMEOUT);
    expect(h.err.join('')).toContain('Timed out');
    expect(h.err.join('')).toContain('still running');
  });

  it('with --workflow, reports no-run for a workflow that never appears even if others completed', async () => {
    const h = harness(() => [runEntry(T0 - 60_000, 'completed', 'success', 'Docs')]);
    expect(await ciWaitCommand({ ...base, workflows: ['CI'] }, h.deps)).toBe(CI_EXIT.NO_RUN);
    expect(h.err.join('')).toContain('"CI"');
  });

  it('prints one progress line for the whole settle window, not one per second', async () => {
    const h = harness((now) => (now >= T0 ? [runEntry(T0, 'completed', 'success')] : []));
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.err.filter((l) => l.startsWith('[queue]'))).toHaveLength(1);
  });

  it('only logs a progress line when the situation changes', async () => {
    const h = harness(() => [runEntry(T0, 'in_progress')]);
    await ciWaitCommand({ ...base, timeoutMs: 20_000 }, h.deps);
    expect(h.err.filter((l) => l.startsWith('[queue]'))).toHaveLength(1);
  });
});

describe('parseGithubRepo', () => {
  it.each([
    ['https://github.com/wadeck-app/queue.git', 'wadeck-app/queue'],
    ['git@github.com:wadeck-app/queue.git', 'wadeck-app/queue'],
    ['ssh://git@github.com/wadeck-app/queue', 'wadeck-app/queue'],
    ['https://github.com/wadeck-app/queue/', 'wadeck-app/queue'],
  ])('%s', (url, expected) => {
    expect(parseGithubRepo(url)).toBe(expected);
  });

  it('returns null for a non-GitHub remote', () => {
    expect(parseGithubRepo('https://gitlab.com/a/b.git')).toBeNull();
  });
});

describe('ciWaitCommand: no run seen, was anything delivered for this repository?', () => {
  const elsewhere = (): HistoryEntry => ({ ...runEntry(T0 - 3_600_000, 'completed', 'success'), eventId: 'other', payload: { workflow_run: { id: 7, name: 'CI', head_sha: 'f'.repeat(40), run_attempt: 1, status: 'completed', conclusion: 'success' }, repository: { full_name: 'wadeck-app/scrapers' } } });

  it('says no delivery from this repository reached the relay, lists the ones that did, and explains that a webhook only covers the repositories of its owner', async () => {
    const h = harness(() => [elsewhere()]);
    expect(await ciWaitCommand({ ...base, repo: 'Wadeck/poc-node-infomaniak' }, h.deps)).toBe(CI_EXIT.NO_RUN);
    const text = h.err.join('');
    expect(text).toContain('No workflow_run delivery from Wadeck/poc-node-infomaniak reached the relay in the last 24 h');
    expect(text).toContain('wadeck-app/scrapers');
    expect(text).toContain('only covers the repositories of its owner');
    expect(text).toContain('queue relay webhook list');
    expect(text).toContain('deliberately not relayed (docs/wait.md)');
  });

  it('says the relay delivered nothing at all when the history holds no workflow_run in the last 24 h', async () => {
    const h = harness(() => []);
    await ciWaitCommand({ ...base, repo: 'o/r' }, h.deps);
    expect(h.err.join('')).toContain('delivered no workflow_run event at all in the last 24 h');
  });

  it('does not blame the webhook when the repository did deliver (another commit): the cause is elsewhere (path filter, branch)', async () => {
    const sameRepoOtherCommit: HistoryEntry = { ...elsewhere(), payload: { workflow_run: { id: 8, name: 'CI', head_sha: 'e'.repeat(40), run_attempt: 1, status: 'completed', conclusion: 'success' }, repository: { full_name: 'o/r' } } };
    const h = harness(() => [sameRepoOtherCommit]);
    await ciWaitCommand({ ...base, repo: 'o/r' }, h.deps);
    const text = h.err.join('');
    expect(text).toContain('path/branch filter');
    expect(text).not.toContain('reached the relay in the last 24 h');
  });

  it('always says which window of the history was read and how to widen it, so an old commit is not mistaken for a delivery problem', async () => {
    const h = harness(() => [elsewhere()]);
    await ciWaitCommand({ ...base, repo: 'o/r' }, h.deps);
    expect(h.err.join('')).toContain('Only relayed events of the last 24 h were read (--since); if the commit is older, re-run with --since <duration> back past its push.');
  });

  it('names the window actually read: days for whole days, hours otherwise', async () => {
    const days = harness(() => []);
    await ciWaitCommand({ ...base, repo: 'o/r', lookbackMs: 3 * 86_400_000 }, days.deps);
    expect(days.err.join('')).toContain('delivered no workflow_run event at all in the last 3 d');
    expect(days.err.join('')).toContain('Only relayed events of the last 3 d were read (--since)');
    const hours = harness(() => []);
    await ciWaitCommand({ ...base, repo: 'o/r', lookbackMs: 36 * 3600_000 }, hours.deps);
    expect(hours.err.join('')).toContain('Only relayed events of the last 36 h were read (--since)');
  });

  it('the window sentence is also in the --json reason', async () => {
    const h = harness(() => []);
    await ciWaitCommand({ ...base, json: true }, h.deps);
    expect((JSON.parse(h.out.join('')) as { reason: string }).reason).toContain('were read (--since)');
  });

  it('a relay that is not running does not carry the window sentence', async () => {
    const down = harness(() => [], { running: false, connected: false });
    await ciWaitCommand(base, down.deps);
    expect(down.err.join('')).not.toContain('--since');
  });

  describe('--json on exit 3: the same JSON object as the other results, never an empty stdout', () => {
    it('relay not running: result "relay-not-running" with the reason and the fix', async () => {
      const h = harness(() => [], { running: false, connected: false });
      expect(await ciWaitCommand({ ...base, json: true }, h.deps)).toBe(CI_EXIT.NO_RUN);
      const parsed = JSON.parse(h.out.join('')) as { sha: string; result: string; reason: string; runs: unknown[] };
      expect(parsed).toMatchObject({ sha: SHA, result: 'relay-not-running', runs: [] });
      expect(parsed.reason).toContain('queue relay start');
    });

    it('no run within the start grace: result "no-run" with the reason and the likely causes', async () => {
      const h = harness(() => []);
      expect(await ciWaitCommand({ ...base, json: true }, h.deps)).toBe(CI_EXIT.NO_RUN);
      const parsed = JSON.parse(h.out.join('')) as { sha: string; result: string; reason: string };
      expect(parsed).toMatchObject({ sha: SHA, result: 'no-run' });
      expect(parsed.reason).toContain('path/branch filter');
      expect(parsed.reason).toContain('gh run list --commit');
    });

    it('without --json nothing is written to stdout on exit 3', async () => {
      const h = harness(() => [], { running: false, connected: false });
      await ciWaitCommand(base, h.deps);
      expect(h.out.join('')).toBe('');
    });
  });
});

describe('ciWaitCommand: what the relay client was not connected for (the relay keeps it)', () => {
  it('finds a run whose requested delivery came before the relay client connected, from the relay history, and keeps waiting for it', async () => {
    const h = harness((now) => (now >= T0 + 60_000 ? [runEntry(T0 + 60_000, 'completed', 'success')] : []));
    h.deps.fetchRelayEntries = async () => [runEntry(T0 - 10_000, 'queued')];
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.err.join('')).toContain('still running: "CI" (queued)');
    expect(h.err.join('')).not.toContain('no workflow run seen yet for this commit after');
  });

  it('reads the relay history once, when the relay client is connected, never on a timer', async () => {
    const h = harness(() => []);
    let reads = 0;
    h.deps.fetchRelayEntries = async () => { reads++; return []; };
    await ciWaitCommand({ ...base, startGraceMs: 300_000 }, h.deps);
    // 300 s of polls and of probes of the connection: one read
    expect(reads).toBe(1);
  });

  it('reads it again after a reconnection (the relay restarts on a deploy and drops the socket), and a delivery read twice counts once', async () => {
    const h = harness(() => []);
    let reads = 0;
    h.deps.fetchRelayEntries = async () => { reads++; return [runEntry(T0 - 10_000, 'queued')]; };
    // Connected once from the start, again (count 2) after 100 s
    h.deps.relayConnection = async () => ({ connected: true, connections: h.clock.now >= T0 + 100_000 ? 2 : 1 });
    await ciWaitCommand({ ...base, startGraceMs: 300_000 }, h.deps);
    expect(reads).toBe(2);
  });

  it('does not read while the relay client is not connected, and reads as soon as it is', async () => {
    const h = harness(() => []);
    let reads = 0;
    h.deps.fetchRelayEntries = async () => { reads++; return []; };
    let readsWhenConnected = -1;
    h.deps.relayConnection = async () => {
      const connected = h.clock.now >= T0 + 30_000;
      if (connected && readsWhenConnected === -1) {
        readsWhenConnected = reads;
      }
      return { connected, connections: connected ? 1 : 0 };
    };
    await ciWaitCommand({ ...base, startGraceMs: 100_000 }, h.deps);
    expect(readsWhenConnected).toBe(0);
    expect(reads).toBe(1);
  });

  it('never reads it when the local history already says the CI is over', async () => {
    const h = harness(() => [runEntry(T0 - 3600_000, 'completed', 'success')]);
    let reads = 0;
    h.deps.fetchRelayEntries = async () => { reads++; return []; };
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(reads).toBe(0);
  });

  it('a relay history that cannot be read is warned about once, with the reason, and the local history still decides', async () => {
    const h = harness((now) => (now >= T0 + 30_000 ? [runEntry(T0 + 30_000, 'completed', 'success')] : []));
    h.deps.fetchRelayEntries = async () => { throw new Error('Cannot reach the relay at https://relay.example'); };
    h.deps.relayConnection = async () => ({ connected: true, connections: h.clock.now < T0 + 10_000 ? 1 : 2 });
    expect(await ciWaitCommand({ ...base, settleMs: 0 }, h.deps)).toBe(CI_EXIT.PASSED);
    const warnings = h.err.join('').split('\n').filter((line) => line.startsWith("[warn] The relay's own webhook history could not be read"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Cannot reach the relay at https://relay.example');
  });

  it('exit 3 says a delivery missed while the client was not connected is not replayed, and that the relay history held nothing for this commit', async () => {
    const h = harness(() => []);
    h.deps.fetchRelayEntries = async () => [];
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.NO_RUN);
    expect(h.err.join('')).toContain('not replayed to it');
    expect(h.err.join('')).toContain("the relay's own webhook history was read too and holds nothing for this commit");
  });
});

describe('ciWaitCommand: the runs GitHub itself knows (one read per wait, after the relay client is connected)', () => {
  const apiEntry = (status: string, conclusion: string | null = null, name = 'CI', id = 1): HistoryEntry => {
    const entry = runEntry(T0, status, conclusion, name);
    const payload = entry.payload as { workflow_run: Record<string, unknown> };
    return { ...entry, eventId: `github-api-${id}-1`, payload: { ...payload, workflow_run: { ...payload.workflow_run, id } } };
  };

  it('finds a run that was already completed when the wait started, though no delivery ever reached this machine', async () => {
    const h = harness(() => []);
    h.deps.fetchGithubEntries = async () => [apiEntry('completed', 'success')];
    expect(await ciWaitCommand({ ...base, settleMs: 0 }, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.out.join('')).toContain('CI passed');
  });

  it('a failed run read from GitHub gives exit 1 like a delivered one', async () => {
    const h = harness(() => []);
    h.deps.fetchGithubEntries = async () => [apiEntry('completed', 'failure')];
    expect(await ciWaitCommand({ ...base, settleMs: 0 }, h.deps)).toBe(CI_EXIT.FAILED);
  });

  it('a run created before the listener connected is known as running, and the live completion ends the wait with it counted once', async () => {
    const h = harness((now) => (now >= T0 + 40_000 ? [runEntry(T0 + 40_000, 'completed', 'success')] : []));
    h.deps.fetchGithubEntries = async () => [apiEntry('in_progress')];
    expect(await ciWaitCommand({ ...base, settleMs: 0 }, h.deps)).toBe(CI_EXIT.PASSED);
    expect(h.err.join('')).toContain('still running: "CI" (in_progress)');
    expect(h.out.join('').match(/success/g)).toHaveLength(1);
  });

  it('with several workflows, one read finds the runs of all of them (Publish running, Cross-OS pending)', async () => {
    const h = harness(() => []);
    h.deps.fetchGithubEntries = async () => [apiEntry('in_progress', null, 'CI / Publish', 1), apiEntry('pending', null, 'Cross-OS (advisory)', 2)];
    const code = await ciWaitCommand({ ...base, workflows: ['CI / Publish', 'Cross-OS (advisory)'], timeoutMs: 30_000 }, h.deps);
    expect(code).toBe(CI_EXIT.TIMEOUT);
    expect(h.err.join('')).toContain('still running');
    expect(h.err.join('')).not.toContain('no run seen yet');
  });

  it('reads once, never on a timer, and not before the relay client is connected', async () => {
    const h = harness(() => []);
    let reads = 0;
    let readsWhenConnected = -1;
    h.deps.fetchGithubEntries = async () => { reads++; return []; };
    h.deps.relayConnection = async () => {
      const connected = h.clock.now >= T0 + 30_000;
      if (connected && readsWhenConnected === -1) {
        readsWhenConnected = reads;
      }
      return { connected, connections: connected ? 1 : 0 };
    };
    await ciWaitCommand({ ...base, startGraceMs: 300_000 }, h.deps);
    expect(readsWhenConnected).toBe(0);
    expect(reads).toBe(1);
  });

  it('does not read again after a reconnection (one read per wait)', async () => {
    const h = harness(() => []);
    let reads = 0;
    h.deps.fetchGithubEntries = async () => { reads++; return []; };
    h.deps.relayConnection = async () => ({ connected: true, connections: h.clock.now >= T0 + 100_000 ? 2 : 1 });
    await ciWaitCommand({ ...base, startGraceMs: 300_000 }, h.deps);
    expect(reads).toBe(1);
  });

  it('never reads when the local history already says the CI is over', async () => {
    const h = harness(() => [runEntry(T0 - 3600_000, 'completed', 'success')]);
    let reads = 0;
    h.deps.fetchGithubEntries = async () => { reads++; return []; };
    expect(await ciWaitCommand(base, h.deps)).toBe(CI_EXIT.PASSED);
    expect(reads).toBe(0);
  });

  it('a read that fails is said once with its reason and what to do, and the live deliveries still decide', async () => {
    const h = harness((now) => (now >= T0 + 30_000 ? [runEntry(T0 + 30_000, 'completed', 'success')] : []));
    h.deps.fetchGithubEntries = async () => { throw new Error("GitHub's limit of 60 requests an hour without a token is used up until 17:29:29Z. Set GITHUB_TOKEN"); };
    h.deps.relayConnection = async () => ({ connected: true, connections: h.clock.now < T0 + 10_000 ? 1 : 2 });
    expect(await ciWaitCommand({ ...base, settleMs: 0 }, h.deps)).toBe(CI_EXIT.PASSED);
    const warnings = h.err.join('').split('\n').filter((line) => line.startsWith('[warn] The runs of this commit could not be read from GitHub'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('GITHUB_TOKEN');
    expect(warnings[0]).toContain('live deliveries');
  });

  it('exit 3 after a successful read that held nothing says so, so the cause is not the delivery', async () => {
    const h = harness(() => []);
    h.deps.fetchGithubEntries = async () => [];
    expect(await ciWaitCommand({ ...base, startGraceMs: 30_000 }, h.deps)).toBe(CI_EXIT.NO_RUN);
    expect(h.err.join('')).toContain('GitHub itself was asked and knows no run of this commit');
  });
});
