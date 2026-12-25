/**
 * The command line of the remote plugin (`queue plugin remote <args>`), the one place that knows `machine batch-allow`.
 * `queue plugin remote manifest [--when payload.<path>]...`: prints ONE JSON document on stdout, the set of commands the remote features of this queue run on a peer
 * (`queue push <event> --stdin` with its stdin rule, `queue wait <event> ...` with and without the cursor), in the manifest v1 of `machine batch-allow`.
 * It runs nothing, contacts nothing and grants nothing: `queue plugin remote manifest --cli-foreground | machine batch-allow <peer> --manifest -` sends it as ONE request
 * the admin of the peer answers with `machine admin allow-set`.
 */

import { remoteManifest, whenPathOf } from './remoteCommand.js';

export interface RemoteMainDeps {
  io: { stdout: { write: (text: string) => unknown }; stderr: { write: (text: string) => unknown } };
}

export const REMOTE_HELP = `queue plugin remote - What this queue asks the admin of a peer to allow
Usage:
  queue plugin remote manifest [--when payload.<field>[.<field>]]...

queue plugin remote manifest prints the set of commands the remote action (queue push --stdin) and queue wait --remote run on a peer, as one JSON manifest
(machine batch-allow, v1) on stdout and nothing else. Send it as ONE request instead of one held request per command:
  queue plugin remote manifest --cli-foreground | machine batch-allow <peer> --manifest -
Check it offline first: add --check to the machine command (nothing is sent). The manifest grants nothing: the admin of the peer picks the entries to sign
(machine requests <peer>, machine admin allow-set).
  --when <path>    A field of the payload your queue wait --remote filters on (--when payload.taskId=abc: give payload.taskId). The path is part of the signed entry; the value is typed. Repeat for several
Exit codes: 0 printed | 1 invalid flags or --when
`;

export function remoteMain(args: string[], deps: RemoteMainDeps): number {
  const fail = (message: string): number => {
    deps.io.stderr.write(`[fail] ${message}\n`);
    return 1;
  };
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    deps.io.stdout.write(REMOTE_HELP);
    return 0;
  }
  if (args[0] !== 'manifest') {
    return fail(`Unknown remote subcommand: ${args[0] ?? '(none)'}\nUse: queue plugin remote manifest`);
  }
  const paths: string[] = [];
  const rest = args.slice(1);
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index]!;
    if (flag !== '--when') {
      return fail(`unexpected argument '${flag}'.\nUsage: queue plugin remote manifest [--when payload.<field>[.<field>]]...`);
    }
    const value = rest[index + 1];
    const path = value === undefined ? undefined : whenPathOf(value);
    if (path === undefined) {
      return fail(`--when needs a payload path such as payload.taskId (letters, digits, "_" and "-" in each field), got ${value === undefined ? 'nothing' : JSON.stringify(value)}.`);
    }
    paths.push(path);
    index += 1;
  }
  deps.io.stdout.write(`${JSON.stringify(remoteManifest(paths), null, 2)}\n`);
  return 0;
}
