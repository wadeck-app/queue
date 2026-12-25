/**
 * `queue distribute manifest | alias | launcher`: what the admin of a node applies so that `machine distribute` can run queue commands there.
 * Nothing here contacts machine, grants or signs anything: `manifest` and `alias` PRINT, `launcher` (re)writes the one file the alias points at.
 */
import { aliasDefinition, DistributeCommandError, distributeManifest, launcherPath, launcherProblem, writeLauncher } from '@wadeck-app/plugin-distribute';

export interface DistributeCliDeps {
  configDir: string;
  /** The `bin/queue.js` of the installed package this bundle belongs to. */
  binPath: string;
  /** The Node that runs the CLI: the default of the alias. */
  nodePath: string;
  io: { stdout: { write: (text: string) => unknown }; stderr: { write: (text: string) => unknown } };
}

export const DISTRIBUTE_HELP = `queue distribute - What the admin of a node applies for 'machine distribute' (replicated queue commands)
Usage:
  queue distribute manifest
  queue distribute alias [--machine <name>] [--node <path>] [--allow-versioned-node]
  queue distribute launcher

  manifest   Prints the allow entries (machine batch-allow manifest v1) of the commands distribute replicates. Grants nothing.
             queue distribute manifest --cli-foreground | machine batch-allow <peer> --manifest -
  alias      Prints the 'machine admin cmd-alias set' line that defines <@queue> on THIS node: the Node and the launcher below. The alias is signed: it must not move.
             --machine <name>  this node's name in machine (default: a placeholder to replace)
             --node <path>     another Node (default: the one running this command); a path holding a version number is refused unless --allow-versioned-node
  launcher   Writes <configDir>/launcher/queue-launch.js, the file the alias points at, for the installed queue. 'queue cli update' does it after each install.
Exit codes: 0 done | 1 invalid flags or a path an alias cannot hold
`;

const USAGE = 'Usage: queue distribute manifest | alias [--machine <name>] [--node <path>] [--allow-versioned-node] | launcher';

export function distributeCommand(args: string[], deps: DistributeCliDeps): number {
  const out = (text: string): void => void deps.io.stdout.write(text);
  const fail = (message: string): number => {
    deps.io.stderr.write(`[fail] ${message}\n`);
    return 1;
  };
  const [sub, ...rest] = args;
  if (sub === 'manifest') {
    if (rest.length > 0) {
      return fail(`unexpected argument '${rest[0]}'.\n${USAGE}`);
    }
    out(`${JSON.stringify(distributeManifest(), null, 2)}\n`);
    return 0;
  }
  if (sub === 'launcher') {
    if (rest.length > 0) {
      return fail(`unexpected argument '${rest[0]}'.\n${USAGE}`);
    }
    try {
      const written = writeLauncher(deps.configDir, deps.binPath);
      out(`[ok] launcher ${written.changed ? 'written' : 'already up to date'}: ${written.path}\n`);
      return 0;
    } catch (error) {
      return fail(`cannot write the launcher in ${deps.configDir}: ${error instanceof Error ? error.message : String(error)}. Fix: make the config directory writable.`);
    }
  }
  if (sub === 'alias') {
    let machine: string | undefined;
    let nodePath = deps.nodePath;
    let allowVersionedNode = false;
    for (let index = 0; index < rest.length; index += 1) {
      const flag = rest[index]!;
      if (flag === '--allow-versioned-node') {
        allowVersionedNode = true;
      } else if (flag === '--machine' || flag === '--node') {
        const value = rest[index + 1];
        if (value === undefined || value.startsWith('--')) {
          return fail(`${flag} needs a value.\n${USAGE}`);
        }
        if (flag === '--machine') machine = value;
        else nodePath = value;
        index += 1;
      } else {
        return fail(`unexpected argument '${flag}'.\n${USAGE}`);
      }
    }
    try {
      const alias = aliasDefinition({ nodePath, launcherPath: launcherPath(deps.configDir), allowVersionedNode, ...(machine !== undefined && { machine }) });
      const problem = launcherProblem(deps.configDir, deps.binPath);
      if (problem !== undefined) {
        deps.io.stderr.write(`[warn] ${problem}\n`);
      }
      if (machine === undefined) {
        deps.io.stderr.write('[warn] --machine not given: replace <this-machine> by the name of this node in machine.\n');
      }
      out(`${alias.line}\n`);
      return 0;
    } catch (error) {
      if (error instanceof DistributeCommandError) {
        return fail(error.message);
      }
      throw error;
    }
  }
  return fail(`Unknown distribute subcommand: ${sub ?? '(none)'}\n${USAGE}`);
}
