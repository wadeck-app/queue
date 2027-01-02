import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { delimiter, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { addProject, removeProject } from '@wadeck-app/project-sdk';
import { createDaemon } from '@wadeck-app/singleton-daemon-kit';
import { createQueueService } from '@wadeck-app/queue-core';
import { makeTempDir, removeTempDir } from './shared/tempDir.testUtil.js';
import { registerFixtureWait, registryAt, snapshotTree } from './waiters/waitersFixture.testUtil.js';

/**
 * Builds the module with `app-core-cli package` and serves the result through a REAL app-core server
 * (`app-core-cli dev` boots app-core's own buildServer), then calls the routes over HTTP. backend.test.ts calls
 * the handlers directly, so it cannot see how the router fills `req.params` (app-core < 2026.10.17-023 answered
 * `/history/:eventId` with 404), nor whether the packaged CJS bundle loads and runs.
 *
 * Uses the app-core-cli installed as a devDependency of this package (not a global binary), so it runs in CI too.
 */

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '../..');
// Guards against a child that HANGS, never performance limits: no test may fail because the machine is slow.
const SERVER_START_TIMEOUT_MS = 300_000;
const PACKAGE_TIMEOUT_MS = 300_000;

const cliPackageJson = createRequire(import.meta.url).resolve('@wadeck-app/app-core-cli/package.json');
// QUEUE_TEST_APP_CORE_CLI_ENTRY: another app-core-cli bundle (e.g. the global one) when the devDependency is older than the server-wide request guard
const cliEntry = process.env['QUEUE_TEST_APP_CORE_CLI_ENTRY'] ?? join(dirname(cliPackageJson), 'dist/cli.bundle.js');

let child: ChildProcess;
let workDir: string;

/**
 * Every app-core-cli run schedules a DETACHED background updater next to its own bundle, which keeps running after the command (and after this test removed its
 * directory) and writes update-state.json, update-cache.json and a log under XDG_CONFIG_HOME/app-core-cli: it brought the removed folder back (128 leftover
 * app-module-queue-real-server-* folders in the temp dir) and, for the `package` run, wrote to the real ~/.config. LAUNCHER_BUNDLE_OVERRIDE is the bundle path the
 * scheduler looks at: a folder without an updater next to it means no updater is started (shared-cli UpdateManager.scheduleBackgroundUpdate).
 */
function noUpdaterEnv(): NodeJS.ProcessEnv {
  return { LAUNCHER_BUNDLE_OVERRIDE: join(workDir, 'no-updater', 'cli.bundle.js') };
}
let configDir: string;
let baseUrl: string;
// The access token of the PIN the beforeAll sets in the throwaway app-core config: the sensitive routes answer 401 without it
let accessToken: string;
// The project registry the server reads (XDG_CONFIG_HOME/project), and the ids of the projects written in it
let registryDir: string;
let appProjectId: string;
let deletedProjectId: string;

