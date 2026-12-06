import { describe, it, expect } from 'vitest';
import { remoteCommand } from './remoteManifestCli.js';

function run(args: string[]): { code: number; out: string; err: string } {
  let out = '';
  let err = '';
  const code = remoteCommand(args, { io: { stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) } } });
  return { code, out, err };
}

describe('queue remote manifest', () => {
  it('prints one JSON manifest v1 and nothing else', () => {
    const { code, out, err } = run(['manifest']);
    expect(code).toBe(0);
    expect(err).toBe('');
    const manifest = JSON.parse(out) as { v: number; entries: { id: string }[] };
    expect(manifest.v).toBe(1);
    expect(manifest.entries.map((entry) => entry.id)).toEqual(['push', 'wait', 'wait-after-id']);
  });

  it('puts the paths of --when in the wait entries', () => {
    const manifest = JSON.parse(run(['manifest', '--when', 'payload.taskId', '--when', 'payload.a.b']).out) as { entries: { text: string }[] };
    expect(manifest.entries[1]!.text).toContain('--when payload.taskId=<v:name(dot)> --when payload.a.b=<v:name(dot)>');
  });

  it.each([
    [['manifest', '--when'], '--when needs a payload path'],
    [['manifest', '--when', 'taskId'], '--when needs a payload path'],
    [['manifest', '--json'], "unexpected argument '--json'"],
    [['bogus'], 'Unknown remote subcommand: bogus'],
    [[], 'Unknown remote subcommand: (none)'],
  ])('%j is refused with the reason, nothing on stdout', (args, reason) => {
    const { code, out, err } = run(args);
    expect(code).toBe(1);
    expect(out).toBe('');
    expect(err).toContain(reason);
  });
});
