// Plugins shipped with an install (`<package>/plugins/<name>.cjs`): how they are started, and the call that tells them an install happened.
// Node built-ins only: the updater bundle must not import the queue runtime.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

/** The names of the plugins in `<packageDir>/plugins`, sorted. */
export function listPlugins(packageDir: string): string[] {
  const dir = join(packageDir, 'plugins');
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((file) => file.endsWith('.cjs'))
    .map((file) => file.slice(0, -4))
    .filter((name) => PLUGIN_NAME_PATTERN.test(name))
    .sort();
}

/**
 * What a plugin gets to know about this install: its bundle (`queue.cjs`, runs any queue command with the Node of the caller), its shim (`bin/queue.js`, only in an
 * installed package) and the config directory. Nothing else: a plugin keeps its own settings.
 */
export function pluginEnvironment(packageDir: string, configDir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const shim = join(packageDir, 'bin', 'queue.js');
  const env: NodeJS.ProcessEnv = { ...base, QUEUE_CLI_BUNDLE: join(packageDir, 'queue.cjs'), QUEUE_CONFIG_DIR: configDir };
  if (existsSync(shim)) {
    env['QUEUE_CLI_SHIM'] = shim;
  } else {
    delete env['QUEUE_CLI_SHIM'];
  }
  return env;
}

export interface PostUpdateDeps {
  packageDir: string;
  configDir: string;
  log: (line: string) => void;
  /** Test seam: runs one plugin file with these arguments and environment. */
  run?: (file: string, args: string[], env: NodeJS.ProcessEnv) => { status: number | null; stderr: string; error?: Error };
}

function realRun(file: string, args: string[], env: NodeJS.ProcessEnv): { status: number | null; stderr: string; error?: Error } {
  const result = spawnSync(process.execPath, [file, ...args], { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return { status: result.status, stderr: result.stderr ?? '', ...(result.error !== undefined && { error: result.error }) };
}

/**
 * After an install: every plugin of the NEW package is started with `post-update`, to refresh what it keeps outside the install (a plugin that has nothing to do
 * exits 0 at once). A failure never stops the update; it is told with the plugin's own first stderr line and the command to run by hand.
 */
export function runPluginsPostUpdate(deps: PostUpdateDeps): void {
  const run = deps.run ?? realRun;
  const env = pluginEnvironment(deps.packageDir, deps.configDir);
  for (const name of listPlugins(deps.packageDir)) {
    const result = run(join(deps.packageDir, 'plugins', `${name}.cjs`), ['post-update'], env);
    if (result.error !== undefined || result.status !== 0) {
      const why = result.error?.message ?? (result.stderr.trim().split(/\r?\n/)[0] || `exit ${result.status}`);
      deps.log(`[warn] plugin ${name}: post-update failed (${why}). Fix: run 'queue plugin ${name} post-update'.`);
    }
  }
}
