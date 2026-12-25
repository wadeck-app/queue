import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RefreshLauncherDeps {
  configDir: string;
  /** `bin/queue.js` of the installed package (after the update). */
  binPath: string;
  /** Runs `node <binPath> distribute launcher`; throws when it fails. */
  run: (binPath: string) => void;
  log: (line: string) => void;
}

/** The text `queue distribute launcher` leaves, read here without importing the queue runtime (the updater bundle must not). */
function launcherPointsAt(configDir: string, binPath: string): boolean {
  try {
    return readFileSync(join(configDir, 'launcher', 'queue-launch.js'), 'utf8').includes(JSON.stringify(binPath));
  } catch {
    return false;
  }
}

/**
 * After an install, the signed alias of `machine distribute` must still reach the installed queue: the launcher it points at is rewritten by the NEW install
 * (`queue distribute launcher`, which knows its own path). Nothing is run when the launcher already points at this install. A failure is told with the command to run by hand.
 */
export function refreshLauncherAfterUpdate(deps: RefreshLauncherDeps): void {
  if (launcherPointsAt(deps.configDir, deps.binPath)) {
    return;
  }
  try {
    deps.run(deps.binPath);
    deps.log(`distribute: launcher refreshed for ${deps.binPath}`);
  } catch (err) {
    deps.log(`[warn] distribute: the launcher was NOT refreshed (${err instanceof Error ? err.message : String(err)}); the signed alias of 'machine distribute' may point at a removed install. Fix: run 'queue distribute launcher'.`);
  }
}

/** The real runner: the Node that runs the updater starts the new shim. */
export function runLauncherCommand(binPath: string): void {
  execFileSync(process.execPath, [binPath, 'distribute', 'launcher', '--cli-foreground'], { stdio: 'pipe', timeout: 30_000, windowsHide: true });
}
