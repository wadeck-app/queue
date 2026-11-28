import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import { createActionRegistry } from '@wadeck-app/queue-core';
import { runSubCommand, type SubDeps } from './subCommand.js';
import { disabledMarker } from './subscriberEntry.js';

// `queue sub disable|enable`, `--disabled`, `--reason` and the list marker, in-process on a throwaway config folder.

let dir: string;
let registryDir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-sub-off-'));
  registryDir = mkdtempSync(join(tmpdir(), 'queue-sub-off-reg-'));
  file = join(dir, 'subscribers.yml');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  rmSync(registryDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function run(args: string[], overrides: Partial<SubDeps> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const deps: SubDeps = {
    configDir: dir,
    cwd: dir,
    registryDir,
    io: { stdout: { write: (s: string) => { out += s; } }, stderr: { write: (s: string) => { err += s; } } },
    isTTY: false,
    actions: () => createActionRegistry(),
    listFromDaemon: () => Promise.reject(new Error('the daemon must not be asked in this test')),
    waitingNow: () => '',
    help: 'HELP\n',
    ...overrides,
  };
  const code = await runSubCommand(args, deps);
  return { code, out, err };
}

const FILE = [
  '# my subscribers',
  'subscribers:',
  '  deploy.done:',
  '    - type: cli',
  '      name: notify   # inline comment',
  '      command: echo done',
  '    - type: cli',
  '      name: glue',
  '      command: ./glue.sh',
  '',
].join('\n');

const subscribers = (): Array<Record<string, unknown>> => (yamlLoad(readFileSync(file, 'utf8')) as { subscribers: { 'deploy.done': Array<Record<string, unknown>> } }).subscribers['deploy.done'];

describe('queue sub disable / enable', () => {
  beforeEach(() => writeFileSync(file, FILE));

  it('disable writes disabled: true and disabledReason, keeps the comments, and says how to undo it', async () => {
    const result = await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'live tests of task-owner']);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Disabled subscriber 'glue'");
    expect(result.out).toContain('queue sub enable deploy.done');
    expect(subscribers()[1]).toMatchObject({ name: 'glue', disabled: true, disabledReason: 'live tests of task-owner' });
    expect(subscribers()[0]).not.toHaveProperty('disabled');
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# my subscribers');
    expect(text).toContain('# inline comment');
  });

  it('disable without a reason is allowed: disabled: true alone', async () => {
    expect((await run(['disable', 'deploy.done', '--name', 'glue'])).code).toBe(0);
    expect(subscribers()[1]).toMatchObject({ disabled: true });
    expect(subscribers()[1]).not.toHaveProperty('disabledReason');
  });

  it('enable removes both fields', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'why']);
    const result = await run(['enable', 'deploy.done', '--name', 'glue']);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Enabled subscriber 'glue'");
    expect(subscribers()[1]).toEqual({ type: 'cli', name: 'glue', command: './glue.sh' });
  });

  it('disable of a subscriber that is already off changes nothing and says so (the reason when it has one)', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'why']);
    const before = readFileSync(file, 'utf8');
    const result = await run(['disable', 'deploy.done', '--name', 'glue']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('is already disabled (why)');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('disable of an off subscriber with a new reason changes the reason', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'first']);
    expect((await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'second'])).code).toBe(0);
    expect(subscribers()[1]).toMatchObject({ disabled: true, disabledReason: 'second' });
  });

  it('enable of a subscriber that is on changes nothing and says so', async () => {
    const before = readFileSync(file, 'utf8');
    const result = await run(['enable', 'deploy.done', '--name', 'glue']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('is already enabled');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('an unknown subscriber is refused and names the fix, nothing is written', async () => {
    const before = readFileSync(file, 'utf8');
    const result = await run(['disable', 'deploy.done', '--name', 'nope']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('[fail]');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });
});

describe('queue sub edit --disabled / --reason / --unset', () => {
  beforeEach(() => writeFileSync(file, FILE));

  it('--disabled --reason through edit does the same as disable', async () => {
    expect((await run(['edit', 'deploy.done', '--name', 'glue', '--disabled', '--reason', 'why'])).code).toBe(0);
    expect(subscribers()[1]).toMatchObject({ disabled: true, disabledReason: 'why' });
  });

  it('--reason alone changes the reason of a subscriber that is already off', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'first']);
    expect((await run(['edit', 'deploy.done', '--name', 'glue', '--reason', 'second'])).code).toBe(0);
    expect(subscribers()[1]).toMatchObject({ disabled: true, disabledReason: 'second' });
  });

  it('--reason alone on a subscriber that is on is refused (a reason only goes with disabled), nothing is written', async () => {
    const before = readFileSync(file, 'utf8');
    const result = await run(['edit', 'deploy.done', '--name', 'glue', '--reason', 'why']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('goes with --disabled');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('--unset reason removes the reason and keeps the subscriber off; --unset disabled switches it on and takes the reason with it, saying so', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'why']);
    expect((await run(['edit', 'deploy.done', '--name', 'glue', '--unset', 'reason'])).code).toBe(0);
    expect(subscribers()[1]).toMatchObject({ disabled: true });
    expect(subscribers()[1]).not.toHaveProperty('disabledReason');

    await run(['edit', 'deploy.done', '--name', 'glue', '--reason', 'again']);
    const result = await run(['edit', 'deploy.done', '--name', 'glue', '--unset', 'disabled']);
    expect(result.code).toBe(0);
    expect(result.err).toContain('removed disabledReason with disabled');
    expect(subscribers()[1]).toEqual({ type: 'cli', name: 'glue', command: './glue.sh' });
  });

  it('--disabled together with --unset disabled contradicts itself and is refused', async () => {
    const result = await run(['edit', 'deploy.done', '--name', 'glue', '--disabled', '--unset', 'disabled']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('contradicts');
  });

  it.each([
    [['--reason', 'one\ntwo'], 'one line'],
    [['--reason', 'x'.repeat(201)], '201 characters'],
  ])('a --reason that is not one short line is refused: %j', async (flags, expected) => {
    const result = await run(['disable', 'deploy.done', '--name', 'glue', ...flags]);
    expect(result.code).toBe(1);
    expect(result.err).toContain(expected);
  });

  it('add --disabled --reason writes a subscriber that is off from the start; --reason without --disabled is refused', async () => {
    expect((await run(['add', 'build.done', '--name', 'quiet', '--type', 'cli', '--command', 'echo q', '--disabled', '--reason', 'not yet'])).code).toBe(0);
    const added = (yamlLoad(readFileSync(file, 'utf8')) as { subscribers: Record<string, Array<Record<string, unknown>>> }).subscribers['build.done']![0];
    expect(added).toMatchObject({ name: 'quiet', disabled: true, disabledReason: 'not yet' });
    const refused = await run(['add', 'build.done', '--name', 'loud', '--type', 'cli', '--command', 'echo l', '--reason', 'why']);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('goes with --disabled');
  });
});