function writeHistory(): void {
  mkdirSync(join(configDir, 'history'), { recursive: true });
  const records = [
    // cwd is the module dir, which exists, so a replay gets past the cwd check and stops at the missing daemon.
    { type: 'trigger', ts: '2026-01-01T00:00:00.000Z', eventId: 'evt-with-payload', event: 'onFoo', matchedCount: 0, totalCount: 0, payload: { a: 1 }, cwd: packageDir },
    { type: 'trigger', ts: '2026-01-01T00:00:01.000Z', eventId: 'evt-no-payload', event: 'onFoo', matchedCount: 0, totalCount: 0 },
  ];
  writeFileSync(join(configDir, 'history', '2026-01-01.ndjson'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

// Log files for the log-files routes, in the logs directory only (writeRecent deletes the history files it does not know)
const OLD_DAEMON_LOG = '2026-01-02.ndjson';
const OLD_LAUNCHER_LOG = '2026-01-02-launcher.log';
const OLD_DELETABLE_LOG = '2026-01-03.ndjson';
const SENTINEL = 'sentinel-outside-the-log-dir.txt';

function utcDay(offsetDays: number): string {
  return new Date(Date.now() - offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function writeLogFixtures(): void {
  const logs = join(configDir, 'logs');
  mkdirSync(logs, { recursive: true });
  const longAgo = new Date(Date.now() - 400 * 86_400_000);
  for (const name of [OLD_DAEMON_LOG, OLD_LAUNCHER_LOG, OLD_DELETABLE_LOG]) {
    writeFileSync(join(logs, name), 'x'.repeat(2048));
    utimesSync(join(logs, name), longAgo, longAgo);
  }
  // Within the retention: a prune must keep it
  const recent = join(logs, `${utcDay(5)}.ndjson`);
  writeFileSync(recent, 'y'.repeat(100));
  const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000);
  utimesSync(recent, fiveDaysAgo, fiveDaysAgo);
  // Today's file: the module also writes its audit lines in it
  writeFileSync(join(logs, `${utcDay(0)}.ndjson`), '{}\n');
  writeFileSync(join(configDir, SENTINEL), 'keep me');
}

/**
 * One event pushed just now: the activity counters count it in every window (the January ones are older than 24 h). Written by the
 * tests that need it right before they ask, so the time between the write and the question is milliseconds, never the minutes a
 * slow start-up could add.
 */
function writeRecent(): void {
  // A previous call may have written it under the day before a midnight: keep exactly one recent record
  for (const file of readdirSync(join(configDir, 'history'))) {
    if (file !== '2026-01-01.ndjson') {
      rmSync(join(configDir, 'history', file));
    }
  }
  const now = new Date();
  const recent = { type: 'trigger', ts: now.toISOString(), eventId: 'evt-recent', event: 'onFoo', matchedCount: 0, totalCount: 0 };
  writeFileSync(join(configDir, 'history', `${now.toISOString().slice(0, 10)}.ndjson`), JSON.stringify(recent) + '\n');
}

/** `app-core-cli package` into a folder outside the module (check refuses any other folder at the module root). */
function packageModule(out: string): void {
  try {
    execFileSync(process.execPath, [cliEntry, 'package', packageDir, '--out', out, '--version', '0.0.0-test-real-server'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: PACKAGE_TIMEOUT_MS, windowsHide: true,
      env: { ...process.env, XDG_CONFIG_HOME: join(workDir, 'xdg'), ...noUpdaterEnv() },
    });
  } catch (err) {
    const failure = err as { stdout?: string; stderr?: string };
    throw new Error(`app-core-cli package failed:\n${failure.stdout ?? ''}${failure.stderr ?? ''}`);
  }
}

/** One raw HTTP call, because fetch cannot set a Host header; resolves with the status and the parsed JSON body. */
function rawCall(url: string, method: string, headers: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> });
        } catch (err) {
          reject(new Error(`Not JSON (status ${res.statusCode}): ${data}`, { cause: err }));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// A free port taken from the OS (bind to 0, read, close): app-core-cli dev refuses APP_CORE_PORT=0 (1..65535 only).
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}

async function startServer(builtModule: string): Promise<string> {
  return startServerOn(builtModule, await freePort());
}

/**
 * A `queue` that fails, first on the PATH of the server: the module starts a stopped daemon with `queue start`, and this server must never start the real one.
 */
function failingQueueOnPath(): NodeJS.ProcessEnv {
  const bin = join(workDir, 'failing-queue');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'queue.cmd'), '@exit /b 1\r\n');
  writeFileSync(join(bin, 'queue'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  // Windows spells the variable `Path`: replace whatever spelling the parent has
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  return { [key]: `${bin}${delimiter}${process.env[key] ?? ''}` };
}

function startServerOn(builtModule: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(
      () => reject(new Error(`app-core-cli dev did not print its URL within ${SERVER_START_TIMEOUT_MS} ms (hung?). Output so far:\n${output}`)),
      SERVER_START_TIMEOUT_MS,
    );
    // node + the CLI file, no shell: child.kill() reaches the real server process
    // --no-tray: the tray is a separate exe, copied under XDG_CONFIG_HOME (inside workDir), and Windows cannot remove a running exe (EPERM in afterAll)
    child = spawn(process.execPath, [cliEntry, 'dev', builtModule, '--no-tray'], {
      windowsHide: true,
      // A free port (freePort), never the developer's real app-core on 4850. QUEUE_CONFIG_DIR: the fixture history.
      env: { ...process.env, APP_CORE_PORT: String(port), QUEUE_CONFIG_DIR: configDir, XDG_CONFIG_HOME: join(workDir, 'xdg'), ...noUpdaterEnv(), ...failingQueueOnPath() },
    });
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      const match = /app-core-cli dev: (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`app-core-cli dev exited early (code ${code}). Output:\n${output}`));
    });
  });
}

