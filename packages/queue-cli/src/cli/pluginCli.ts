/**
 * `queue plugin <name> [args...]`: runs the command line of a plugin shipped with this install (`<package>/plugins/<name>.cjs`) with the Node that runs queue, the
 * standard streams, the environment and the arguments, and ends with its exit code. queue knows nothing of what a plugin does: a plugin is its own program, which finds
 * this install through QUEUE_CLI_BUNDLE / QUEUE_CLI_SHIM and the config directory through QUEUE_CONFIG_DIR.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { listPlugins, PLUGIN_NAME_PATTERN, pluginEnvironment } from './pluginPostUpdate.js';

export interface PluginCliDeps {
  /** The file of the running bundle (queue.cjs): the plugins are the `plugins/` folder next to it. */
  bundleFile: string;
  configDir: string;
  io: { stdout: { write: (text: string) => unknown }; stderr: { write: (text: string) => unknown } };
}

export const PLUGIN_HELP = `queue plugin - Run the command line of a plugin shipped with this install
Usage:
  queue plugin                    List the plugins
  queue plugin <name> [args...]   Run the plugin with these arguments (its own --help tells what it does)
The plugin gets QUEUE_CLI_BUNDLE (queue.cjs of this install), QUEUE_CLI_SHIM (bin/queue.js, installed packages only) and QUEUE_CONFIG_DIR.
After 'queue cli update' every plugin is started once with 'post-update'.
Exit codes: 0 done | 1 unknown plugin (the list is printed), or the exit code of the plugin
`;

export function pluginCommand(args: string[], deps: PluginCliDeps): number {
  const packageDir = dirname(deps.bundleFile);
  const names = listPlugins(packageDir);
  const [name, ...rest] = args;
  if (name === undefined || name === '--help' || name === '-h') {
    deps.io.stdout.write(name === undefined ? `${names.length === 0 ? 'No plugin in this install.' : `Plugins: ${names.join(', ')}`}\n` : PLUGIN_HELP);
    return 0;
  }
  const file = join(packageDir, 'plugins', `${name}.cjs`);
  if (!PLUGIN_NAME_PATTERN.test(name) || !existsSync(file)) {
    deps.io.stderr.write(`[fail] no plugin named ${JSON.stringify(name.slice(0, 40))} in this install (${names.length === 0 ? 'there is none' : `available: ${names.join(', ')}`}). Fix: check the name, or run 'queue cli update'.\n`);
    return 1;
  }
  const result = spawnSync(process.execPath, [file, ...rest], { stdio: 'inherit', env: pluginEnvironment(packageDir, deps.configDir), windowsHide: true });
  if (result.error !== undefined) {
    deps.io.stderr.write(`[fail] cannot run the plugin ${name}: ${result.error.message}\n`);
    return 1;
  }
  return result.status ?? 1;
}
