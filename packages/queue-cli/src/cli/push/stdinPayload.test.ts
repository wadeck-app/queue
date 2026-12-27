import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { readStdinPayload, type StdinSource } from './stdinPayload.js';

function source(chunks: string[], over: { isTTY?: boolean; error?: Error } = {}): StdinSource {
  const emitter = new EventEmitter();
  const stdin = Object.assign(emitter, { isTTY: over.isTTY, setEncoding: () => stdin }) as unknown as StdinSource;
  queueMicrotask(() => {
    if (over.error !== undefined) {
      emitter.emit('error', over.error);
      return;
    }
    for (const chunk of chunks) emitter.emit('data', chunk);
    emitter.emit('end');
  });
  return stdin;
}

describe('readStdinPayload', () => {
  it('reads one JSON document, whatever the chunks', async () => {
    expect(await readStdinPayload(source(['{"a":', '1,"\u00e9":"\u20ac"}\n']))).toEqual({ ok: true, payload: { a: 1, '\u00e9': '\u20ac' } });
  });

  it('keeps a JSON scalar or array as the payload (the same as the argument form)', async () => {
    expect(await readStdinPayload(source(['[1,2]']))).toEqual({ ok: true, payload: [1, 2] });
  });

  it('refuses a terminal with the fix', async () => {
    const result = await readStdinPayload(source([], { isTTY: true }));
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('it is a terminal') });
  });

  it('refuses an empty input, never reads it as null', async () => {
    expect(await readStdinPayload(source(['  \n']))).toMatchObject({ ok: false, message: expect.stringContaining('standard input is empty') });
  });

  it('refuses invalid JSON and says so', async () => {
    expect(await readStdinPayload(source(['{"a":']))).toMatchObject({ ok: false, message: expect.stringContaining('not valid JSON') });
  });

  it('refuses an input over the cap instead of cutting it', async () => {
    expect(await readStdinPayload(source(['{"a":"', 'x'.repeat(50), '"}']), 20)).toMatchObject({ ok: false, message: expect.stringContaining('over 20 bytes') });
  });

  it('reports a read error', async () => {
    expect(await readStdinPayload(source([], { error: new Error('boom') }))).toMatchObject({ ok: false, message: expect.stringContaining('boom') });
  });
});
