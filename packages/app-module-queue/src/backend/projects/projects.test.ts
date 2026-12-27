import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addProject } from '@wadeck-app/project-sdk';
import { listProjectOptions } from './projects.js';
import { makeTempDir, removeTempDir } from '../shared/tempDir.testUtil.js';

let registryDir: string;
// The folders of the registered projects, in one temp dir removed with the rest
let foldersDir: string;

beforeEach(() => {
  registryDir = makeTempDir('app-module-projects-');
  foldersDir = makeTempDir('app-module-projects-folders-');
  mkdirSync(join(foldersDir, 'zed'));
  mkdirSync(join(foldersDir, 'app'));
});

afterEach(() => {
  removeTempDir(registryDir);
  removeTempDir(foldersDir);
});

describe('listProjectOptions', () => {
  it('is empty when no project is registered, so the dashboard shows no selector', () => {
    expect(listProjectOptions(registryDir)).toEqual([]);
  });

  it('lists the registered projects as select options: the id is the value, the name the label, sorted by name', async () => {
    const zed = await addProject(registryDir, { name: 'zed', path: join(foldersDir, 'zed') });
    const app = await addProject(registryDir, { name: 'app', path: join(foldersDir, 'app') });
    expect(listProjectOptions(registryDir)).toEqual([
      { value: app.id, label: 'app' },
      { value: zed.id, label: 'zed' },
    ]);
  });

  it('throws on an unreadable registry, naming it, instead of answering with an empty list', () => {
    writeFileSync(join(registryDir, 'registry.json'), '{ not json');
    expect(() => listProjectOptions(registryDir)).toThrow();
  });
});
