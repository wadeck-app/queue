import { describe, expect, it } from 'vitest';
import { aliasDefinition, aliasMismatch, applySchemaProblem, distributeEventProblem, distributeManifest, distributePayloadProblem, DistributeCommandError, pushCommandText, pushAllowEntry } from './distributeCommand.js';

// A Windows drive prefix, joined here so the tests of the path normalisation stay on the same strings on every OS
const DRIVE = 'C:';

describe('pushCommandText', () => {
  it('is the typed entry with the event name in place of the type', () => {
    expect(pushCommandText('on.thing.done')).toBe('<@queue> apply push on.thing.done --stdin --apply-schema 1 --cli-foreground');
    expect(pushAllowEntry('on.thing')).toBe('<@queue> apply push on.thing --stdin --apply-schema 1 --cli-foreground');
  });

  it.each(['', 'a b', 'a;b', 'queue.start', 'queue', `x${'y'.repeat(70)}`, 'a..b'])('refuses the event %j', (event) => {
    expect(distributeEventProblem(event)).toBeDefined();
    expect(() => pushCommandText(event)).toThrow(DistributeCommandError);
  });
});

describe('distributePayloadProblem', () => {
  it('accepts up to 6000 bytes and refuses more, with the fix', () => {
    expect(distributePayloadProblem('x'.repeat(6000))).toBeUndefined();
    expect(distributePayloadProblem('x'.repeat(6001))).toContain('send an id');
  });
  it('counts bytes, not characters', () => {
    expect(distributePayloadProblem('\u00e9'.repeat(3001))).toBeDefined();
  });
});

describe('applySchemaProblem', () => {
  it('accepts the known number', () => expect(applySchemaProblem('1')).toBeUndefined());
  it('refuses a missing one, naming the fix', () => expect(applySchemaProblem(undefined)).toContain('--apply-schema is missing'));
  it('refuses an unknown one with the cause and the fix: update queue on this node', () => {
    const problem = applySchemaProblem('2')!;
    expect(problem).toContain('apply schema 2');
    expect(problem).toContain('queue cli update');
  });
  it.each(['0', 'abc', '1.5', '-1', ''])('refuses %j as not a number', (raw) => expect(applySchemaProblem(raw)).toContain('not a schema number'));
});

describe('distributeManifest', () => {
  it('is manifest v1 with one literal push entry per event and its stdin rule', () => {
    const manifest = distributeManifest(['on.a', 'on.b']);
    expect(manifest.v).toBe(1);
    expect(manifest.entries.map((entry) => entry.text)).toEqual([pushAllowEntry('on.a'), pushAllowEntry('on.b')]);
    expect(manifest.entries[0]).toMatchObject({ id: 'push-on-a', stdin: { format: 'json', chars: ['utf8-text'] } });
  });
  it('ids use only [a-z0-9-], at most 40 characters, and stay unique when names collapse', () => {
    const ids = distributeManifest(['On.A_b', 'on.a-b', `on.${'x'.repeat(60)}`]).entries.map((entry) => entry.id);
    expect(ids.every((id) => /^[a-z0-9-]{1,40}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(3);
  });
  it('refuses an empty list, naming the file key and the fix', () => {
    expect(() => distributeManifest([])).toThrow(/events.*Fix:/s);
  });
  it('refuses a reserved or malformed name', () => {
    expect(() => distributeManifest(['queue.dlq.added'])).toThrow(/reserved/);
    expect(() => distributeManifest(['a b'])).toThrow(DistributeCommandError);
  });
});

describe('aliasDefinition', () => {
  it('prints the admin line with forward slashes', () => {
    const alias = aliasDefinition({ nodePath: `${DRIVE}\\App\\nodejs\\node.exe`, shimPath: `${DRIVE}\\Users\\me\\npm\\node_modules\\@wadeck-app\\queue-cli\\bin\\queue.js`, machine: 'yoga6' });
    expect(alias.text).toBe(`${DRIVE}/App/nodejs/node.exe ${DRIVE}/Users/me/npm/node_modules/@wadeck-app/queue-cli/bin/queue.js plugin distribute`);
    expect(alias.line).toBe(`machine admin cmd-alias set yoga6 queue "${alias.text}"`);
  });
  it('refuses a space in a path, naming the path and the fix', () => {
    expect(() => aliasDefinition({ nodePath: `${DRIVE}/Program Files/nodejs/node.exe`, shimPath: '/a/bin/queue.js' })).toThrow(/Program Files.*Fix:/s);
  });
  it('refuses a version-numbered Node unless told', () => {
    const input = { nodePath: `${DRIVE}/App/nvm/v24.13.0/node.exe`, shimPath: '/a/bin/queue.js' };
    expect(() => aliasDefinition(input)).toThrow(/version number/);
    expect(aliasDefinition({ ...input, allowVersionedNode: true }).text).toContain('v24.13.0');
  });
  it('refuses a version-numbered install path too (the global folder of an nvm Node)', () => {
    expect(() => aliasDefinition({ nodePath: '/usr/bin/node', shimPath: '/n/v24.13.0/lib/node_modules/@wadeck-app/queue-cli/bin/queue.js' })).toThrow(/queue install path.*version number/s);
  });
  it('a placeholder stands for the machine name when it is not given', () => {
    expect(aliasDefinition({ nodePath: '/usr/bin/node', shimPath: '/h/bin/queue.js' }).line).toContain('<this-machine>');
  });
});

describe('aliasMismatch', () => {
  it('is undefined for the same text, whatever the slashes and the edges', () => expect(aliasMismatch(`${DRIVE}/a/node.exe ${DRIVE}/b/queue.js plugin distribute`, ` ${DRIVE}\\a\\node.exe ${DRIVE}\\b\\queue.js plugin distribute\n`)).toBeUndefined());
  it('says the signed text is not the one of this install', () => expect(aliasMismatch('/a/node /new/queue.js plugin distribute', '/a/node /old/queue.js plugin distribute')).toContain('before queue starts'));
});
