import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { distributeMain } from './distributeMain.js';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const DAY = 86_400_000;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-distmain-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Run { code: number; out: string; err: string; pushes: Array<{ bundle: string; args: string[] }> }

let stdinText = '{"n":1}';
let rows: Array<{ eventId: string; event: string; ts: string }> = [];
beforeEach(() => {
  rows = [];
  stdinText = '{"n":1}';
});

function run(args: string[], env: NodeJS.ProcessEnv = {}, nodePath = '/usr/local/bin/node'): Run {
  const result: Run = { code: 0, out: '', err: '', pushes: [] };
  result.code = distributeMain(args, {
    env: { QUEUE_CONFIG_DIR: dir, QUEUE_CLI_BUNDLE: '/pkg/queue.cjs', ...env },
    nowMs: () => NOW,
    nodePath,
    io: { stdout: { write: (t) => (result.out += t) }, stderr: { write: (t) => (result.err += t) } },
    replayedSince: () => rows,
    readStdin: () => stdinText,
    pushToQueue: (bundle, pushArgs) => {
      result.pushes.push({ bundle, args: pushArgs });
      return 0;
    },
  });
  return result;
}

const at = (ageMs: number): string => String(Math.floor((NOW - ageMs) / 1000));
const applyArgs = ['apply', 'push', 'on.thing', '--stdin', '--apply-schema', '1', '--cli-foreground'];

describe('manifest', () => {
  it('prints only the JSON manifest on stdout', () => {
    writeFileSync(join(dir, 'distribute.yml'), 'events:\n  - on.thing\n  - on.other\n');
    const result = run(['manifest']);
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(JSON.parse(result.out).entries.map((e: { text: string }) => e.text)).toEqual([
      '<@queue> apply push on.thing --stdin --apply-schema 1 --cli-foreground',
      '<@queue> apply push on.other --stdin --apply-schema 1 --cli-foreground',
    ]);
  });
  it('fails without an events list, naming the fix', () => {
    const result = run(['manifest']);
    expect(result.code).toBe(1);
    expect(result.err).toContain("'events'");
  });
  it('refuses an extra argument', () => expect(run(['manifest', 'x']).code).toBe(1));
});

