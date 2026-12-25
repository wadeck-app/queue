// The command line of the distribute plugin: what `queue plugin distribute <args>` runs, and what the launcher of the signed alias runs on every node.
// It is the only place that knows machine's log (MACHINE_LOG_*), the replay rule and the printers of what the admin applies; queue itself only offers its generic
// `queue push <event> --stdin --origin-id <id> [--replayed]`, which `apply` calls.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { aliasDefinition, applySchemaProblem, DistributeCommandError, SUPPORTED_APPLY_SCHEMAS, distributeEventProblem, distributeManifest, distributePayloadProblem } from './distributeCommand.js';
import { DistributeConfigError, loadDistributeConfig } from './distributeConfig.js';
import { missedText, type MissedRow } from './missed.js';
import { launcherPath, launcherProblem, writeLauncher } from './launcher.js';
import { resolveMachineLogPush } from './machineLogPush.js';

export interface MainDeps {
  env: NodeJS.ProcessEnv;
  nowMs: () => number;
  /** The Node that runs this program: the default of the alias. */
  nodePath: string;
  io: { stdout: { write: (text: string) => unknown }; stderr: { write: (text: string) => unknown } };
  /** The whole standard input of this program (the payload of a replicated push). */
  readStdin: () => string;
  /** Runs `queue push ...` with these arguments (the bundle of this install), `stdin` as its standard input and the other streams inherited; resolves to its exit code. */
  /** The entries recorded as replayed since `sinceMs`, newest first (the history of this node). */
  replayedSince: (configDir: string, sinceMs: number) => MissedRow[];
  pushToQueue: (bundleFile: string, args: string[], env: NodeJS.ProcessEnv, stdin: string) => number;
}

export const DISTRIBUTE_HELP = `queue plugin distribute - Run queue events replicated by 'machine distribute'
Usage:
  queue plugin distribute manifest
  queue plugin distribute alias [--machine <name>] [--node <path>] [--allow-versioned-node]
  queue plugin distribute launcher
  queue plugin distribute missed
  queue plugin distribute apply push <event> --stdin --apply-schema <n>     (run by 'machine distribute' on every node, not by hand)

  manifest   Prints the allow entries (machine batch-allow manifest v1) of the commands distribute replicates. Grants nothing.
             queue plugin distribute manifest --cli-foreground | machine batch-allow <peer> --manifest -
  alias      Prints the 'machine admin cmd-alias set' line that defines <@queue> on THIS node: the Node and the launcher. The alias is signed: it must not move.
             --machine <name>  this node's name in machine (default: a placeholder to replace)
             --node <path>     another Node (default: the one running this command); a path holding a version number is refused unless --allow-versioned-node
  launcher   Writes <configDir>/launcher/queue-launch.js, the file the alias points at. Refreshed by itself after 'queue cli update' once it exists.
  missed     Lists the events this node recorded as replayed in the last 7 days (age, event, eventId): no subscriber ran for them. Run one: queue replay <eventId>.
  apply      Takes the event id and the age from MACHINE_LOG_* (set by machine), and pushes the event from stdin with 'queue push --origin-id <proposal id>'
             (--replayed when older than replayMaxAge of distribute.yml: recorded, no subscriber runs). See docs/distribute.md.
Exit codes: 0 done | 1 usage or local error | for apply (read by machine): 10 refused by the rule of this node (unlisted event, bad flags, missing MACHINE_LOG_*, far-future date),
  75 apply schema newer than this queue (update queue on this node), else the exit code of 'queue push'
`;

const REPLAYED_WINDOW_MS = 7 * 86_400_000;

const USAGE = 'Usage: queue plugin distribute manifest | alias [--machine <name>] [--node <path>] [--allow-versioned-node] | launcher | missed | apply push <event> --stdin --apply-schema <n>';