describe('the packaged module through a real app-core server', () => {
  beforeAll(async () => {
    workDir = makeTempDir('app-module-queue-real-server-');
    configDir = join(workDir, 'queue-config');
    const builtModule = join(workDir, 'module');
    writeHistory();
    writeLogFixtures();
    registryDir = join(workDir, 'xdg', 'project');
    mkdirSync(join(workDir, 'app-folder'));
    appProjectId = (await addProject(registryDir, { name: 'app', path: join(workDir, 'app-folder') })).id;
    deletedProjectId = (await addProject(registryDir, { name: 'gone' })).id;
    await removeProject(registryDir, deletedProjectId);
    packageModule(builtModule);
    baseUrl = await startServer(builtModule);
    // The cross-site protection of the log-file POST routes belongs to app-core (server-wide request guard, app-core >= 21f5150), not to this module.
    // Probe it here so an older app-core-cli fails loudly and tells what to do, instead of the tests below failing on a bare status code.
    const probe = await rawCall(`${baseUrl}/api/modules/queue/dlq/probe/clear`, 'POST', { 'Sec-Fetch-Site': 'cross-site' });
    if (probe.status !== 403 || probe.body['error'] !== 'cross-site-request') {
      throw new Error(
        `The app-core-cli used by this test (${cliEntry}) does not refuse a cross-site POST (got ${probe.status} ${JSON.stringify(probe.body)}): it is older than app-core 21f5150. ` +
        'The log-file delete and prune routes rely on that server-wide guard for their CSRF protection. Update the @wadeck-app/app-core-cli devDependency of packages/app-module-queue (npm install), ' +
        'or point QUEUE_TEST_APP_CORE_CLI_ENTRY at the dist/cli.bundle.js of a recent app-core-cli (global: app-core-cli update).',
      );
    }
    // The sensitive routes need the PIN: choose one in the throwaway config (XDG_CONFIG_HOME of the server) and keep the access token it answers with. The first PIN is refused to a bare script (browser-required): the own Origin of this throwaway server says the call comes from its shell.
    const pin = await fetch(`${baseUrl}/api/auth/pin/set`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ pin: 'test-pin-12' }) });
    const pinBody = (await pin.json()) as { accessToken?: string };
    if (pin.status !== 200 || pinBody.accessToken === undefined) {
      throw new Error(`The test could not choose a PIN on its throwaway app-core (${pin.status} ${JSON.stringify(pinBody)}): the sensitive routes cannot be called. app-core-cli needs POST /api/auth/pin/set (>= 2026.11.20-209).`);
    }
    accessToken = pinBody.accessToken;
  });

  afterAll(async () => {
    // Wait for the server to be gone: on Windows it still holds its files for a moment after kill(), and the removal below then fails with EPERM
    if (child && child.exitCode === null) {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill();
      await exited;
    }
    removeTempDir(workDir);
  });

  /** `anonymous`: no access token, as a curl would call. Every other call carries the one of the PIN the beforeAll set. */
  async function call(method: string, path: string, init: { headers?: Record<string, string>; body?: unknown; anonymous?: boolean } = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    const headers = { ...(init.anonymous === true ? {} : { Authorization: `Bearer ${accessToken}` }), ...init.headers };
    const response = await fetch(`${baseUrl}/api/modules/queue${path}`, {
      method,
      headers,
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  it('a sensitive route (the DLQ clear) answers 401 elevation-required to a caller without the access token, and never reaches its handler', async () => {
    const { status, body } = await call('POST', '/dlq/whatever/clear', { anonymous: true });
    expect(status).toBe(401);
    expect(body['error']).toBe('elevation-required');
  });

  it('the reads stay open: a GET needs no access token', async () => {
    const { status } = await call('GET', '/history/evt-with-payload', { anonymous: true });
    expect(status).toBe(200);
  });

  it('GET /history/:eventId hands the real eventId to the handler and returns the entry', async () => {
    const { status, body } = await call('GET', '/history/evt-with-payload');
    expect(status).toBe(200);
    expect(body['eventId']).toBe('evt-with-payload');
    expect(body['payload']).toEqual({ a: 1 });
  });

  it('GET /history/:eventId answers 404 with the unknown id in the message (not "undefined")', async () => {
    const { status, body } = await call('GET', '/history/nope');
    expect(status).toBe(404);
    expect(body['error']).toBe('No history entry for eventId nope');
  });

  it('GET /activity counts the events pushed in the last 5 min, 60 min and 24 h', async () => {
    writeRecent();
    const { status, body } = await call('GET', '/activity');
    expect(status).toBe(200);
    expect(body).toEqual({ last5Min: 1, last60Min: 1, last24Hours: 1 });
  });

  it('GET /history (static) still wins over the parameterised route', async () => {
    writeRecent();
    const { status, body } = await call('GET', '/history?limit=1');
    expect(status).toBe(200);
    // the two January events plus the recent one written for the activity counters
    expect(body['total']).toBe(3);
  });

  it('POST /history/:eventId/replay gets the eventId: unknown id is a 404 naming it', async () => {
    const { status, body } = await call('POST', '/history/nope/replay');
    expect(status).toBe(404);
    expect(body['error']).toBe('No history entry found for eventId nope');
  });

  it('POST /history/:eventId/replay gets the eventId: an entry without payload is a 422 naming it', async () => {
    const { status, body } = await call('POST', '/history/evt-no-payload/replay');
    expect(status).toBe(422);
    expect(String(body['error'])).toContain('evt-no-payload');
  });

  it('POST /history/:eventId/replay reaches the daemon check for a replayable entry (503: the daemon is stopped and the failing queue of this test cannot start it)', async () => {
    const { status, body } = await call('POST', '/history/evt-with-payload/replay');
    expect(status).toBe(503);
    expect(String(body['error'])).toContain('failed (exit code 1)');
  });

  it('POST /dlq/:id/replay is routed to the handler (503 from the missing daemon: it runs the subscriber), not rejected as not-found by the router', async () => {
    const { status, body } = await call('POST', '/dlq/some-id/replay');
    expect(status).toBe(503);
    expect(body['error']).not.toBe('not-found');
    expect(String(body['error'])).toContain('failed (exit code 1)');
  });

  // Replaces a test that pinned "an unknown id answers 200 with cleared: 0", which made the dashboard toast "Entry removed" for an entry that did not exist
  it('POST /dlq/:id/clear gets the id and works without any daemon (it edits the DLQ file): an unknown id is a 404 "no such DLQ entry", not a success', async () => {
    const { status, body } = await call('POST', '/dlq/some-id/clear');
    expect(status).toBe(404);
    expect(String(body['error'])).toContain('no such DLQ entry');
    expect(String(body['error'])).toContain('some-id');
  });

  it('POST /push of an event of the reserved queue. namespace, with a real daemon that rejects it, answers 422 with the reason and a fix (never a 200 the toast reads as "pushed")', async () => {
    // A real daemon on the config dir the server reads (port 0: a free one); it is stopped at the end of the test, the other tests expect none
    const service = createQueueService(configDir, { registryDir });
    const daemon = await createDaemon({
      configDir,
      port: 0,
      idleTimeout: null,
      commands: service.commands,
      hooks: { onStart: () => service.onStart(), onShutdown: () => service.onShutdown() },
    });
    try {
      const { status, body } = await call('POST', '/push', { headers: { 'Content-Type': 'application/json' }, body: { event: 'queue.dlq.added', payload: {} } });
      expect(status).toBe(422);
      expect(String(body['error'])).toContain('queue.');
      expect(String(body['error'])).toContain('Fix:');
      expect(body).not.toHaveProperty('status');
    } finally {
      await daemon.stop('signal');
    }
  });

  it('POST /dlq/:id/clear removes the row and says in its message that queue.dlq.removed could not be sent, so no subscriber was told (the clear stands)', async () => {
    const row = { id: 'row-to-clear', event: 'onFoo', payload: {}, meta: { cwd: packageDir, eventId: 'evt-row' }, subscriberId: 's', attempts: 1, lastError: 'x', movedAt: '2026-01-01T00:00:00.000Z' };
    writeFileSync(join(configDir, 'dlq.ndjson'), JSON.stringify(row) + '\n');
    const { status, body } = await call('POST', '/dlq/row-to-clear/clear');
    expect(status).toBe(200);
    expect(body['cleared']).toBe(1);
    expect(String(body['message'])).toContain('Entry removed.');
    expect(String(body['message'])).toContain('queue.dlq.removed (1 entry) event could not be sent, so no subscriber was told');
    expect(readFileSync(join(configDir, 'dlq.ndjson'), 'utf8')).toBe('');
  });

  it('POST /events/:name/push-test refuses an event of the reserved queue. namespace with 400 and the reason (not the 503 of the missing daemon)', async () => {
    const { status, body } = await call('POST', '/events/queue.dlq.added/push-test');
    expect(status).toBe(400);
    expect(String(body['error'])).toContain('queue.dlq.added is emitted by the queue daemon itself');
  });

  it('GET /related/project/:projectId answers 200 with the card of a registered project', async () => {
    const { status, body } = await call('GET', `/related/project/${appProjectId}`);
    expect(status).toBe(200);
    expect(body).toEqual({ title: 'Queue', count: 0, countLabel: 'pending or in the dead-letter queue', items: [], moreUrl: `/modules/queue/history?project=${appProjectId}` });
  });

  it('GET /related/project/:projectId answers 200 for a soft-deleted project', async () => {
    expect((await call('GET', `/related/project/${deletedProjectId}`)).status).toBe(200);
  });

  it('GET /related/project/:projectId answers 404 with { error } naming an unknown id, and 400 with { error } for a malformed one', async () => {
    const unknown = await call('GET', '/related/project/deadbeef');
    expect(unknown.status).toBe(404);
    expect(String(unknown.body['error'])).toContain('deadbeef');
    const malformed = await call('GET', '/related/project/not-an-id');
    expect(malformed.status).toBe(400);
    expect(String(malformed.body['error'])).toContain('not-an-id');
  });

  it('GET /project-scope reads the ?project= query: found for a registered or deleted project, found false (200) for anything else', async () => {
    expect(await call('GET', `/project-scope?project=${appProjectId}`)).toEqual({ status: 200, body: { id: appProjectId, name: 'app', found: true } });
    expect(await call('GET', `/project-scope?project=${deletedProjectId}`)).toEqual({ status: 200, body: { id: deletedProjectId, name: 'gone', found: true } });
    expect(await call('GET', '/project-scope?project=deadbeef')).toEqual({ status: 200, body: { id: 'deadbeef', name: '', found: false } });
    expect(await call('GET', '/project-scope')).toEqual({ status: 200, body: { id: '', name: '', found: false } });
  });

  it('GET /api/slots/queue:project-header answers an empty list when no module contributes, so the ExtensionSlot of the pages renders nothing', async () => {
    const response = await fetch(`${baseUrl}/api/slots/queue:project-header`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it('the read routes work without any daemon', async () => {
    const status = await call('GET', '/status');
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ pendingCount: 0, dlqCount: 0, inFlightCount: 0 });

    const dlq = await call('GET', '/dlq');
    expect(dlq.status).toBe(200);
    expect(dlq.body['entries']).toEqual([]);

    // No cwd: the process working directory. A folder outside every registered project is refused, not read
    const subscribers = await call('GET', '/subscribers');
    expect(subscribers.status).toBe(200);
    expect(Array.isArray(subscribers.body['subscribers'])).toBe(true);
    const outside = await call('GET', `/subscribers?cwd=${encodeURIComponent(configDir)}`);
    expect(outside.status).toBe(400);
    expect(String(outside.body['error'])).toContain('not inside a registered project');
  });

  describe('log files', () => {
    const logsDir = (): string => join(configDir, 'logs');
    const sentinelIntact = (): boolean => existsSync(join(configDir, SENTINEL)) && readFileSync(join(configDir, SENTINEL), 'utf8') === 'keep me';

    it('GET /log-files lists the files with the status of each, today protected, wal and dlq as information', async () => {
      const { status, body } = await call('GET', '/log-files');
      expect(status).toBe(200);
      const logs = body['logs'] as { files: Array<{ name: string; status: string; canDelete: boolean }>; prunableCount: number };
      const byName = new Map(logs.files.map((f) => [f.name, f]));
      expect(byName.get(OLD_DAEMON_LOG)).toMatchObject({ status: 'prune', canDelete: true });
      expect(byName.get(`${utcDay(5)}.ndjson`)).toMatchObject({ status: 'kept', canDelete: true });
      expect(byName.get(`${utcDay(0)}.ndjson`)).toMatchObject({ status: 'protected', canDelete: false });
      expect(logs.prunableCount).toBeGreaterThanOrEqual(3);
      expect((body['queueFiles'] as Array<{ name: string }>).map((q) => q.name)).toEqual(['wal.ndjson', 'dlq.ndjson']);
    });

    it('POST /log-files/:kind/:day/:variant/delete deletes an old file, answers a message, and deleting it again is an idempotent 200', async () => {
      const day = OLD_DELETABLE_LOG.slice(0, 10);
      const first = await call('POST', `/log-files/logs/${day}/daemon/delete`);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ deleted: true, file: OLD_DELETABLE_LOG });
      expect(String(first.body['message'])).toContain(OLD_DELETABLE_LOG);
      expect(existsSync(join(logsDir(), OLD_DELETABLE_LOG))).toBe(false);
      const second = await call('POST', `/log-files/logs/${day}/daemon/delete`);
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ deleted: false });
      expect(String(second.body['message'])).toContain('already gone');
    });

    it("POST delete of today's file is a 409 and the file stays", async () => {
      const { status, body } = await call('POST', `/log-files/logs/${utcDay(0)}/daemon/delete`);
      expect(status).toBe(409);
      expect(String(body['error'])).toContain('protected');
      expect(existsSync(join(logsDir(), `${utcDay(0)}.ndjson`))).toBe(true);
    });

    it.each([
      ['an encoded slash in the day', '/log-files/logs/..%2F..%2Fsentinel/daemon/delete'],
      ['a double-encoded slash', '/log-files/logs/..%252F..%252Fsentinel/daemon/delete'],
      ['an encoded backslash', '/log-files/logs/..%5C..%5Csentinel/daemon/delete'],
      ['a NUL byte', '/log-files/logs/2026-01-02%00/daemon/delete'],
      ['a very long segment', `/log-files/logs/${'a'.repeat(5000)}/daemon/delete`],
      ['an impossible date (2026-02-30)', '/log-files/logs/2026-02-30/daemon/delete'],
      ['an unknown kind', '/log-files/wal/2026-01-02/daemon/delete'],
      ['an unknown kind in the traversal position', '/log-files/..%2F/2026-01-02/daemon/delete'],
      ['an unknown variant', '/log-files/logs/2026-01-02/other/delete'],
      ['the history launcher combination', '/log-files/history/2026-01-02/launcher/delete'],
    ])('POST delete with %s is never a 200 and touches no file outside the log directory', async (_label, path) => {
      const { status, body } = await call('POST', path);
      expect(status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
      expect(status, JSON.stringify(body)).toBeLessThan(500);
      expect(typeof body['error']).toBe('string');
      expect(sentinelIntact()).toBe(true);
      expect(existsSync(join(logsDir(), OLD_DAEMON_LOG))).toBe(true);
    });

    it('POST prune with an unknown kind is a 400 that names the choices', async () => {
      const { status, body } = await call('POST', '/log-files/wal/prune');
      expect(status).toBe(400);
      expect(String(body['error'])).toContain('kind must be one of logs, history');
    });

    // The refusal is app-core's server-wide request guard (>= 21f5150): the module has no guard of its own. The beforeAll probe fails loudly on an older app-core-cli.
    it.each(['cross-site', 'same-site'])('both POST routes are refused by app-core for Sec-Fetch-Site: %s (403 cross-site-request) and delete nothing', async (site) => {
      const headers = { 'Sec-Fetch-Site': site };
      const prune = await call('POST', '/log-files/logs/prune', { headers });
      const del = await call('POST', `/log-files/logs/${OLD_DAEMON_LOG.slice(0, 10)}/daemon/delete`, { headers });
      expect([prune.status, del.status]).toEqual([403, 403]);
      expect([prune.body['error'], del.body['error']]).toEqual(['cross-site-request', 'cross-site-request']);
      expect(existsSync(join(logsDir(), OLD_DAEMON_LOG))).toBe(true);
    });

    it('a POST with a foreign Origin is refused by app-core (403 cross-site-request) and deletes nothing', async () => {
      const { status, body } = await call('POST', `/log-files/logs/${OLD_DAEMON_LOG.slice(0, 10)}/daemon/delete`, { headers: { Origin: 'https://evil.example' } });
      expect(status).toBe(403);
      expect(body['error']).toBe('cross-site-request');
      expect(existsSync(join(logsDir(), OLD_DAEMON_LOG))).toBe(true);
    });

    it('a POST addressed to a Host that is not this machine is refused by app-core (403 host-not-allowed) and deletes nothing', async () => {
      const { status, body } = await rawCall(`${baseUrl}/api/modules/queue/log-files/logs/${OLD_DAEMON_LOG.slice(0, 10)}/daemon/delete`, 'POST', { Host: 'evil.example' });
      expect(status).toBe(403);
      expect(body['error']).toBe('host-not-allowed');
      expect(existsSync(join(logsDir(), OLD_DAEMON_LOG))).toBe(true);
    });

    it('lets Sec-Fetch-Site: same-origin (the dashboard itself) through app-core to the delete route', async () => {
      // A file that is already gone: proves the request got past app-core's guard without needing a fixture
      const { status, body } = await call('POST', '/log-files/logs/2026-01-09/daemon/delete', { headers: { 'Sec-Fetch-Site': 'same-origin' } });
      expect(status).toBe(200);
      expect(body['deleted']).toBe(false);
    });

    it('POST /log-files/logs/prune removes only the files past the retention, keeps recent and today, and reports the freed size', async () => {
      const { status, body } = await call('POST', '/log-files/logs/prune');
      expect(status).toBe(200);
      const deleted = (body['deleted'] as Array<{ file: string }>).map((d) => d.file).sort();
      expect(deleted).toEqual([OLD_DAEMON_LOG, OLD_LAUNCHER_LOG].sort());
      expect(String(body['message'])).toContain('Deleted 2 log files');
      expect(readdirSync(logsDir())).toEqual(expect.arrayContaining([`${utcDay(5)}.ndjson`, `${utcDay(0)}.ndjson`]));
      expect(existsSync(join(logsDir(), OLD_DAEMON_LOG))).toBe(false);
      expect(sentinelIntact()).toBe(true);
      // The history is another directory: its files are untouched
      expect(existsSync(join(configDir, 'history', '2026-01-01.ndjson'))).toBe(true);
    });
  });

  // The Waiters routes read waiters/ and waiters/history/ of the config dir the server reads, with no daemon (none runs here); a live wait is this test process (its pid is alive)
  describe('Waiters routes (files only, no daemon)', () => {
    it('GET /waiters lists a live wait with its figures, and GET /waiters/history lists it as waiting then as matched with its event', async () => {
      const start = Date.now();
      const { registration } = registerFixtureWait(configDir, { name: 'it.live', at: start, pid: process.pid, events: ['onFoo'], whens: ['payload.a=1'], label: 'abc1234' });
      const live = await call('GET', '/waiters');
      expect(live.status).toBe(200);
      expect(live.body).toMatchObject({ count: 1, staleCount: 0, anonymousCount: 0 });
      expect((live.body['waiters'] as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'it.live', eventsText: 'onFoo', whensText: 'payload.a=1', label: 'abc1234', contactText: 'polling only', stale: false });
      expect(JSON.stringify(live.body)).not.toContain(registration.id);

      const waiting = await call('GET', '/waiters/history?outcome=waiting&limit=5&page=0');
      expect(waiting.status).toBe(200);
      expect(waiting.body).toMatchObject({ total: 1, limit: 5, offset: 0 });
      expect((waiting.body['entries'] as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'it.live', outcome: 'waiting' });

      registryAt(configDir, Date.now()).deregister(registration, { outcome: 'matched', eventId: 'evt-with-payload', event: 'onFoo' });
      expect((await call('GET', '/waiters')).body).toMatchObject({ count: 0, waiters: [] });
      const matched = await call('GET', '/waiters/history?name=it.*&outcome=matched');
      expect(matched.status).toBe(200);
      expect((matched.body['entries'] as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'it.live', outcome: 'matched', event: 'onFoo', eventId: 'evt-with-payload' });
    });

    it('GET /waiters/history answers 400 with the reason for an invalid query, over the real router', async () => {
      for (const [query, message] of [['outcome=done', 'outcome must be one of'], ['limit=0', 'limit must be an integer between 1 and 500'], ['page=1&offset=1', 'page and offset cannot be combined'], ['name=a&name=b', 'name must be given once']] as const) {
        const { status, body } = await call('GET', `/waiters/history?${query}`);
        expect(status, query).toBe(400);
        expect(String(body['error']), query).toContain(message);
      }
    });

    it('shows a wait whose process is gone as lost, and the GET writes nothing', async () => {
      // A pid that no process has: far above the pid space of every platform
      registerFixtureWait(configDir, { name: 'it.dead', at: Date.now(), pid: 2_147_483_000 });
      const before = snapshotTree(configDir);
      const { status, body } = await call('GET', '/waiters');
      expect(status).toBe(200);
      expect(body['count']).toBe(0);
      expect(body).not.toHaveProperty('sweptText');
      const history = await call('GET', '/waiters/history?name=it.dead');
      expect((history.body['entries'] as Array<Record<string, unknown>>)[0]).toMatchObject({ name: 'it.dead', outcome: 'lost' });
      expect(snapshotTree(configDir)).toEqual(before);
    });
  });
});