describe('missed', () => {
  it('says there is nothing, exit 0', () => {
    const result = run(['missed']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('no event was recorded as replayed');
  });
  it('lists what the history holds as replayed', () => {
    rows = [{ eventId: 'e-9', event: 'on.thing', ts: new Date(NOW - 2 * DAY).toISOString() }];
    expect(run(['missed']).out).toContain('  2d  on.thing  e-9');
  });
  it('refuses an extra argument', () => expect(run(['missed', 'x']).code).toBe(1));
});

describe('alias', () => {
  it('prints the admin line: this Node, the bin of this install, plugin distribute; warns about the placeholder', () => {
    const result = run(['alias'], { QUEUE_CLI_SHIM: '/pkg/bin/queue.js' });
    expect(result.code).toBe(0);
    expect(result.out).toBe('machine admin cmd-alias set <this-machine> queue "/usr/local/bin/node /pkg/bin/queue.js plugin distribute"\n');
    expect(result.err).toContain('--machine');
  });
  it('is quiet on stderr when the machine is named', () => {
    const result = run(['alias', '--machine', 'yoga6'], { QUEUE_CLI_SHIM: '/pkg/bin/queue.js' });
    expect(result.err).toBe('');
    expect(result.out).toContain('cmd-alias set yoga6 queue');
  });
  it('without the installed shim it says to run the global install', () => {
    const result = run(['alias']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('not an installed package');
  });
  it('--check: ok when the signed text is this install, else the line to sign again', () => {
    const env = { QUEUE_CLI_SHIM: '/pkg/bin/queue.js' };
    expect(run(['alias', '--check', '/usr/local/bin/node /pkg/bin/queue.js plugin distribute'], env).out).toContain('[ok] the signed alias matches');
    const stale = run(['alias', '--machine', 'yoga6', '--check', '/usr/local/bin/node /old/bin/queue.js plugin distribute'], env);
    expect(stale.code).toBe(1);
    expect(stale.err).toContain('fails before queue starts');
    expect(stale.err).toContain('machine admin cmd-alias set yoga6 queue "/usr/local/bin/node /pkg/bin/queue.js plugin distribute"');
  });
  it('refuses a versioned Node', () => {
    const env = { QUEUE_CLI_SHIM: '/pkg/bin/queue.js' };
    const refused = run(['alias', '--node', '/opt/nvm/v24.13.0/bin/node'], env);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('--allow-versioned-node');
    expect(run(['alias', '--node', '/opt/nvm/v24.13.0/bin/node', '--allow-versioned-node'], env).code).toBe(0);
  });
  it('refuses a flag without value and an unknown flag', () => {
    expect(run(['alias', '--node']).code).toBe(1);
    expect(run(['alias', '--bogus']).code).toBe(1);
  });
});

describe('apply push', () => {
  beforeEach(() => writeFileSync(join(dir, 'distribute.yml'), 'events:\n  - on.thing\n'));
  it('refuses an event this node does not list, naming the file and the fix', () => {
    const result = run(['apply', 'push', 'on.other', '--stdin', '--apply-schema', '1'], { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: at(1000) });
    expect(result.code).toBe(10);
    expect(result.err).toContain("not in the 'events' list");
    expect(result.err).toContain('on.thing');
    expect(result.pushes).toEqual([]);
  });
  it('a live entry: the proposal id is the origin id, no --replayed, nothing on stderr', () => {
    const result = run(applyArgs, { MACHINE_LOG_PROPOSAL_ID: 'prop-1', MACHINE_LOG_AT: at(60_000) });
    expect(result.code).toBe(0);
    expect(result.pushes).toEqual([{ bundle: '/pkg/queue.cjs', args: ['push', 'on.thing', '--stdin', '--origin-id', 'prop-1'] }]);
    expect(result.err).toBe('');
  });
  it('an old entry: --replayed, and a WARNING that no subscriber ran', () => {
    const result = run(applyArgs, { MACHINE_LOG_PROPOSAL_ID: 'prop-2', MACHINE_LOG_AT: at(7 * DAY) });
    expect(result.pushes[0]!.args).toEqual(['push', 'on.thing', '--stdin', '--origin-id', 'prop-2', '--replayed']);
    expect(result.err).toContain('[warn]');
    expect(result.err).toContain('NO subscriber ran');
  });
  it.each([['', /standard input is empty/], ['   \n', /standard input is empty/], ['{oops', /not valid JSON/], [JSON.stringify({ x: 'a'.repeat(7000) }), /over the 6000/]])('a body of %j is refused with 10 (same verdict on every node), nothing pushed', (body, message) => {
    stdinText = body;
    const result = run(applyArgs, { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: at(1000) });
    expect(result.code).toBe(10);
    expect(result.err).toMatch(message);
    expect(result.pushes).toEqual([]);
  });
  it('the exit code of queue push is the result', () => {
    const result: { code: number } = { code: -1 };
    result.code = distributeMain(applyArgs, {
      env: { QUEUE_CONFIG_DIR: dir, QUEUE_CLI_BUNDLE: '/pkg/queue.cjs', MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: at(1000) },
      nowMs: () => NOW,
      nodePath: 'node',
      io: { stdout: { write: () => undefined }, stderr: { write: () => undefined } },
      replayedSince: () => [],
      readStdin: () => '{}',
      pushToQueue: () => 7,
    });
    expect(result.code).toBe(7);
  });
  it.each([
    [['apply', 'push', 'on.thing', '--stdin', '--cli-foreground'], /--apply-schema is missing/],
    [['apply', 'push', 'on.thing', '--stdin', '--apply-schema', '2'], /queue cli update/],
    [['apply', 'push', 'on.thing', '--apply-schema', '1'], /--stdin is missing/],
    [['apply', 'push', 'queue.x', '--stdin', '--apply-schema', '1'], /reserved/],
    [['apply', 'push', 'on.thing', '--stdin', '--apply-schema', '1', '--origin-id', 'x'], /unexpected argument '--origin-id'/],
    [['apply', 'pull', 'on.thing'], /apply needs 'push <event>'/],
  ])('refuses %j without pushing anything (exit 10, 75 for a newer apply schema)', (args, message) => {
    const result = run(args, { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: at(1000) });
    expect(result.code).toBe(args.includes('2') ? 75 : 10);
    expect(result.err).toMatch(message);
    expect(result.pushes).toEqual([]);
  });
  it('a missing MACHINE_LOG variable is refused naming it; a far-future date too', () => {
    const missing = run(applyArgs);
    expect(missing.code).toBe(10);
    expect(missing.err).toContain('MACHINE_LOG_PROPOSAL_ID');
    const future = run(applyArgs, { MACHINE_LOG_PROPOSAL_ID: 'p', MACHINE_LOG_AT: at(-DAY) });
    expect(future.code).toBe(10);
    expect(future.err).toContain('in the future');
    expect(future.pushes).toEqual([]);
  });
  it('without QUEUE_CLI_BUNDLE or QUEUE_CONFIG_DIR it says how it must be started', () => {
    expect(run(applyArgs, { QUEUE_CLI_BUNDLE: '' }).err).toContain('QUEUE_CLI_BUNDLE');
    expect(run(applyArgs, { QUEUE_CONFIG_DIR: '' }).err).toContain('QUEUE_CONFIG_DIR');
  });
});

it('help and unknown subcommand', () => {
  expect(run([]).out).toContain('queue plugin distribute');
  expect(run(['nope']).err).toContain('Usage: queue plugin distribute');
});

describe('alias --bin', () => {
  it('names the install through a stable path, and the versioned real path is refused', () => {
    const env = { QUEUE_CLI_SHIM: '/n/v24.13.0/node_modules/@wadeck-app/queue-cli/bin/queue.js' };
    expect(run(['alias'], env).code).toBe(1);
    const ok = run(['alias', '--machine', 'm', '--bin', '/n/current/node_modules/@wadeck-app/queue-cli/bin/queue.js'], env);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('"/usr/local/bin/node /n/current/node_modules/@wadeck-app/queue-cli/bin/queue.js plugin distribute"');
  });
});
