import { describe, it, expect } from 'vitest';
import { RemoteCommandError, allowLine, manifestPipeline, remoteManifest, whenPathOf, pushCommand, remoteEventProblem, sinceText, waitAllowEntries, waitCommand, waitInputProblem, COMMAND_MAX_CHARS } from './remoteCommand.js';

const ID = '3f2b1c9e-0d4a-4a53-9c1e-5b7d2a8f6e10';
const slice = { event: 'task.status.changed', whens: ['payload.taskId=c4bd94c6'], since: '30m', name: 'remote.thinkcentre', timeoutSeconds: 50 };

describe('pushCommand', () => {
  it('names the event and takes the payload from stdin: no data in the text', () => {
    expect(pushCommand('task.done')).toBe('queue push task.done --stdin --cli-foreground');
  });

  it.each(['', 'a b', 'a;b', 'a$(x)', 'x'.repeat(65), 'a..b', '.a'])('refuses the event name %j', (event) => {
    expect(() => pushCommand(event)).toThrow(RemoteCommandError);
  });
});

describe('waitCommand', () => {
  it('builds the slice with its filter, window, name and JSON output', () => {
    expect(waitCommand(slice)).toBe('queue wait task.status.changed --when payload.taskId=c4bd94c6 --since 30m --timeout 50s --name remote.thinkcentre --json --cli-foreground');
  });

  it('adds the cursor after the window when there is one', () => {
    expect(waitCommand({ ...slice, afterId: ID })).toContain(`--since 30m --after-id ${ID} --timeout 50s`);
  });

  it('no --when when there is no filter', () => {
    expect(waitCommand({ ...slice, whens: [] })).toBe('queue wait task.status.changed --since 30m --timeout 50s --name remote.thinkcentre --json --cli-foreground');
  });

  it.each([
    ['a time of day cannot be typed', { since: '2026-10-18T11:00:00Z' }],
    ['a cursor that is not an event id', { afterId: 'x; rm -rf /' }],
    ['a name without a dot', { name: 'remote' }],
    ['a slice over the peer limit', { timeoutSeconds: 61 }],
    ['a slice of 0 seconds', { timeoutSeconds: 0 }],
    ['a --when of another shape', { whens: ['payload.taskId=a b'] }],
    ['a --when with a shell metacharacter', { whens: ['payload.taskId=$(x)'] }],
    ['a --when that is not on the payload', { whens: ['$.payload.x=1'] }],
  ])('refuses %s', (_label, over) => {
    expect(() => waitCommand({ ...slice, ...over })).toThrow(RemoteCommandError);
  });

  it('refuses a text over the 2048 characters machine allows', () => {
    const whens = Array.from({ length: 60 }, (_, i) => `payload.f${i}=${'v'.repeat(40)}`);
    expect(() => waitCommand({ ...slice, whens })).toThrow(new RegExp(`over the ${COMMAND_MAX_CHARS}`));
  });
});

describe('what the admin signs', () => {
  it('one entry without the cursor and one with it, the path of each --when in the entry and its value typed', () => {
    expect(waitAllowEntries(['payload.taskId'])).toEqual([
      'queue wait <e:name(dot)> --when payload.taskId=<v:name(dot)> --since <d:duration(1,31536000)> --timeout <t:duration(1,60)> --name <n:name(dot)> --json --cli-foreground',
      'queue wait <e:name(dot)> --when payload.taskId=<v:name(dot)> --since <d:duration(1,31536000)> --after-id <a:uuid> --timeout <t:duration(1,60)> --name <n:name(dot)> --json --cli-foreground',
    ]);
  });

  it('declares the JSON input of a push on the allow line, not of a wait', () => {
    expect(allowLine('box', 'queue push <e:name(dot)> --stdin', true)).toBe('machine admin allow box --stdin json --stdin-max 64k --stdin-chars utf8-text -- queue push <e:name(dot)> --stdin');
    expect(allowLine('box', 'queue wait <e:name(dot)>', false)).toBe('machine admin allow box -- queue wait <e:name(dot)>');
  });

  it('every command built here matches the shape of an entry once its placeholders are typed (no value outside the grammar)', () => {
    const text = waitCommand({ ...slice, afterId: ID });
    // <e:name(dot)> <v:name(dot)> <d:duration(1,31536000)> <a:uuid> <t:duration(1,60)> <n:name(dot)>
    const shape = /^queue wait [\w-]+(\.[\w-]+)* --when payload\.taskId=[\w-]+(\.[\w-]+)* --since \d+[smhd] --after-id [0-9a-f-]{36} --timeout \d+s --name [\w-]+(\.[\w-]+)* --json --cli-foreground$/;
    expect(text).toMatch(shape);
  });
});

