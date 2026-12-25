import { describe, expect, it } from 'vitest';
import { aliasDefinition, applySchemaProblem, distributeEventProblem, distributeManifest, distributePayloadProblem, DistributeCommandError, pushCommandText, PUSH_ALLOW_ENTRY } from './distributeCommand.js';

describe('pushCommandText', () => {
  it('is the typed entry with the event name in place of the type', () => {
    expect(pushCommandText('on.thing.done')).toBe('<@queue> push on.thing.done --stdin --from-machine-log --apply-schema 1 --cli-foreground');
    expect(PUSH_ALLOW_ENTRY).toBe('<@queue> push <e:name(dot)> --stdin --from-machine-log --apply-schema 1 --cli-foreground');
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
    expect(distributePayloadProblem('é'.repeat(3001))).toBeDefined();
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
  it('is manifest v1 with the one push entry and its stdin rule', () => {
    const manifest = distributeManifest();
    expect(manifest.v).toBe(1);
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.entries[0]).toMatchObject({ id: 'push', text: PUSH_ALLOW_ENTRY, stdin: { format: 'json', chars: ['utf8-text'] } });
  });
});

describe('aliasDefinition', () => {
  it('prints the admin line with forward slashes', () => {
    const alias = aliasDefinition({ nodePath: 'C:\\App\\nodejs\\node.exe', launcherPath: 'C:\\Users\\me\\.config\\queue\\launcher\\queue-launch.js', machine: 'yoga6' });
    expect(alias.text).toBe('C:/App/nodejs/node.exe C:/Users/me/.config/queue/launcher/queue-launch.js');
    expect(alias.line).toBe(`machine admin cmd-alias set yoga6 queue "${alias.text}"`);
  });
  it('refuses a space in a path, naming the path and the fix', () => {
    expect(() => aliasDefinition({ nodePath: 'C:/Program Files/nodejs/node.exe', launcherPath: '/a/l.js' })).toThrow(/Program Files.*Fix:/s);
  });
  it('refuses a version-numbered Node unless told', () => {
    const input = { nodePath: 'C:/App/nvm/v24.13.0/node.exe', launcherPath: '/a/l.js' };
    expect(() => aliasDefinition(input)).toThrow(/version number/);
    expect(aliasDefinition({ ...input, allowVersionedNode: true }).text).toContain('v24.13.0');
  });
  it('a placeholder stands for the machine name when it is not given', () => {
    expect(aliasDefinition({ nodePath: '/usr/bin/node', launcherPath: '/h/l.js' }).line).toContain('<this-machine>');
  });
});
