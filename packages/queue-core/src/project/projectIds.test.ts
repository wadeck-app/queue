import { describe, expect, it } from 'vitest';
import type { Registry } from '@wadeck-app/project-sdk';
import { isProjectIdIn, projectIdsOf } from './projectIds.js';

const registry = { schemaVersion: 1, projects: [{ id: 'bbbbbbbb', formerIds: ['aaaaaaaa'], name: 'app', aliases: [], paths: [] }] } as unknown as Registry;

describe('project ids', () => {
  it('answers the current id first, then the former ones, for either of them', () => {
    expect(projectIdsOf(registry, 'bbbbbbbb')).toEqual(['bbbbbbbb', 'aaaaaaaa']);
    expect(projectIdsOf(registry, 'aaaaaaaa')).toEqual(['bbbbbbbb', 'aaaaaaaa']);
  });

  it('keeps an id no project has', () => {
    expect(projectIdsOf(registry, 'cccccccc')).toEqual(['cccccccc']);
  });

  it('matches a stored id against one id or a set, never a missing one', () => {
    expect(isProjectIdIn('aaaaaaaa', ['bbbbbbbb', 'aaaaaaaa'])).toBe(true);
    expect(isProjectIdIn('aaaaaaaa', 'bbbbbbbb')).toBe(false);
    expect(isProjectIdIn(undefined, ['bbbbbbbb'])).toBe(false);
  });
});
