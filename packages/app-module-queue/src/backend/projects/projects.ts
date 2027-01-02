import { findProjectById, findProjectIncludingDeleted, loadRegistry } from '@wadeck-app/project-sdk';
import { projectIdsOf } from '@wadeck-app/queue-core';
import { InvalidQueryError } from '../shared/errors.js';

/**
 * The registered projects as the options of a dashboard select (History and DLQ filter by `project`): the id is the value, the name the label.
 * An unreadable registry throws: an empty list would hide the selector without saying why.
 */
export function listProjectOptions(registryDir: string): Array<{ value: string; label: string }> {
  return loadRegistry(registryDir)
    .projects.map((project) => ({ value: project.id, label: project.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The id of a registered project: 8 lowercase hexadecimal characters. */
export const PROJECT_ID_PATTERN = /^[0-9a-f]{8}$/;

/** Throws the 400 message every route that takes a project id shares (`/dlq`, `/related/project/:projectId`). */
export function assertProjectId(value: unknown): string {
  if (typeof value !== 'string' || !PROJECT_ID_PATTERN.test(value)) {
    throw new InvalidQueryError(`project must be the id of a registered project (8 hexadecimal characters, project list shows them), got: ${JSON.stringify(value)}`);
  }
  return value;
}

/** The live project of a current or former id, else the removed project of that id. */
export function findProject(registryDir: string, id: string): ReturnType<typeof findProjectIncludingDeleted> {
  const live = findProjectById(loadRegistry(registryDir), id);
  return live === undefined ? findProjectIncludingDeleted(registryDir, id) : { project: live, deleted: false };
}

/** The ids a `project` filter covers: the current id of the project and its former ones. */
export function projectFilterIds(registryDir: string, id: string): string[] {
  return projectIdsOf(loadRegistry(registryDir), id);
}