describe('remoteEventProblem', () => {
  it('accepts a dotted name of 64 characters', () => {
    expect(remoteEventProblem(`a.${'b'.repeat(62)}`)).toBeUndefined();
  });
  it('explains the 64 characters machine types', () => {
    expect(remoteEventProblem('x'.repeat(65))).toContain('64 characters');
  });
});

describe('every command ends with --cli-foreground', () => {
  it('push and wait both carry it: machine starts them with pipes and the queue shim would otherwise discard the output and the standard input', () => {
    expect(pushCommand('a.b').endsWith(' --cli-foreground')).toBe(true);
    expect(waitCommand({ event: 'a.b', whens: [], since: '1s', name: 'remote.x', timeoutSeconds: 5 }).endsWith(' --json --cli-foreground')).toBe(true);
  });
});

describe('sinceText', () => {
  it('seconds while machine spells the duration with 6 digits, whole minutes after that (a 30-day window)', () => {
    expect(sinceText(1800)).toBe('1800s');
    expect(sinceText(999_999)).toBe('999999s');
    expect(sinceText(30 * 86_400)).toBe('43200m');
    expect(() => waitCommand({ ...slice, since: sinceText(30 * 86_400 + 10) })).not.toThrow();
  });
});

describe('waitInputProblem', () => {
  it('accepts what a wait can send and names what it cannot, before the first slice', () => {
    expect(waitInputProblem({ event: 'a.b', whens: ['payload.x=1'], afterId: ID })).toBeUndefined();
    expect(waitInputProblem({ event: 'a.b', whens: [], afterId: 'abc' })).toContain('not an event id');
    expect(waitInputProblem({ event: 'a.b', whens: ['payload.a!=b'] })).toContain('cannot be sent to a peer');
    expect(waitInputProblem({ event: 'x'.repeat(65), whens: [] })).toContain('64 characters');
  });
});

describe('remoteManifest', () => {
  it('lists the push entry with its JSON stdin rule and the two wait entries, texts identical to the typed entries of the refusal', () => {
    const manifest = remoteManifest(['payload.taskId']);
    expect(manifest).toMatchObject({ v: 1, name: 'queue remote' });
    expect(manifest.entries.map((entry) => entry.id)).toEqual(['push', 'wait', 'wait-after-id']);
    expect(manifest.entries[0]).toMatchObject({ text: 'queue push <e:name(dot)> --stdin --cli-foreground', stdin: { format: 'json', chars: ['utf8-text'], max: '64k' } });
    expect(manifest.entries.slice(1).map((entry) => entry.text)).toEqual(waitAllowEntries(['payload.taskId']));
    expect(manifest.entries[1]!.stdin).toBeUndefined();
  });

  it('every text is printable ASCII within the 512 characters of the manifest, every why is one line', () => {
    for (const entry of remoteManifest(['payload.a', 'payload.b.c']).entries) {
      expect(entry.text).toMatch(/^[\x20-\x7e]{1,512}$/);
      expect(entry.why).toMatch(/^[\x20-\x7e]{1,200}$/);
    }
  });

  it('a path given twice is one entry set', () => {
    expect(remoteManifest(['payload.a', 'payload.a']).entries[1]!.text).toBe(waitAllowEntries(['payload.a'])[0]);
  });

  it('whenPathOf reads the path of a --when and refuses what cannot be typed', () => {
    expect(whenPathOf('payload.taskId=abc')).toBe('payload.taskId');
    expect(whenPathOf('payload.a.b')).toBe('payload.a.b');
    expect(whenPathOf('taskId')).toBeUndefined();
    expect(whenPathOf('payload.a b')).toBeUndefined();
    expect(whenPathOf('payload.')).toBeUndefined();
  });

  it('the pipeline names the peer and carries the paths', () => {
    expect(manifestPipeline('box', ['payload.x'])).toBe('queue plugin remote manifest --when payload.x --cli-foreground | machine batch-allow box --manifest -');
  });
});