describe('queue sub list shows what is off', () => {
  beforeEach(() => writeFileSync(file, FILE));

  it('the text form marks a disabled subscriber with its reason, or (no reason)', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'live tests']);
    await run(['disable', 'deploy.done', '--name', 'notify']);
    const result = await run(['list', '--scope', 'global'], { isTTY: true });
    expect(result.code).toBe(0);
    expect(result.out).toContain('glue  cli  ./glue.sh  [disabled] live tests');
    expect(result.out).toContain('notify  cli  echo done  [disabled] (no reason)');
  });

  it('--json carries disabled and disabledReason, and nothing for a subscriber that is on', async () => {
    await run(['disable', 'deploy.done', '--name', 'glue', '--reason', 'live tests']);
    const result = await run(['list', '--scope', 'global', '--json']);
    const listed = JSON.parse(result.out) as Array<Record<string, unknown>>;
    expect(listed.find((sub) => sub['subscriberId'] === 'glue')).toMatchObject({ disabled: true, disabledReason: 'live tests' });
    expect(listed.find((sub) => sub['subscriberId'] === 'notify')).not.toHaveProperty('disabled');
  });

  it('the daemon list (no --scope) shows the marker too', async () => {
    const result = await run(['list'], {
      isTTY: true,
      listFromDaemon: async () => [{ subscriberId: 'glue', event: 'deploy.done', type: 'cli', command: './glue.sh', disabled: true, disabledReason: 'why' } as never],
    });
    expect(result.out).toContain('glue  cli  ./glue.sh  [disabled] why');
  });
});

describe('disabledMarker', () => {
  it('is empty for a subscriber that is on', () => {
    expect(disabledMarker({})).toBe('');
    expect(disabledMarker({ disabled: false })).toBe('');
  });
});
