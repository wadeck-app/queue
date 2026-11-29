/**
 * Before queue-cli became one JavaScript package (2026-11-29) it came with a platform package holding a Go executable (`queue.exe` / `queue`), unsigned: a company MDM flags it.
 * An update removes the copy nested in `queue-cli`, but a copy installed on its own (a top-level `@wadeck-app/queue-cli-<platform>` of an older global install) stays on disk.
 * `queue cli self-check` says so and gives the command that removes it; nothing is ever deleted here.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const LEFTOVER_PLATFORM_PACKAGES = ['queue-cli-win32-x64', 'queue-cli-darwin-arm64', 'queue-cli-darwin-x64', 'queue-cli-linux-x64'] as const;

export interface LeftoverLauncher {
  /** The package name, e.g. `@wadeck-app/queue-cli-darwin-arm64`. */
  name: string;
  path: string;
}

/** The old platform packages installed next to this package (`<node_modules>/@wadeck-app/queue-cli`), empty when there is none. */
export function findLeftoverLaunchers(scopeDir: string, exists: (path: string) => boolean = existsSync): LeftoverLauncher[] {
  return LEFTOVER_PLATFORM_PACKAGES.filter((name) => exists(join(scopeDir, name))).map((name) => ({ name: `@wadeck-app/${name}`, path: join(scopeDir, name) }));
}

/** The warning lines for what was found, one per package, each with the exact command that removes it. */
export function leftoverLauncherWarnings(found: readonly LeftoverLauncher[]): string[] {
  return found.map((item) => `${item.name} is still installed at ${item.path}: it holds the old unsigned queue executable, which queue no longer uses and a company MDM can flag. Fix: npm uninstall -g ${item.name}`);
}
