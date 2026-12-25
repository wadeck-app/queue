// Plugins shipped with an install (`<package>/plugins/<name>.cjs`): which there are, and what a plugin gets to know when it is started.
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
