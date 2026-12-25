import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ORIGIN_SEEN_TTL_MS } from '@wadeck-app/queue-core';
import { DistributeConfigError, loadDistributeConfig } from './distributeConfig.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-distcfg-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const write = (text: string): void => writeFileSync(join(dir, 'distribute.yml'), text);
const problem = (): string => {
  try {
    loadDistributeConfig(dir);
  } catch (error) {
    expect(error).toBeInstanceOf(DistributeConfigError);
    return (error as Error).message;
  }
  throw new Error('expected loadDistributeConfig to throw');
};

describe('loadDistributeConfig (distribute.yml of the config directory)', () => {
  it('without the file the replay limit is the dedupe TTL of the queue', () => {
    expect(loadDistributeConfig(dir)).toEqual({ replayMaxAgeMs: ORIGIN_SEEN_TTL_MS });
  });

  it('reads replayMaxAge in minutes, hours or days', () => {
    write('replayMaxAge: 36h\n');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(36 * 3600_000);
    write('replayMaxAge: 90m\n');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(90 * 60_000);
    write('replayMaxAge: 2d\n');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(2 * 24 * 3600_000);
  });

  it('an empty file is the defaults', () => {
    write('');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(ORIGIN_SEEN_TTL_MS);
  });

  it('a limit over the dedupe TTL is refused: an entry the dedupe set forgot would run again', () => {
    write('replayMaxAge: 8d\n');
    const message = problem();
    expect(message).toContain('8d');
    expect(message).toContain('7d');
    expect(message).toContain('distribute.yml');
    expect(message).toMatch(/Fix:/);
  });

  it.each(['replayMaxAge: soon', 'replayMaxAge: 0d', 'replayMaxAge: -1d', 'replayMaxAge: 7', 'replayMaxAge: [1]', 'replayMaxAge: 1.5d'])('%s is refused with a fix', (line) => {
    write(`${line}\n`);
    expect(problem()).toMatch(/replayMaxAge.*\nFix:|Fix:/s);
  });

  it('an unknown key is refused (a typo must not silently keep the default)', () => {
    write('replayMaxAg: 1d\n');
    expect(problem()).toContain('replayMaxAg');
  });

  it('a file that is not a mapping, or not YAML, is refused naming the file', () => {
    write('- a\n- b\n');
    expect(problem()).toContain('distribute.yml');
    write('replayMaxAge: [unclosed\n');
    expect(problem()).toContain('distribute.yml');
  });
});
