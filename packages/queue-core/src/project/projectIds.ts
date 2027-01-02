import { findProjectById } from '@wadeck-app/project-sdk';
import type { Registry } from '@wadeck-app/project-sdk';

// A project keeps the ids it had before an id alignment (formerIds): what queue stored under one of them still belongs to it.

/** The current id of the project and its former ones; only `id` itself when no project has it. */
export function projectIdsOf(registry: Registry, id: string): string[] {
  const project = findProjectById(registry, id);
  return project === undefined ? [id] : [project.id, ...(project.formerIds ?? [])];
}

/** Whether a stored `projectId` is one of the ids asked for (one id, or all the ids of a project). */
export function isProjectIdIn(stored: string | undefined, wanted: string | readonly string[]): boolean {
  return stored !== undefined && (typeof wanted === 'string' ? stored === wanted : wanted.includes(stored));
}
