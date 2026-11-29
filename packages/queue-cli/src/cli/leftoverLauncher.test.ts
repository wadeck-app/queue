import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { findLeftoverLaunchers, leftoverLauncherWarnings } from './leftoverLauncher.js';

const scope = join('/g', 'node_modules', '@wadeck-app');

describe('findLeftoverLaunchers', () => {
  it('finds nothing next to a single-package install', () => {
    expect(findLeftoverLaunchers(scope, () => false)).toEqual([]);
  });

  it('finds an old platform package installed on its own, with its path', () => {
    const present = new Set([join(scope, 'queue-cli-darwin-arm64')]);
    expect(findLeftoverLaunchers(scope, (path) => present.has(path))).toEqual([{ name: '@wadeck-app/queue-cli-darwin-arm64', path: join(scope, 'queue-cli-darwin-arm64') }]);
  });

  it('looks at every platform the old releases shipped', () => {
    expect(findLeftoverLaunchers(scope, () => true).map((item) => item.name)).toEqual([
      '@wadeck-app/queue-cli-win32-x64', '@wadeck-app/queue-cli-darwin-arm64', '@wadeck-app/queue-cli-darwin-x64', '@wadeck-app/queue-cli-linux-x64',
    ]);
  });
});

describe('leftoverLauncherWarnings', () => {
  it('names the package, its path and the exact command that removes it', () => {
    const [line] = leftoverLauncherWarnings([{ name: '@wadeck-app/queue-cli-darwin-arm64', path: '/g/x' }]);
    expect(line).toContain('@wadeck-app/queue-cli-darwin-arm64 is still installed at /g/x');
    expect(line).toContain('Fix: npm uninstall -g @wadeck-app/queue-cli-darwin-arm64');
  });

  it('says nothing when there is nothing', () => {
    expect(leftoverLauncherWarnings([])).toEqual([]);
  });
});