export function distributeMain(args: string[], deps: MainDeps): number {
  const out = (text: string): void => void deps.io.stdout.write(text);
  const fail = (message: string, code = 1): number => {
    deps.io.stderr.write(`[fail] ${message}\n`);
    return code;
  };
  const configDir = deps.env['QUEUE_CONFIG_DIR'];
  const shim = deps.env['QUEUE_CLI_SHIM'];
  // The shim consumes these when queue runs the plugin; as the text of a replicated command they end it, and a direct run may carry them
  const rest = args.filter((word) => word !== '--cli-foreground' && word !== '--cli-background');
  const [sub, ...tail] = rest;

  if (sub === undefined || sub === '--help' || sub === '-h') {
    out(DISTRIBUTE_HELP);
    return 0;
  }
  if (configDir === undefined || configDir === '') {
    return fail("QUEUE_CONFIG_DIR is not set: this program is started by queue. Fix: run it as 'queue plugin distribute <args>'.");
  }

  if (sub === 'manifest') {
    if (tail.length > 0) {
      return fail(`unexpected argument '${tail[0]}'.\n${USAGE}`);
    }
    try {
      out(`${JSON.stringify(distributeManifest(loadDistributeConfig(configDir).events), null, 2)}\n`);
      return 0;
    } catch (error) {
      if (error instanceof DistributeConfigError || error instanceof DistributeCommandError) {
        return fail(error.message);
      }
      throw error;
    }
  }

  if (sub === 'launcher' || sub === 'post-update') {
    if (tail.length > 0) {
      return fail(`unexpected argument '${tail[0]}'.\n${USAGE}`);
    }
    if (shim === undefined) {
      // post-update of a build that is not an installed package: nothing to point at
      return sub === 'post-update' ? 0 : fail("this queue is not an installed package (no bin/queue.js next to its bundle): the launcher would point at nothing. Fix: run it from the installed 'queue' ('npm install -g @wadeck-app/queue-cli').");
    }
    // After an update the launcher is refreshed only when it exists: nobody who never used distribute gets a file
    if (sub === 'post-update' && !existsSync(launcherPath(configDir))) {
      return 0;
    }
    try {
      const written = writeLauncher(configDir, shim);
      out(`[ok] launcher ${written.changed ? 'written' : 'already up to date'}: ${written.path}\n`);
      return 0;
    } catch (error) {
      return fail(`cannot write the launcher in ${configDir}: ${error instanceof Error ? error.message : String(error)}. Fix: make the config directory writable.`);
    }
  }

  if (sub === 'alias') {
    let machine: string | undefined;
    let nodePath = deps.nodePath;
    let allowVersionedNode = false;
    for (let index = 0; index < tail.length; index += 1) {
      const flag = tail[index]!;
      if (flag === '--allow-versioned-node') {
        allowVersionedNode = true;
      } else if (flag === '--machine' || flag === '--node') {
        const value = tail[index + 1];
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
      const alias = aliasDefinition({ nodePath, launcherPath: launcherPath(configDir), allowVersionedNode, ...(machine !== undefined && { machine }) });
      const problem = shim === undefined ? undefined : launcherProblem(configDir, shim);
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

  if (sub === 'missed') {
    if (tail.length > 0) {
      return fail(`unexpected argument '${tail[0]}'.\n${USAGE}`);
    }
    const now = deps.nowMs();
    try {
      out(missedText(deps.replayedSince(configDir, now - REPLAYED_WINDOW_MS), now));
      return 0;
    } catch (error) {
      return fail(`the history in ${configDir} could not be read: ${error instanceof Error ? error.message : String(error)}. Fix: check that folder is readable.`);
    }
  }

  if (sub === 'apply') {
    return apply(tail, deps, configDir, fail);
  }
  return fail(`Unknown distribute subcommand: ${sub}\n${USAGE}`);
}

/** What `machine distribute` reads from the exit code of the tool: 0 done, 10 refused by the tool's own rule (not a failure), 75 unsupported version (update the tool there), anything else failed. */
export const EXIT_REFUSED = 10;
export const EXIT_UNSUPPORTED_VERSION = 75;

function payloadProblem(body: string): string | undefined {
  try {
    JSON.parse(body);
  } catch (error) {
    return `the standard input is not valid JSON (${error instanceof Error ? error.message : String(error)}). Fix: propose the payload as one JSON document.`;
  }
  return distributePayloadProblem(body.trim());
}

function apply(tail: string[], deps: MainDeps, configDir: string, failWith: (message: string, code?: number) => number): number {
  const fail = (message: string): number => failWith(message, EXIT_REFUSED);
  const [verb, event, ...flags] = tail;
  if (verb !== 'push' || event === undefined) {
    return fail(`apply needs 'push <event>' (the only replicated command).\n${USAGE}`);
  }
  let schema: string | undefined;
  let stdin = false;
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index]!;
    if (flag === '--stdin') {
      stdin = true;
    } else if (flag === '--apply-schema') {
      schema = flags[index + 1];
      index += 1;
    } else {
      return fail(`unexpected argument '${flag}' in a replicated command.\n${USAGE}`);
    }
  }
  // An apply schema this queue does not know is refused BEFORE anything is read: the command stays in the log until queue is updated on this node
  const schemaProblem = applySchemaProblem(schema);
  if (schemaProblem !== undefined) {
    // A number this queue does not know is a newer queue's format: machine records 'unsupported version', not a refusal
    const unsupported = schema !== undefined && /^[1-9]\d{0,5}$/.test(schema) && !SUPPORTED_APPLY_SCHEMAS.includes(Number(schema));
    return failWith(schemaProblem, unsupported ? EXIT_UNSUPPORTED_VERSION : EXIT_REFUSED);
  }
  if (!stdin) {
    return fail('a replicated push takes its payload on stdin: --stdin is missing.');
  }
  const eventProblem = distributeEventProblem(event);
  if (eventProblem !== undefined) {
    return fail(eventProblem);
  }
  let announced: string[];
  try {
    announced = loadDistributeConfig(configDir).events;
  } catch (error) {
    if (error instanceof DistributeConfigError) {
      return fail(error.message);
    }
    throw error;
  }
  if (!announced.includes(event)) {
    return fail(`the event ${JSON.stringify(event)} is not in the 'events' list of ${join(configDir, 'distribute.yml')} on this node (listed: ${announced.length === 0 ? 'none' : announced.join(', ')}). Fix: add it to that list on this node, or stop proposing it. The command stays in the log.`);
  }
  // The payload is the same on every node: a body that is empty, not JSON or too big is refused here (10, the same verdict everywhere), never a failure that marks the nodes as diverged
  const body = deps.readStdin();
  const bodyProblem = body.trim() === '' ? 'the standard input is empty: a replicated push carries its payload as one JSON document on stdin. Fix: propose it again with the payload piped in (machine distribute --stdin -- ...).' : payloadProblem(body);
  if (bodyProblem !== undefined) {
    return fail(bodyProblem);
  }
  const bundle = deps.env['QUEUE_CLI_BUNDLE'];
  if (bundle === undefined || bundle === '') {
    return fail("QUEUE_CLI_BUNDLE is not set: this program is started by queue. Fix: run it as 'queue plugin distribute apply ...'.");
  }
  const resolved = resolveMachineLogPush(deps.env, configDir, deps.nowMs());
  if (!resolved.ok) {
    return fail(resolved.message);
  }
  if (resolved.replayed) {
    deps.io.stderr.write(`[warn] ${resolved.audit}\n`);
  }
  return deps.pushToQueue(bundle, ['push', event, '--stdin', '--origin-id', resolved.originId, ...(resolved.replayed ? ['--replayed'] : [])], deps.env, body);
}
