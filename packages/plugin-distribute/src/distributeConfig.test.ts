import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ORIGIN_SEEN_TTL_MS } from '@wadeck-app/queue-core';
import { DistributeConfigError, loadDistributeConfig, REPLAY_MAX_AGE_LIMIT_MS } from './distributeConfig.js';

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

const DAY = 86_400_000;

describe('loadDistributeConfig (distribute.yml of the config directory)', () => {
  it('without the file: replay limit = dedupe TTL minus one day, future tolerance 5 minutes', () => {
    expect(loadDistributeConfig(dir)).toEqual({ replayMaxAgeMs: ORIGIN_SEEN_TTL_MS - DAY, futureToleranceMs: 5 * 60_000, events: [] });
    expect(REPLAY_MAX_AGE_LIMIT_MS).toBe(6 * DAY);
  });

  it('reads replayMaxAge in minutes, hours or days', () => {
    write('replayMaxAge: 36h\n');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(36 * 3600_000);
    write('replayMaxAge: 90m\n');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(90 * 60_000);
    write('replayMaxAge: 2d\n');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(2 * DAY);
  });

  it('reads futureTolerance', () => {
    write('futureTolerance: 20m\n');
    expect(loadDistributeConfig(dir).futureToleranceMs).toBe(20 * 60_000);
  });

  it('an empty file is the defaults', () => {
    write('');
    expect(loadDistributeConfig(dir).replayMaxAgeMs).toBe(6 * DAY);
  });

  it('a limit over TTL minus one day is refused: the margin absorbs the clock skew of the proposer', () => {
    write('replayMaxAge: 7d\n');
    const message = problem();
    expect(message).toContain('7d');
    expect(message).toContain('6d');
    expect(message).toContain('distribute.yml');
    expect(message).toMatch(/Fix:/);
  });

  it('a limit under one hour is refused: a clock a little behind would turn live entries into replays', () => {
    write('replayMaxAge: 30m\n');
    expect(problem()).toContain('minimum of 1h');
  });

  it.each(['futureTolerance: 10s', 'futureTolerance: 2h', 'futureTolerance: soon'])('%s is refused with a fix', (line) => {
    write(`${line}\n`);
    expect(problem()).toMatch(/futureTolerance/);
  });

  it.each(['replayMaxAge: soon', 'replayMaxAge: 0d', 'replayMaxAge: -1d', 'replayMaxAge: 7', 'replayMaxAge: [1]', 'replayMaxAge: 1.5d'])('%s is refused with a fix', (line) => {
    write(`${line}\n`);
    expect(problem()).toMatch(/Fix:/);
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

  it('reads the events list, once each', () => {
    write('events:\n  - on.a\n  - on.b\n  - on.a\n');
    expect(loadDistributeConfig(dir).events).toEqual(['on.a', 'on.b']);
  });

  it.each(['events: on.a', 'events: [1]', 'events: [queue.dlq.added]', 'events: ["a b"]'])('%s is refused with a fix', (line) => {
    write(`${line}\n`);
    expect(problem()).toMatch(/events[\s\S]*Fix:/);
  });
});
