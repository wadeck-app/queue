#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, unlinkSync, existsSync, readFileSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { join as pathJoin, dirname as pathDirname } from 'node:path';
import { ConfigDir } from '@wadeck-app/shared-cli/ConfigDir';
import { UpdateManager } from '@wadeck-app/shared-cli/UpdateManager';
import { parseDuration } from '@wadeck-app/shared-cli/Duration';
import { logCliInvocation } from '@wadeck-app/shared-cli/CliLogger';
import { cliLogsCommand, cliVersionCommand, cliUpdateCommand, cliRollbackCommand, warnUnknownArgs } from '@wadeck-app/shared-cli/CliMetaCommands';
import { readChannelFromConfig } from '@wadeck-app/shared-cli/ChannelConfig';
import { runSelfCheck } from '@wadeck-app/shared-cli';
import { resolveOwnBundlePath } from '@wadeck-app/shared-cli/resolveOwnBundlePath';
import { createQueueClient } from './QueueClient.js';
import { createRelayClient, relayStateDir } from '@wadeck-app/queue-relay-client/dist/relayClient.js';
import { relayStop } from './relayStop.js';
import { daemonStop } from './daemonStop.js';
import { exitCodesHelp } from './exitCodes.js';
import { pinRelay } from '@wadeck-app/queue-relay-client/dist/onDemand.js';
import { queueWaitCommand, WAIT_HELP } from './waitCli.js';
import { waitersCommand, waitingNowSection, WAITERS_HELP } from './waitersCli.js';
import { remoteCommand, REMOTE_HELP } from './remoteManifestCli.js';
import { distributeCommand, DISTRIBUTE_HELP } from './distributeCli.js';
import { eventsCommand, EVENTS_HELP } from './eventsCli.js';
import { DaemonCommandNotFoundError } from '@wadeck-app/singleton-daemon-kit';
import { relayStart } from './relayStart.js';
import { daemonStartFailureMessage, readDaemonLogTail } from './daemonStartFailure.js';
import { formatUptime, fetchStatus, relayStatusLines } from './relayStatusView.js';
import { relayYmlTemplate, missingRelayYmlMessage } from './relayYmlTemplate.js';
import { diffNewEntries } from './HistoryFollower.js';
import { FOLLOW_POLL_INTERVAL_MS } from '@wadeck-app/shared-cli/FollowSnapshot';
import { HistoryFormatter } from './HistoryFormatter.js';
import { getErrorMessage, getQueueConfigDir, PROTOCOL_VERSION, HistoryReader, readQueueCounts, DEFAULT_HISTORY_LIMIT, spawnDetachedProcess, LogFormatter, readLogTail, describeHistoryLimits, replayReservedProblem, InvalidPortEnvError, QUEUE_DAEMON_PORT_ENV, QUEUE_RELAY_PORT_ENV, assertPortEnvValid, readPortEnv } from '@wadeck-app/queue-core';
import { spawnDaemon, getDaemonScriptPath } from './spawnDaemon.js';
import { pushFailure, pushMessage } from './pushOutcome.js';
import { isReleaseVersion, devBuildRefusalMessage } from '@wadeck-app/shared-cli/ReleaseVersion';
import { runSubCommand } from './subCommand.js';
import { readFlagValue } from './flagScan.js';
import { checkCommandFlags } from './commandFlags.js';
import { readStdinPayload } from './stdinPayload.js';
import { nestedScopeDir, scanLeftoverPlatformPackages, leftoverPlatformPackageWarnings, unreadableLeftoverWarnings } from '@wadeck-app/shared-cli';
import { disabledMarker, subscriberTarget } from './subscriberEntry.js';
import { createBuiltinActionRegistry } from '../actions/builtinActions.js';
import { parseProjectFlag, parseDirectionFlag, resolvePushProject, resolveProjectId, onlyProject } from './pushProject.js';
import { readDaemonPort, readDaemonVersion, versionMismatchWarning } from './daemonVersion.js';
import { defaultRegistryDir } from '@wadeck-app/project-sdk';
import { applySchemaProblem, launcherPath, launcherProblem, resolveMachineLogPush } from '@wadeck-app/plugin-distribute';
import type { HistoryFilter, HistoryEntry } from '@wadeck-app/queue-core';
import type { RelayStartDeps } from './relayStart.js';

declare const __QUEUE_CLI_VERSION__: string;

const require = createRequire(import.meta.url);

// Read on each call (not frozen at import) so the update guard can be tested with a stubbed build version.
function getVersion(): string {
  return typeof __QUEUE_CLI_VERSION__ !== 'undefined' ? __QUEUE_CLI_VERSION__ : '0.1.0-dev';
}

const VERSION = getVersion();

const DLQ_GROUP_HELP = `queue dlq - Dead Letter Queue management
Usage:
  queue dlq list [--project <name|alias|id>]   --project filters on the flag only: QUEUE_PROJECT does not narrow a view
  queue dlq replay --id <id>
  queue dlq clear [--id <id>]   Without --id the WHOLE DLQ is cleared (the count is printed); --id without a value is an error, an unknown id exits 1
`;

export const RELAY_GROUP_HELP = `queue relay - GitHub/GitLab webhook relay client
Usage:
  queue relay start                                                Start the relay client as a background process (reads relay.yml from QUEUE_CONFIG_DIR)
  queue relay stop                                                 Stop the relay client
  queue relay status                                               Show whether the relay client is running and connected
  queue relay webhook list [--json]                                List configured webhooks and their health (1 HTTP request)
  queue relay webhook history [--limit N] [--event TYPE] [--source S] [--verified | --rejected] [--payload] [--json]  Show recent deliveries (1 HTTP request)

relay.yml example (in QUEUE_CONFIG_DIR):
${relayYmlTemplate('  ')}
Built-in plugins: '@wadeck-app/plugin-github' (events on.github.<type>) and '@wadeck-app/plugin-gitlab' (events on.gitlab.<type>,
e.g. on.gitlab.merge_request, on.gitlab.pipeline); 'github' and 'gitlab' are accepted as short module names.

Relay token (stored securely, not in relay.yml):
  Put your consumer token in <QUEUE_CONFIG_DIR>/_secrets_/.env.local:
    QUEUE_RELAY_TOKEN=<your-relay-consumer-token>
  The _secrets_/ folder is git-ignored and protected.
  You can also export QUEUE_RELAY_TOKEN as an environment variable.

The relay client logs to <QUEUE_CONFIG_DIR>/relay-daemon/relay.log.

Nothing starts it at logon. "queue relay start" runs it until "queue relay stop". "queue wait ci" (or a wait for an
on.<source>.<type> event) starts it when it is down and the history holds nothing yet, and it stops by itself 30s after the
last such wait ended; "queue relay start" on a relay started that way keeps it running.
`;

export const RELAY_WEBHOOK_HELP = `queue relay webhook - Webhook configuration and delivery history
Usage:
  queue relay webhook list [--json]                                List configured webhooks and their health
  queue relay webhook history [--limit N] [--event TYPE] [--source S] [--verified | --rejected] [--payload] [--json]  Show recent deliveries

Both commands make exactly one HTTP request to the relay, using the relay token (QUEUE_RELAY_TOKEN from the environment or <configDir>/_secrets_/.env.local).
`;

const CLI_GROUP_HELP = `queue cli - CLI management commands
Usage:
  queue cli self-check
  queue cli version
  queue cli update
  queue cli rollback   Go back to the version installed before the last update; that newer version is not installed again by the background update
  queue cli logs [--follow]
  queue cli --help

history is a domain concept, not CLI tooling -- use 'queue history' (top-level only, no 'queue cli history').
`;

const SUB_GROUP_HELP = `queue sub - Subscriber management
Usage:
  queue sub list [event] [--json] [--scope global|project]
  queue sub add <event> --name <name> --type cli --command "<cmd>" [options]
  queue sub add <event> --name <name> --type http --url "<url>" [options]
  queue sub add <event> --name <name> --type action --action <name> [--set key=value ...] [options]
  queue sub remove <event> --index <N>|--name <name> [--scope global|project] [--rewrite]
  queue sub edit <event> --index <N>|--name <name> [options] [--unset <field>]... [--rewrite]   Changes only what the options say; --type changes the type
  queue sub disable <event> --name <name>|--index <N> [--reason "<why>"]   Switch a subscriber off: the daemon skips it and the history says so (no dispatch, no retry, no dead letter)
  queue sub enable <event> --name <name>|--index <N>                       Switch it on again (removes disabled and its reason)

Options:
  --scope global|project   File target: global=$QUEUE_CONFIG_DIR/subscribers.yml (default)
                           project=the config folder of the registered project of the cwd (register it first with: project add)
  --timeout <duration>     30s, 5m, 1h - dispatch timeout (default: 30s)
  --retries <n>            Max retries before DLQ (default: 5)
  --backoff <strategy>     exponential|linear (default: exponential)
  --when <expr>            Filter: payload.field=value or JSONPath $.field
  --header "key:value"     HTTP only; repeatable for multiple headers
  --method <verb>          HTTP only: POST, PUT, PATCH or DELETE (default: POST; the event is a JSON body, so not GET)
  --action <name>          Action only: the plugin the daemon runs (emit, agent-wake...). An unknown name lists the available ones
  --set key=value          Action only; repeatable. Split on the first '='; a dotted key nests (--set payload.text=hi). Values are text; {{ payload.x }}, {{ event }}, {{ id }}, {{ timestamp }} are rendered when the action runs
  --name <name>            Who this subscriber is, e.g. notify (lowercase letters, digits, . _ -); it stays the same when the list is reordered. Kept by edit
  --index <N>              0-based subscriber index (remove/edit take --index or --name; with both, edit renames)
  --unset <field>          edit only; repeatable: removes a field (timeout, retries, backoff, when, method, command, url, action, cwd, headers, env, with) or one key
                           (headers.<name>, env.<name>, with.<key>). Without it, edit keeps every field the options do not mention; --header and --set merge per key
  --rewrite                add/edit/remove: only for a change that cannot be made in place (comments and anchors are otherwise kept): write the whole file again, comments and layout are lost.
                           Without it such a change is refused; adding a NEW event to a normal block-style file never needs it (the block is appended as text, the rest of the file is not touched)

Event keys follow the same rules as 'queue wait': * is one whole segment, > the remaining ones and last; 'dep.pub*', 'on..x', 'on.>.x' are refused.
An unknown option, a value-taking option without its value, or a number that is not a whole number is an error. 'queue sub list' prints the id of a
subscriber as the daemon does ('<project id>/<name>' for a project file, '<name>@<event>' when the name is used under several events) and a [warn]
line (exit 0) for a subscriber that cannot run; --json carries it as "problem".

Aliases: queue subscribers
`;

/** The global help text (queue --help). */
export function usageText(): string {
  return `queue v${VERSION}

Concepts:
  event       Dot-separated string, e.g. test.hello or before.save
  before.*    Synchronous: blocks caller, returns subscriber result, supports abort
  other.*     Asynchronous: fire-and-forget, WAL-tracked, retried on failure
  subscriber  Configured in $QUEUE_CONFIG_DIR/subscribers.yml (global)
              or the config folder of the registered project of the cwd (project)
  logs        Verbose per-dispatch debug trail (stdout/stderr), today's file only
  history     Terse audit trail: which events were triggered, which subscribers listened,
              with what outcome; spans all available days

Usage:
  queue push <event> <json> | queue push <event> --stdin [--project <name|alias|id>] [--direction to-parents|to-children]... [--timeout <duration>] [--origin-id <id> | --from-machine-log --apply-schema <n>]   (--stdin reads the JSON payload from the standard input; QUEUE_PROJECT is the default project of a push)
  queue retry --event <id>
  queue replay <eventId> [--cwd <directory>]   Resubmit a past event's payload (from 'queue history') as a new event,
                             tagged replayOf <eventId>, run in the directory recorded with it (--cwd names another). For manual testing, not delivery guarantees.
  queue wait <event|"pattern"> [--when <expr>] [--since <d>] [--timeout <d>] [--name <who>.<what>] [--json] [--strict]   Block until a matching queue event is recorded; quote a pattern like "dep.>" (see 'queue wait --help')
  queue events list [--source <s>] [--prefix <p>] [--match <pattern>] [--declared-only] [--terminal] [--json]   Event catalog: names, payloads, last seen
  queue events show <name> [--json]   Schema, example, payload paths for 'queue wait --when' and a ready command
  queue events register --source <s> --file <events.json> [--json]   Declare the events of a program that does not use the Node SDK
  queue wait ci [<sha>] [--workflow <name>] [--since <d>] [--timeout <d>] [--name <who>.<what>] [--json]   Block until the GitHub CI of a commit is done
  queue waiters [--history] [--since <duration>] [--name <glob>] [--outcome <outcome>] [--limit <N>] [--json]   Who is waiting right now (every queue wait is listed, and counted by queue push); --history: who waited, for what, from when to when, how it ended (see 'queue waiters --help')
  queue remote manifest [--when payload.<field>]...   The commands queue runs on a peer (remote action, wait --remote) as one JSON manifest for 'machine batch-allow <peer> --manifest -' (see 'queue remote --help')
  queue distribute manifest | alias [--machine <name>] [--node <path>] | launcher   What the admin of a node applies for 'machine distribute' (see 'queue distribute --help')
  queue status [--project <name|alias|id>] [--json]   --project filters on the flag only: QUEUE_PROJECT does not narrow a view
  queue list-subscribers [event] [--json]
  queue dlq list [--project <name|alias|id>]   --project filters on the flag only: QUEUE_PROJECT does not narrow a view
  queue dlq replay --id <id>
  queue dlq clear [--id <id>]   Without --id the WHOLE DLQ is cleared (the count is printed); --id without a value is an error, an unknown id exits 1
  queue sub list [event] [--json] [--scope global|project]
  queue sub add <event> --name <name> --type cli --command "<cmd>" [options] [--scope global|project]
  queue sub add <event> --name <name> --type http --url "<url>" [options] [--scope global|project]
  queue sub add <event> --name <name> --type action --action <name> [--set key=value ...] [options] [--scope global|project]
  queue sub remove <event> --index <N>|--name <name> [--scope global|project] [--rewrite]
  queue sub edit <event> --index <N>|--name <name> [options] [--unset <field>]... [--scope global|project] [--rewrite]
  queue start
  queue stop
  queue relay start|stop|status [--json]   Webhook relay client (reads relay.yml from QUEUE_CONFIG_DIR)
  queue logs [--follow]
  queue history [--event <name>] [--event-id <id>] [--subscriber <id>] [--project <name|alias|id>] [--status success|failed|dlq|filtered] [--since <-Nd|-Nh|-Nm>] [--limit|-n <N>] [--offset <N>] [--follow|-f] [--json]   (--project: the flag only, QUEUE_PROJECT does not narrow a view)
  queue cli self-check
  queue cli version
  queue cli update
  queue cli rollback   Go back to the version installed before the last update; that newer version is not installed again by the background update
  queue cli logs [--follow]

History options:
  --limit, -n <N>   Max entries to show (default: 20, matches flow-cli's history pagination)
                    With --follow: shows the last N entries, then streams new ones
  --offset <N>      Skip the first N matching entries (combine with --limit for paging)
                    Cannot be combined with --follow
  --follow, -f      Stream new history entries as they arrive; shows last N (default 20) first

Sub add/edit options:
  --timeout <duration>          Dispatch timeout, e.g. 30s, 5m (default: 30s)
  --retries <n>                 Max retries before DLQ (default: 5)
  --backoff exponential|linear  Retry backoff strategy (default: exponential)
  --when <expr>                 Filter: payload.field=value or JSONPath $.field
  --header "key:value"          HTTP only, repeatable
  --method <verb>               HTTP only: POST, PUT, PATCH or DELETE (default: POST)
  --action <name>               Action only: the plugin the daemon runs (emit, agent-wake...)
  --set key=value               Action only, repeatable: a setting of the action; a dotted key nests (--set payload.text=hi)

Status --json fields:
  Daemon running:  daemonRunning (true), pendingCount, dlqCount, uptimeSec, pid, orchAvailable, projectId (only with --project),
                   daemonVersion, port, cliVersion, source ("daemon", or "queue-files" when --project narrows the counts)
  Daemon not running (exit 0 too): daemonRunning (false), pendingCount, dlqCount (both read from the queue files),
                   projectId (only with --project), cliVersion, source ("queue-files")

History --json shapes:
  queue history --json                 { "entries": [...], "total": N, "limit": N, "offset": N } (newest first; total counts the matches before paging)
  queue history --event-id <id> --json one entry object (the entry of that push), not wrapped
  queue history --follow --json        one entry object per line (NDJSON), oldest first, until interrupted
  --event-id returns one entry and cannot be combined with the filters or paging. --project <name|alias|id> keeps one project's entries (QUEUE_PROJECT does not narrow a view).

Options are checked before the command runs: an option nobody knows (the closest valid one is suggested), a value option without its value, one given twice,
--option=value (except --project and --id) and a stray word exit 1 with the usage line and do nothing. 'queue wait' exits 4 for the same mistakes.

${exitCodesHelp()}
Environment variables:
  QUEUE_CONFIG_DIR  Override config directory (default: ~/.config/queue)
  QUEUE_DAEMON_PORT Port the queue daemon asks for when it starts (1024-65535, default: 47910)
  QUEUE_RELAY_PORT  Port the relay daemon asks for when it starts (1024-65535, default: 47911)
`;
}

function usage(): void {
  process.stdout.write(usageText());
}

/**
 * The help of the command in `argv` when it asks for it (`--help` / `-h` anywhere after the command), undefined otherwise. A help request never reaches
 * the action: `queue stop --help` used to stop the daemon and `queue relay start --help` to start the relay.
 */
export function commandHelp(command: string, rest: readonly string[]): string | undefined {
  if (!rest.includes('--help') && !rest.includes('-h')) {
    return undefined;
  }
  switch (command) {
    case 'dlq':
      return DLQ_GROUP_HELP;
    case 'relay':
      return rest[0] === 'webhook' ? RELAY_WEBHOOK_HELP : RELAY_GROUP_HELP;
    case 'cli':
      return CLI_GROUP_HELP;
    case 'sub':
    case 'subscribers':
      return SUB_GROUP_HELP;
    case 'wait':
      return WAIT_HELP;
    case 'waiters':
      return WAITERS_HELP;
    case 'remote':
      return REMOTE_HELP;
    case 'distribute':
      return DISTRIBUTE_HELP;
    case 'events':
      return EVENTS_HELP;
    default:
      return usageLinesOf(command);
  }
}

/** The lines of the global usage that describe `queue <command>` (the line and its indented continuation), the whole usage when none does. */
function usageLinesOf(command: string): string {
  const lines = usageText().split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === `  queue ${command}` || line.startsWith(`  queue ${command} `)) {
      out.push(line);
      while (lines[i + 1] !== undefined && /^ {3,}\S/.test(lines[i + 1]!)) {
        out.push(lines[++i]!);
      }
    }
  }
  return out.length === 0 ? usageText() : `queue ${command}\nUsage:\n${out.join('\n')}\n`;
}

const noDlqEntryMessage = (id: string): string => `no DLQ entry with id ${id} (queue dlq list shows the ids)`;

/**
 * The arguments of `queue dlq replay|clear` (after the subcommand): only `--id <id>` (or `--id=<id>`). A `--id` without a real value is an error and so is an
 * argument that is not known: for `clear`, "no id" means the whole DLQ, so a lost value or a typo of the flag must never be read as "no id".
 */
export function parseDlqIdArgs(args: string[]): { id?: string; error?: string } {
  let id: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--id' || arg.startsWith('--id=')) {
      const value = arg === '--id' ? args[i + 1] : arg.slice('--id='.length);
      if (value === undefined || value === '' || value.startsWith('-')) {
        return { error: '--id needs a value: the id of a DLQ entry (queue dlq list shows the ids)' };
      }
      if (arg === '--id') {
        i++;
      }
      id = value;
      continue;
    }
    return { error: `Unknown argument '${arg}' (the only option is --id <id>)` };
  }
  return id === undefined ? {} : { id };
}

function getConfigDir(): string {
  return getQueueConfigDir();
}

async function queueLogsCommand(configDir: string, opts: { follow?: boolean } = {}): Promise<void> {
  const { existsSync: fsExists, watchFile, statSync, openSync, readSync, closeSync, unwatchFile } = await import('node:fs');
  const tail = readLogTail(configDir, { limit: Number.POSITIVE_INFINITY });
  const logFile = tail.file;
  if (!tail.present) {
    process.stdout.write(`No log file for today: ${logFile}\n`);
    if (!opts.follow) {
      return;
    }
  }
  for (const line of tail.lines) {
    process.stdout.write(line + '\n');
  }
  let offset = tail.bytes;
  if (!opts.follow) {
    return;
  }
  process.stderr.write(`[queue] Following ${logFile}\n`);
  await new Promise<void>((resolve) => {
    watchFile(logFile, { interval: 250 }, () => {
      if (!fsExists(logFile)) {
        return;
      }
      const size = statSync(logFile).size;
      if (size <= offset) {
        return;
      }
      const buf = Buffer.alloc(size - offset);
      const fd = openSync(logFile, 'r');
      readSync(fd, buf, 0, buf.length, offset);
      closeSync(fd);
      offset = size;
      for (const line of buf.toString('utf8').split('\n')) {
        const formatted = LogFormatter.format(line);
        if (formatted) {
          process.stdout.write(formatted + '\n');
        }
      }
    });
    process.on('SIGINT', () => { unwatchFile(logFile); resolve(); });
  });
}

const HISTORY_STATUSES = ['success', 'failed', 'dlq', 'filtered'] as const;

// Helper to check if flag is present in args (regardless of value)
function isFlagPresent(args: string[], flag: string): boolean {
  return args.indexOf(flag) !== -1;
}

/** `projectRef`: the --project / -p given, a name, an alias or an id still to be resolved with the project registry. */
export function parseHistoryFlags(args: string[]): { filter: HistoryFilter; json: boolean; limit: number; offset: number; errors: string[]; projectRef?: string; eventId?: string } {
  const errors: string[] = [];
  const getArg = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    if (idx === -1) {
      return undefined;
    }
    const next = args[idx + 1];
    if (!next || next.startsWith('--')) {
      return undefined;
    }
    return next;
  };

  const filter: HistoryFilter = {};

  // `--event-id` looks up one entry by its exact id: a different question from the filters of the list, so mixing them is refused
  let eventId: string | undefined;
  if (isFlagPresent(args, '--event-id')) {
    eventId = getArg('--event-id');
    if (eventId === undefined) {
      errors.push('--event-id requires a value (the eventId shown by `queue history`)');
    } else {
      const clashing = ['--event', '--subscriber', '--status', '--since', '--project', '-p', '--limit', '-n', '--offset', '--follow', '-f'].filter((flag) => isFlagPresent(args, flag) || (flag === '--project' && args.some((arg) => arg.startsWith('--project='))));
      if (clashing.length > 0) {
        errors.push(`--event-id returns the one entry with that id and cannot be combined with ${clashing.join(', ')}: remove ${clashing.length === 1 ? 'it' : 'them'}`);
      }
    }
  }

  if (isFlagPresent(args, '--event')) {
    const eventVal = getArg('--event');
    if (eventVal === undefined) {
      errors.push('--event requires a value');
    } else {
      filter.event = eventVal;
    }
  }

  const project = parseProjectFlag(args);
  if (project.error !== undefined) {
    errors.push(project.error);
  }
  const projectRef = project.value;

  if (isFlagPresent(args, '--subscriber')) {
    const subscriberVal = getArg('--subscriber');
    if (subscriberVal === undefined) {
      errors.push('--subscriber requires a value');
    } else {
      filter.subscriberId = subscriberVal;
    }
  }

  if (isFlagPresent(args, '--status')) {
    const statusVal = getArg('--status');
    if (statusVal === undefined) {
      errors.push('--status requires a value');
    } else if (!(HISTORY_STATUSES as readonly string[]).includes(statusVal)) {
      errors.push(`--status must be one of ${HISTORY_STATUSES.join('|')}, got: ${statusVal}`);
    } else {
      filter.status = statusVal as HistoryFilter['status'];
    }
  }

  if (isFlagPresent(args, '--since')) {
    const sinceVal = getArg('--since');
    if (sinceVal === undefined) {
      errors.push('--since requires a value');
    } else {
      try {
        filter.sinceMs = Date.now() - parseDuration(sinceVal.replace(/^-/, ''));
      } catch (err) {
        errors.push(`Invalid --since: ${getErrorMessage(err)} (expected Jira-style relative time, e.g. -3d, -2h, -30m)`);
      }
    }
  }

  // --limit/--offset match flow-cli's HistoryCommand.ts convention (-n/--limit, --offset, same
  // default of 20) -- history pagination should look the same across every CLI in the fleet.
  let limit = DEFAULT_HISTORY_LIMIT;
  // `--limit` wins over its `-n` alias when both are given
  const limitFlag = ['--limit', '-n'].find((flag) => isFlagPresent(args, flag));
  if (limitFlag) {
    const limitVal = getArg(limitFlag);
    if (limitVal === undefined) {
      errors.push(`${limitFlag} requires a value`);
    } else {
      const parsed = Number(limitVal);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        errors.push(`--limit must be a positive integer, got: ${limitVal}`);
      } else {
        limit = parsed;
      }
    }
  }

  let offset = 0;
  if (isFlagPresent(args, '--offset')) {
    const offsetVal = getArg('--offset');
    if (offsetVal === undefined) {
      errors.push('--offset requires a value');
    } else {
      const parsed = Number(offsetVal);
      if (!Number.isInteger(parsed) || parsed < 0) {
        errors.push(`--offset must be a non-negative integer, got: ${offsetVal}`);
      } else {
        offset = parsed;
      }
    }
  }

  return { filter, json: args.includes('--json'), limit, offset, errors, ...(projectRef !== undefined && { projectRef }), ...(eventId !== undefined && { eventId }) };
}

// Helper to inject dependencies into follow mode for testing (with AbortSignal support).
// When signal is aborted, the follow loop stops without clearing the interval.
export async function runFollowMode(deps: {
  reader: { read: (filter?: HistoryFilter) => HistoryEntry[]; malformedWarnings?: () => string[] };
  filter?: HistoryFilter;
  limit: number;
  json: boolean;
  write: (text: string) => void;
  /** Where the [warn] lines go (default: stderr, so a piped stdout stays clean). */
  warn?: (text: string) => void;
  poll?: (intervalHandle: NodeJS.Timeout) => Promise<void>;
  signal?: AbortSignal;
}): Promise<void> {
  const { reader, filter, limit, json, write, poll, signal } = deps;
  const warn = deps.warn ?? ((text: string): void => void process.stderr.write(text));

  // A torn line is skipped by the reader and reported by it; a live tail says so once per distinct warning, not at every poll
  const warned = new Set<string>();
  const reportMalformed = (): void => {
    for (const warning of reader.malformedWarnings?.() ?? []) {
      if (!warned.has(warning)) {
        warned.add(warning);
        warn(`[warn] ${warning}\n`);
      }
    }
  };

  // Follow mode prints one entry per line (chronological), not the array/newest-first shape
  // of a one-shot read: a live tail is a stream of updates, not a snapshot document.
  const printEntry = (entry: HistoryEntry): void => {
    write((json ? JSON.stringify(entry) : HistoryFormatter.format(entry)) + '\n');
  };

  // Read all current entries, then take only the N most recent (tail -n semantics)
  const allRead = reader.read(filter);
  reportMalformed();
  const sorted = [...allRead].sort((a, b) => a.ts.localeCompare(b.ts));
  const initial = sorted.slice(-limit);

  // Print only the limited initial batch in chronological order
  for (const entry of initial) printEntry(entry);

  // Snapshot must be built from the FULL read, not just the printed N.
  // Otherwise, entries not printed would be re-printed as "new" on the first poll.
  let snapshot = diffNewEntries(new Map(), allRead).snapshot;

  // If a custom poll function is provided (for testing), use it
  if (poll) {
    const interval = setInterval(() => {
      const { changed, snapshot: next } = diffNewEntries(snapshot, reader.read(filter));
      reportMalformed();
      snapshot = next;
      for (const entry of changed) printEntry(entry);
    }, FOLLOW_POLL_INTERVAL_MS);
    try {
      await poll(interval);
    } finally {
      clearInterval(interval);
    }
    return;
  }

  // Production follow loop: poll every FOLLOW_POLL_INTERVAL_MS until SIGINT or signal aborted
  await new Promise<void>((resolve) => {
    const interval = setInterval(() => {
      if (signal?.aborted) {
        clearInterval(interval);
        resolve();
        return;
      }
      const { changed, snapshot: next } = diffNewEntries(snapshot, reader.read(filter));
      reportMalformed();
      snapshot = next;
      for (const entry of changed) printEntry(entry);
    }, FOLLOW_POLL_INTERVAL_MS);
    const handleSigint = () => { clearInterval(interval); process.removeListener('SIGINT', handleSigint); resolve(); };
    process.on('SIGINT', handleSigint);
    if (signal) {
      signal.addEventListener('abort', () => {
        process.removeListener('SIGINT', handleSigint);
        clearInterval(interval);
        resolve();
      });
    }
  });
}

async function queueHistoryCommand(configDir: string, args: string[]): Promise<void> {
  // The project option (any of its three forms) is read by parseHistoryFlags through the project-sdk; the unknown-argument check sees the rest
  warnUnknownArgs(
    parseProjectFlag(args).args,
    ['--event', '--event-id', '--subscriber', '--status', '--since', '--json', '--follow', '-f', '--limit', '-n', '--offset'],
    'queue history',
    new Set(['--event', '--event-id', '--subscriber', '--status', '--since', '--limit', '-n', '--offset']),
  );
  const { filter, json, limit, offset, errors, projectRef, eventId } = parseHistoryFlags(args);
  if (errors.length > 0) {
    for (const err of errors) process.stderr.write(`[fail] ${err}\n`);
    process.exit(1);
  }
  if (projectRef !== undefined) {
    const project = resolveProjectId(projectRef, defaultRegistryDir(process.env));
    if (!project.ok) {
      process.stderr.write(`[fail] ${project.message}\n`);
      process.exit(1);
    }
    filter.projectId = project.id;
  }

  const reader = new HistoryReader(pathJoin(configDir, 'history'));
  // A line the reader skipped is said on stderr (a [warn], stdout stays the data), whatever the command printed
  const warnMalformed = (): void => {
    for (const warning of reader.malformedWarnings()) process.stderr.write(`[warn] ${warning}\n`);
  };
  if (eventId !== undefined) {
    const entry = reader.findByEventId(eventId);
    warnMalformed();
    if (entry === undefined) {
      process.stderr.write(
        `[fail] No history entry for eventId ${eventId}. Retention: ${describeHistoryLimits()}, so an older event is gone; check the id with 'queue history' (the eventId is the id of the push, not the id of a retry or a DLQ entry).\n`,
      );
      process.exit(1);
    }
    process.stdout.write((json ? JSON.stringify(entry, null, 2) : HistoryFormatter.format(entry)) + '\n');
    return;
  }
  const follow = args.includes('--follow') || args.includes('-f');

  if (!follow) {
    const page = reader.readPage(filter, { limit, offset });
    warnMalformed();
    if (json) {
      process.stdout.write(JSON.stringify(page, null, 2) + '\n');
      return;
    }
    if (page.entries.length === 0) {
      process.stdout.write('No history entries match.\n');
      return;
    }
    for (const entry of page.entries) {
      process.stdout.write(HistoryFormatter.format(entry) + '\n');
    }
    const shownFrom = page.offset + 1;
    const shownTo = page.offset + page.entries.length;
    process.stdout.write(`\nShowing ${shownFrom}-${shownTo} of ${page.total}.`);
    if (shownTo < page.total) {
      process.stdout.write(` Use --offset ${shownTo} for next page.`);
    }
    process.stdout.write('\n');
    return;
  }

  // --offset has no meaning with --follow (a live tail cannot skip entries)
  if (offset > 0) {
    process.stderr.write('[fail] --offset cannot be combined with --follow\n');
    process.exit(1);
  }

  // This is a deliberate behaviour change: with --follow, the initial dump shows the N most recent
  // entries (default 20), not all entries. This matches tail -n semantics and typical CLI expectations.
  process.stderr.write(`[queue] Following ${pathJoin(configDir, 'history')}\n`);
  await runFollowMode({
    reader,
    filter,
    limit,
    json,
    write: (text: string) => process.stdout.write(text),
  });
}

function getQueueDaemonScriptPath(): string {
  // Bundle layout: queue-daemon.cjs sits next to queue.cjs
  // TSC dev layout: ../daemon/daemon-entry.js relative to dist/cli/QueueIndex.js
  const bundleDaemon = fileURLToPath(new URL('./queue-daemon.cjs', import.meta.url));
  const tscDaemon = fileURLToPath(new URL('../daemon/daemon-entry.js', import.meta.url));
  return getDaemonScriptPath({ existsSync, bundlePath: bundleDaemon, tscPath: tscDaemon });
}

/**
 * The daemons read their port from the environment at start and the CLI spawns them detached with no output: a bad value would only show up
 * as "failed to start within 5s". Check it here and say what is wrong. Exits 1.
 */
function exitOnInvalidPortEnv(variables: readonly string[]): void {
  try {
    assertPortEnvValid(variables);
  } catch (err: unknown) {
    if (err instanceof InvalidPortEnvError) {
      process.stderr.write(`[fail] ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}

function spawnQueueDaemon(configDir: string): void {
  exitOnInvalidPortEnv([QUEUE_DAEMON_PORT_ENV]);
  // Bundle layout: queue-daemon.cjs sits next to queue.cjs
  // TSC dev layout: ../daemon/daemon-entry.js relative to dist/cli/QueueIndex.js
  const bundleDaemon = fileURLToPath(new URL('./queue-daemon.cjs', import.meta.url));
  const tscDaemon = fileURLToPath(new URL('../daemon/daemon-entry.js', import.meta.url));
  spawnDaemon(configDir, { existsSync, bundlePath: bundleDaemon, tscPath: tscDaemon });
}

async function waitForDaemon(configDir: string, timeoutMs = 5000): Promise<boolean> {
  const client = createQueueClient(configDir);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await client.isRunning()) {
        return true;
      }
    } catch {
      // not yet
    }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

/** The message of a daemon that did not come up: its log tail, the log path and how to see the error. */
function daemonStartFailure(configDir: string): string {
  return daemonStartFailureMessage({ configDir, daemonScript: getQueueDaemonScriptPath(), tail: readDaemonLogTail(configDir) });
}

async function ensureDaemon(configDir: string): Promise<void> {
  const client = createQueueClient(configDir);
  const running = await client.isRunning().catch(() => false);
  // A daemon that was already running keeps the code it started with, whatever the CLI updated to since
  if (running) {
    const warning = versionMismatchWarning(await readDaemonVersion(configDir), getVersion());
    if (warning !== undefined) {
      process.stderr.write(`[warn] ${warning}\n`);
    }
  }
  if (!running) {
    spawnQueueDaemon(configDir);
    const started = await waitForDaemon(configDir, 5000);
    if (!started) {
      process.stderr.write(daemonStartFailure(configDir));
      process.exit(1);
    }
  }
}

async function waitForRelayDaemon(configDir: string, timeoutMs = 5000): Promise<boolean> {
  const client = createRelayClient(configDir);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await client.isRunning()) {
        return true;
      }
    } catch {
      // not yet
    }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

/** `queue relay start`; also what a `queue wait` runs when it needs the relay and finds it down. Returns relayStart's exit code. */
async function startRelayFromCli(configDir: string): Promise<number> {
  // The relay wakes the queue daemon too, which reads QUEUE_DAEMON_PORT
  exitOnInvalidPortEnv([QUEUE_RELAY_PORT_ENV, QUEUE_DAEMON_PORT_ENV]);
  // Import loadRelayConfig from the relay package's compiled dist
  const { loadRelayConfig } = await import('@wadeck-app/queue-relay-client/dist/config.js');

  // Resolve relay daemon script: prefers bundled queue-relay-daemon.cjs if it exists,
  // otherwise falls back to the TSC-compiled relay-daemon-entry.js from queue-relay-client
  function resolveRelayScript(): string {
    const bundleRelay = fileURLToPath(new URL('./queue-relay-daemon.cjs', import.meta.url));
    if (existsSync(bundleRelay)) {
      return bundleRelay;
    }
    // Resolved lazily: the relay package is not installed next to a published (bundled) CLI
    return require.resolve('@wadeck-app/queue-relay-client/dist/relay-daemon-entry.js');
  }

  // Inject all dependencies into relayStart
  const deps: RelayStartDeps = {
    client: createRelayClient(configDir),
    loadConfig: (dir: string) => loadRelayConfig(dir),
    resolveDaemonScript: resolveRelayScript,
    getQueueDaemonScript: getQueueDaemonScriptPath,
    spawn: (script: string, dir: string, env: Record<string, string>) => spawnDetachedProcess(script, { QUEUE_CONFIG_DIR: dir, ...env }),
    waitForDaemon: (ms: number) => waitForRelayDaemon(configDir, ms),
    readLogTail: (path: string, lines: number) => {
      try {
        // Read only the last 8 KiB to avoid memory issues on large files
        const stat = statSync(path);
        const maxBytes = 8192;
        const bytesToRead = Math.min(maxBytes, stat.size);
        const buffer = Buffer.alloc(bytesToRead);
        const fd = openSync(path, 'r');
        try {
          readSync(fd, buffer, 0, bytesToRead, stat.size - bytesToRead);
        } finally {
          closeSync(fd);
        }
        const content = buffer.toString('utf-8');
        return content.split('\n').slice(-lines).filter(l => l.trim());
      } catch {
        return null;
      }
    },
    io: { stdout: process.stdout, stderr: process.stderr },
  };

  return relayStart(deps, configDir);
}

async function relayCommand(configDir: string, rest: string[]): Promise<void> {
  const sub = rest[0];

  if (sub === '--help' || sub === '-h' || !sub) {
    process.stdout.write(RELAY_GROUP_HELP);
    return;
  }

  if (sub === 'start') {
    const exitCode = await startRelayFromCli(configDir);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
    // A manual start makes the relay permanent, also when a "queue wait" had started it on demand
    pinRelay(relayStateDir(configDir));
    return;
  }

  if (sub === 'stop') {
    const client = createRelayClient(configDir);
    const io = { stdout: process.stdout, stderr: process.stderr };
    const exitCode = await relayStop(client, configDir, io);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
    pinRelay(relayStateDir(configDir));
    return;
  }

  if (sub === 'status') {
    const jsonFlag = rest.includes('--json');
    const client = createRelayClient(configDir);
    const running = await client.isRunning().catch(() => false);
    if (!running) {
      const data = { relayRunning: false, connected: false };
      if (process.stdout.isTTY && !jsonFlag) {
        // Not an error (exit 0): a stopped relay is a valid answer of a status query
        process.stdout.write('[warn] relay client: not running (start it with: queue relay start)\n');
      } else {
        process.stdout.write(JSON.stringify(data) + '\n');
      }
      return;
    }
    const relayLog = pathJoin(relayStateDir(configDir), 'relay.log');
    // A relay that answers isRunning but hangs would otherwise end in a generic "Fatal error"
    let response;
    try {
      response = await fetchStatus(() => client.send('status', undefined), 'The relay client', `queue relay stop, then queue relay start; its log is ${relayLog}`);
    } catch (err) {
      process.stderr.write(`[fail] ${getErrorMessage(err)}\n`);
      process.exit(1);
    }
    const relayPort = readDaemonPort(relayStateDir(configDir));
    if (process.stdout.isTTY && !jsonFlag) {
      process.stdout.write(relayStatusLines(response, relayPort, relayLog));
    } else {
      process.stdout.write(JSON.stringify({ relayRunning: true, ...response, ...(relayPort !== undefined && { port: relayPort }) }) + '\n');
    }
    return;
  }

  if (sub === 'webhook') {
    // Webhook sub-commands (list, history)
    const webhookCmd = rest[1];

    if (webhookCmd === '--help' || webhookCmd === '-h' || !webhookCmd) {
      process.stdout.write(RELAY_WEBHOOK_HELP);
      return;
    }

    // Load config and API client for webhook commands
    const { loadRelayConfig } = await import('@wadeck-app/queue-relay-client/dist/config.js');
    const { createRelayApiClient } = await import('@wadeck-app/queue-relay-client/dist/relayApi.js');

    let config;
    try {
      config = loadRelayConfig(configDir);
    } catch (err) {
      const errorMsg = getErrorMessage(err);
      process.stderr.write(`[fail] ${errorMsg}\n`);
      process.exit(1);
    }

    if (config === null) {
      process.stderr.write(missingRelayYmlMessage(configDir));
      process.exit(1);
    }

    const apiClient = createRelayApiClient({
      relayUrl: config.relayUrl,
      token: config.token,
    });

    if (webhookCmd === 'list') {
      const { relayWebhookList } = await import('./relayWebhookList.js');
      const json = rest.slice(2).includes('--json');
      const { httpBaseFromRelayUrl } = await import('@wadeck-app/queue-relay-client/dist/relayApi.js');
      const exitCode = await relayWebhookList(apiClient, { stdout: process.stdout, stderr: process.stderr }, { json, origin: httpBaseFromRelayUrl(config.relayUrl) });
      if (exitCode !== 0) {
        process.exit(exitCode);
      }
      return;
    }

    if (webhookCmd === 'history') {
      const { relayWebhookHistory } = await import('./relayWebhookHistory.js');
      const { BUILTIN_RELAY_PLUGINS } = await import('../relay/builtinPlugins.js');
      const json = rest.slice(2).includes('--json');
      const exitCode = await relayWebhookHistory(apiClient, { stdout: process.stdout, stderr: process.stderr }, { json, plugins: BUILTIN_RELAY_PLUGINS.map((entry) => entry.plugin) }, rest.slice(2));
      if (exitCode !== 0) {
        process.exit(exitCode);
      }
      return;
    }

    process.stderr.write(`[fail] Unknown webhook command "${webhookCmd}". Use: list | history\n`);
    process.exit(1);
  }

  process.stderr.write(`Unknown relay subcommand: ${sub}\nUse: queue relay start|stop|status|webhook\n`);
  process.exit(1);
}

function isConfigDirWritable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    const testFile = pathJoin(dir, '.write-test');
    writeFileSync(testFile, '');
    unlinkSync(testFile);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  // Log every CLI invocation to ~/.config/queue/logs/YYYY-MM-DD.ndjson
  try { logCliInvocation(getConfigDir(), 'queue', args); } catch { /* never block the CLI on logging failure */ }

  // Read and display any pending update notification before command output.
  // The config dir is passed explicitly: UpdateManager would otherwise resolve ~/.config/queue and ignore QUEUE_CONFIG_DIR,
  // so a test (or a relocated config) would read and clear the REAL update-state.json.
  const updateManager = new UpdateManager('@wadeck-app/queue-cli', getConfigDir());
  const updateState = updateManager.readAndClearState();
  if (updateState) {
    if (updateState.status === 'success') {
      process.stderr.write(`[queue] Updated to v${updateState.targetVersion ?? '?'}\n`);
    } else if (updateState.status === 'rolled-back') {
      process.stderr.write(`[queue] Update to v${updateState.targetVersion ?? '?'} failed (self-check), rolled back to v${updateState.previousVersion ?? '?'}\n`);
    } else if (updateState.status === 'failed') {
      process.stderr.write(`[queue] Background update failed: ${updateState.error ?? 'unknown'}\n`);
    }
  }

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    usage();
    return;
  }

  if (args[0] === '--version' || args[0] === '-v' || args[0] === '-V') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  // Migrate config dir layout if needed (e.g. after package renames).
  ConfigDir.migrateIfNeeded('queue');

  const configDir = getConfigDir();
  const command = args[0]!;
  const rest = args.slice(1);
  // The variable is shared by every CLI shim: an override that names another CLI's bundle is reported and ignored
  const bundlePath = resolveOwnBundlePath('queue.cjs', fileURLToPath(import.meta.url));

  try {

  const help = commandHelp(command, rest);
  if (help !== undefined) {
    process.stdout.write(help);
    return;
  }

  // Every flag of the commands below goes through one strict scanner: an option nobody knows, a missing or repeated value and a stray word are refused with the usage
  const flagCheck = checkCommandFlags(command, rest);
  if (flagCheck?.problem !== undefined) {
    for (const message of flagCheck.problem.messages) process.stderr.write(`[fail] ${message}\n`);
    process.stderr.write(`Usage: ${flagCheck.problem.usage}\n`);
    if (flagCheck.problem.hint !== undefined) process.stderr.write(`${flagCheck.problem.hint}\n`);
    process.exit(1);
  }

  if (command === 'push') {
    // The project option is read by the project-sdk wherever it is (before or after the event and the payload)
    const pushProject = parseProjectFlag(rest, process.env);
    if (pushProject.error !== undefined) {
      process.stderr.write(`[fail] ${pushProject.error}\n`);
      process.exit(1);
    }
    // --stdin: the payload is the JSON document on the standard input (a caller that must keep data out of the command text, such as a `machine run` on a peer)
    const payloadFromStdin = rest.includes('--stdin');
    // The words that are neither a flag nor its value (the scanner above knows every flag of push): `queue push <event> --stdin --from-machine-log ...` has no payload word
    const pushArgs = flagCheck?.positionals ?? pushProject.args.filter((word) => word !== '--stdin');
    const event = pushArgs[0];
    const jsonArg = pushArgs[1];

    if (!event || (!jsonArg && !payloadFromStdin)) {
      process.stderr.write('Usage: queue push <event> <json> | queue push <event> --stdin [--project <name|alias|id>] [--direction to-parents|to-children]... [--timeout <duration>] [--origin-id <id> | --from-machine-log]\n');
      process.exit(1);
    }
    if (payloadFromStdin && jsonArg) {
      process.stderr.write('[fail] --stdin and a payload argument exclude each other: the payload is either the second argument or the standard input. Fix: remove one of them.\n');
      process.exit(1);
    }

    let payload: unknown;
    if (payloadFromStdin) {
      const fromStdin = await readStdinPayload(process.stdin);
      if (!fromStdin.ok) {
        process.stderr.write(`[fail] ${fromStdin.message}\n`);
        process.exit(1);
      }
      payload = fromStdin.payload;
    } else {
      try {
        payload = JSON.parse(jsonArg!);
      } catch {
        process.stderr.write(`[queue] Invalid JSON payload: ${jsonArg}\n  Windows CMD: use "{""key"":""value""}" (double the inner quotes)\n  PowerShell / Bash: use '{"key":"value"}'\n`);
        process.exit(1);
      }
    }

    let timeout: number | undefined;
    // A --timeout without its value is an error: it used to fall back to the default without a word
    const timeoutFlag = readFlagValue(rest, '--timeout', 'a duration, e.g. --timeout 30s (30s, 5m, 1h)');
    if ('error' in timeoutFlag) {
      process.stderr.write(`[fail] ${timeoutFlag.error}\n`);
      process.exit(1);
    }
    if (timeoutFlag.value !== undefined) {
      try {
        timeout = parseDuration(timeoutFlag.value);
      } catch {
        process.stderr.write(`[queue] Invalid timeout: ${timeoutFlag.value} (use e.g. 30s, 5m, 1h)\n`);
        process.exit(1);
      }
    }

    // --project / -p, else QUEUE_PROJECT: the project is resolved here (name, alias or id) and the push carries its id
    // --direction (repeatable): where the event propagates from its project; absent = to-parents (the project and its ancestors)
    const directionFlag = parseDirectionFlag(rest);
    if (directionFlag.error !== undefined) {
      process.stderr.write(`[fail] ${directionFlag.error}\n`);
      process.exit(1);
    }
    // --origin-id: a relayed copy; the daemon runs one origin id once (protocol 1.8.0)
    const originIdFlag = readFlagValue(rest, '--origin-id', 'the id of the event on the machine that first pushed it, e.g. --origin-id 0b5c7d2e-...');
    if ('error' in originIdFlag) {
      process.stderr.write(`[fail] ${originIdFlag.error}\n`);
      process.exit(1);
    }
    // --from-machine-log: the command is an entry of the replicated log (`machine distribute`): its proposal id is the origin id, and an entry older than the replay limit is recorded without running any subscriber (protocol 1.9.0)
    let originId = originIdFlag.value;
    let replayed = false;
    const applySchemaFlag = readFlagValue(rest, '--apply-schema', 'the apply schema number of the replicated command, e.g. --apply-schema 1');
    if ('error' in applySchemaFlag) {
      process.stderr.write(`[fail] ${applySchemaFlag.error}\n`);
      process.exit(1);
    }
    if (applySchemaFlag.value !== undefined && !rest.includes('--from-machine-log')) {
      process.stderr.write('[fail] --apply-schema only goes with --from-machine-log. Fix: remove it, or add --from-machine-log.\n');
      process.exit(1);
    }
    if (rest.includes('--from-machine-log')) {
      // An apply schema this queue does not know is refused BEFORE anything is read or recorded: the command stays in the log until queue is updated here
      const schemaProblem = applySchemaProblem(applySchemaFlag.value);
      if (schemaProblem !== undefined) {
        process.stderr.write(`[fail] ${schemaProblem}\n`);
        process.exit(1);
      }
      if (originIdFlag.value !== undefined) {
        process.stderr.write('[fail] --from-machine-log and --origin-id exclude each other: the origin id is the proposal id machine gives. Fix: remove --origin-id.\n');
        process.exit(1);
      }
      const fromLog = resolveMachineLogPush(process.env, configDir, Date.now());
      if (!fromLog.ok) {
        process.stderr.write(`[fail] ${fromLog.message}\n`);
        process.exit(1);
      }
      originId = fromLog.originId;
      replayed = fromLog.replayed;
      if (replayed) {
        process.stderr.write(`[info] ${fromLog.audit}\n`);
      }
    }
    const target = resolvePushProject({ argv: rest, cwd: process.cwd(), registryDir: defaultRegistryDir(process.env), env: process.env });
    if (!target.ok) {
      process.stderr.write(`[fail] ${target.message}\n`);
      process.exit(1);
    }

    await ensureDaemon(configDir);
    const client = createQueueClient(configDir);

    const response = await client.send('push', { event, payload, timeout, ...(target.cwd !== undefined || target.project === undefined ? { cwd: target.cwd ?? process.cwd() } : {}), ...(target.project !== undefined && { project: target.project }), ...(directionFlag.value !== undefined && { direction: directionFlag.value }), ...(originId !== undefined && { originId }), ...(replayed && { replayed: true }) });

    const failure = pushFailure(response, 'Event', originId, replayed);
    if (failure) {
      process.stderr.write(failure + '\n');
      process.exit(1);
    }

    if (event.startsWith('before')) {
      process.stdout.write(JSON.stringify(response.result ?? null) + '\n');
    } else {
      const message = pushMessage(event, response);
      (message.stream === 'stderr' ? process.stderr : process.stdout).write(message.text);
    }

    return;
  }

  if (command === 'retry') {
    const idIdx = rest.indexOf('--event');
    const eventId = idIdx !== -1 ? rest[idIdx + 1] : undefined;
    if (!eventId) {
      process.stderr.write('Usage: queue retry --event <id>\n');
      process.exit(1);
    }
    await ensureDaemon(configDir);
    const client = createQueueClient(configDir);
    const response = await client.send('retry', { eventId });
    if (response.status === 'ok') {
      process.stdout.write('[ok] retry enqueued\n');
      return;
    }
    if (response.message !== undefined) {
      process.stderr.write(`[fail] ${response.message}\n`);
    } else if (response.status === 'not-found') {
      process.stderr.write(`[fail] no WAL entry with id ${eventId}: nothing was retried. The id is the WAL id of a pending or failed delivery (the Pending page of the dashboard shows it); the eventId of 'queue history' is not one.\n`);
    } else {
      process.stderr.write(`[fail] the daemon refused to retry ${eventId} without saying why (answer: ${JSON.stringify(response)}). Fix: 'queue logs' has the reason in the daemon log.\n`);
    }
    process.exit(1);
  }

  if (command === 'replay') {
    const eventId = flagCheck?.positionals[0];
    if (!eventId) {
      process.stderr.write('Usage: queue replay <eventId> [--cwd <directory>]\n');
      process.exit(1);
    }

    // Read before the history is searched: a flag without its value is the first thing to fix, never a silent fallback to the recorded directory
    const cwdFlag = readFlagValue(rest, '--cwd', 'a directory, e.g. --cwd ../other-project');
    if ('error' in cwdFlag) {
      process.stderr.write(`[fail] ${cwdFlag.error}\n`);
      process.exit(1);
    }

    const reader = new HistoryReader(pathJoin(configDir, 'history'));
    const entry = reader.findByEventId(eventId);
    if (!entry) {
      process.stderr.write(`[fail] No history entry found for eventId ${eventId}\n`);
      process.exit(1);
    }
    // An event of the reserved queue. namespace is built by the daemon: a replay is a push, which refuses it
    const reserved = replayReservedProblem(entry.event, eventId);
    if (reserved !== undefined) {
      process.stderr.write(`[fail] ${reserved}\n`);
      process.exit(1);
    }
    if (entry.payload === undefined) {
      process.stderr.write(
        `[fail] No payload recorded for eventId ${eventId} -- it predates 'queue replay' support, or it's an orphan outcome with no trigger record\n`
      );
      process.exit(1);
    }

    // The directory decides which subscribers fire: the recorded one, or the one named with --cwd, never a guess
    const { resolveReplayCwd } = await import('./replayCwd.js');
    const resolved = resolveReplayCwd(entry, cwdFlag.value);
    if (!resolved.ok) {
      process.stderr.write(resolved.message + '\n');
      process.exit(1);
    }
    const replayWhere = 'cwd' in resolved ? { cwd: resolved.cwd } : { project: resolved.project };

    await ensureDaemon(configDir);
    const client = createQueueClient(configDir);
    const response = await client.send('push', { event: entry.event, payload: entry.payload, ...replayWhere, replayOf: eventId, ...(entry.direction !== undefined && { direction: entry.direction }) });

    const failure = pushFailure(response, 'Replay');
    if (failure) {
      process.stderr.write(failure + '\n');
      process.exit(1);
    }
    process.stdout.write(`[ok] replayed '${entry.event}' as eventId ${response.eventId ?? '?'} (replay of ${eventId})\n`);
    return;
  }

  if (command === 'status') {
    const jsonFlag = rest.includes('--json');
    const projectFlag = parseProjectFlag(rest);
    if (projectFlag.error !== undefined) {
      process.stderr.write(`[fail] ${projectFlag.error}\n`);
      process.exit(1);
    }
    let projectId: string | undefined;
    if (projectFlag.value !== undefined) {
      const project = resolveProjectId(projectFlag.value, defaultRegistryDir(process.env));
      if (!project.ok) {
        process.stderr.write(`[fail] ${project.message}\n`);
        process.exit(1);
      }
      projectId = project.id;
    }
    const client = createQueueClient(configDir);
    const running = await client.isRunning().catch(() => false);
    if (!running) {
      // The queue files hold the counts whether or not a daemon runs: read them like the dashboard does, never a made-up zero
      let counts: ReturnType<typeof readQueueCounts>;
      try {
        counts = readQueueCounts(configDir, projectId);
      } catch (err) {
        process.stderr.write(`[fail] the daemon is not running and the queue files in ${configDir} could not be read: ${getErrorMessage(err)}. Fix: check that folder and its wal.ndjson / dlq.ndjson, or start the daemon (queue start).\n`);
        process.exit(1);
      }
      const data = { daemonRunning: false, pendingCount: counts.pendingCount, dlqCount: counts.dlqCount, ...(projectId !== undefined && { projectId }), cliVersion: getVersion(), source: 'queue-files' };
      if (process.stdout.isTTY && !jsonFlag) {
        // Not an error: the status of a stopped daemon is a valid answer (exit 0), so no [fail]
        process.stdout.write('[warn] daemon: not running\n');
        process.stdout.write('       daemon not running; counts read from the queue files\n');
        if (projectId !== undefined) {
          process.stdout.write(`       project: ${projectId} (pending and dlq count this project only)\n`);
        }
        process.stdout.write(`       pending: ${counts.pendingCount}\n`);
        process.stdout.write(`       dlq:     ${counts.dlqCount}\n`);
      } else {
        process.stdout.write(JSON.stringify(data) + '\n');
      }
      return;
    }
    let daemonStatus;
    try {
      daemonStatus = await fetchStatus(() => client.send('status', undefined), 'The queue daemon', "queue stop, then queue start; 'queue logs' has the daemon log");
    } catch (err) {
      process.stderr.write(`[fail] ${getErrorMessage(err)}\n`);
      process.exit(1);
    }
    // the counts of one project come from the queue files (the daemon counts everything), read here like the dashboard does
    const response = projectId === undefined ? daemonStatus : { ...daemonStatus, ...readQueueCounts(configDir, projectId) };
    const { execFileSync: execFS } = await import('node:child_process');
    let orchAvailable = false;
    try {
      execFS(process.platform === 'win32' ? 'where' : 'which', ['orch'], { stdio: 'pipe', windowsHide: true });
      orchAvailable = true;
    } catch {
      orchAvailable = false;
    }
    const daemonVersion = await readDaemonVersion(configDir);
    const mismatch = versionMismatchWarning(daemonVersion, getVersion());
    const daemonPort = readDaemonPort(configDir);
    // `source`: where pendingCount and dlqCount were read (the daemon, or the queue files for the counts of one project)
    const data = { ...response, ...(projectId !== undefined && { projectId }), orchAvailable, ...(daemonVersion !== undefined && { daemonVersion }), ...(daemonPort !== undefined && { port: daemonPort }), cliVersion: getVersion(), source: projectId === undefined ? 'daemon' : 'queue-files' };
    if (mismatch !== undefined) {
      process.stderr.write(`[warn] ${mismatch}
`);
    }
    if (process.stdout.isTTY && !jsonFlag) {
      process.stdout.write('[ok]  daemon:  running\n');
      if (projectId !== undefined) {
        process.stdout.write(`      project: ${projectId} (pending and dlq count this project only)\n`);
      }
      process.stdout.write(`      pending: ${response.pendingCount}\n`);
      process.stdout.write(`      dlq:     ${response.dlqCount}\n`);
      process.stdout.write(`      uptime:  ${formatUptime(response.uptimeSec ?? 0)}\n`);
      process.stdout.write(`      pid:     ${response.pid ?? '?'}\n`);
      process.stdout.write(`      port:    ${daemonPort ?? '?'}\n`);
      process.stdout.write(`      orch:    ${orchAvailable ? 'available' : 'not found'}\n`);
      process.stdout.write(`      version: ${daemonVersion ?? '?'}${daemonVersion === getVersion() ? '' : ` (this CLI: ${getVersion()})`}\n`);
    } else {
      process.stdout.write(JSON.stringify(data) + '\n');
    }
    return;
  }

  if (command === 'list-subscribers') {
    const jsonFlag = rest.includes('--json');
    // Event is the first non-flag argument
    const event = rest.find(arg => !arg.startsWith('--'));
    await ensureDaemon(configDir);
    const client = createQueueClient(configDir);
    const response = await client.send('list-subscribers', { event, cwd: process.cwd() });
    if (process.stdout.isTTY && !jsonFlag) {
      if (response.subscribers.length === 0) {
        process.stdout.write('[ok] no subscribers\n');
      } else {
        for (const sub of response.subscribers) {
          process.stdout.write(`[ok] ${sub.subscriberId}  ${sub.type}  ${subscriberTarget(sub) ?? '?'}${disabledMarker(sub)}\n`);
        }
      }
      // The waits that are running (`queue wait`) are not subscribers, so not in the JSON array: the terminal form shows them
      process.stdout.write(waitingNowSection(configDir, event, process.stderr));
    } else {
      process.stdout.write(JSON.stringify(response.subscribers, null, 2) + '\n');
    }
    return;
  }

  if (command === 'dlq') {
    const sub = rest[0];

    if (sub === undefined || sub === '--help' || sub === '-h') {
      process.stdout.write(DLQ_GROUP_HELP);
      return;
    }

    if (sub === 'list') {
      await ensureDaemon(configDir);
      const client = createQueueClient(configDir);
      const response = await client.send('dlq-list', undefined);
      const projectFlag = parseProjectFlag(rest);
      if (projectFlag.error !== undefined) {
        process.stderr.write(`[fail] ${projectFlag.error}\n`);
        process.exit(1);
      }
      let projectId: string | undefined;
      if (projectFlag.value !== undefined) {
        const project = resolveProjectId(projectFlag.value, defaultRegistryDir(process.env));
        if (!project.ok) {
          process.stderr.write(`[fail] ${project.message}\n`);
          process.exit(1);
        }
        projectId = project.id;
      }
      process.stdout.write(JSON.stringify(onlyProject(response.entries, projectId), null, 2) + '\n');
      return;
    }

    if (sub === 'replay') {
      const parsed = parseDlqIdArgs(rest.slice(1));
      if (parsed.error !== undefined || parsed.id === undefined) {
        process.stderr.write(parsed.error !== undefined ? `[fail] ${parsed.error}\nUsage: queue dlq replay --id <id>\n` : 'Usage: queue dlq replay --id <id>\n');
        process.exit(1);
      }
      const id = parsed.id;
      await ensureDaemon(configDir);
      const client = createQueueClient(configDir);
      const response = await client.send('dlq-replay', { id });
      if (response.status === 'ok') {
        process.stdout.write('[ok] replayed\n');
        return;
      }
      if (response.status === 'not-found') {
        process.stderr.write(`[fail] ${noDlqEntryMessage(id)}\n`);
      } else if (response.status === 'error' && typeof response.message === 'string') {
        process.stderr.write(`[fail] ${response.message}\n`);
      } else {
        process.stderr.write(`[fail] the daemon gave an answer this CLI does not understand, so the replay of ${id} cannot be confirmed: ${JSON.stringify(response)}. Check 'queue dlq list', and update the CLI and the daemon so they agree (queue stop, then queue start).\n`);
      }
      process.exit(1);
    }

    if (sub === 'clear') {
      const parsed = parseDlqIdArgs(rest.slice(1));
      if (parsed.error !== undefined) {
        process.stderr.write(`[fail] ${parsed.error}. Nothing was cleared. To clear the whole DLQ, run 'queue dlq clear' without --id.\n`);
        process.exit(1);
      }
      await ensureDaemon(configDir);
      const client = createQueueClient(configDir);
      const response = await client.send('dlq-clear', { id: parsed.id });
      if (response.reason !== undefined) {
        process.stderr.write(`[fail] ${response.reason}\n`);
        process.exit(1);
      }
      if (parsed.id !== undefined) {
        if (response.cleared === 0) {
          process.stderr.write(`[fail] ${noDlqEntryMessage(parsed.id)}\n`);
          process.exit(1);
        }
        process.stdout.write(`[ok] cleared ${response.cleared} entries (id ${parsed.id})\n`);
      } else if (response.cleared === 0) {
        process.stdout.write('[ok] the DLQ was already empty: 0 entries cleared\n');
      } else {
        process.stdout.write(`[ok] cleared ${response.cleared} entries (the whole DLQ)\n`);
      }
      return;
    }

    process.stderr.write(`Unknown dlq subcommand: ${sub ?? '(none)'}\nUse: queue dlq list|replay|clear\n`);
    process.exit(1);
  }

  if (command === 'start') {
    const client = createQueueClient(configDir);
    const running = await client.isRunning().catch(() => false);
    if (running) {
      process.stderr.write('[ok] daemon already running\n');
      // The requested port only counts for a daemon that starts: say so instead of letting a different value pass unnoticed
      exitOnInvalidPortEnv([QUEUE_DAEMON_PORT_ENV]);
      const requested = readPortEnv(QUEUE_DAEMON_PORT_ENV);
      const actual = readDaemonPort(configDir);
      if (requested !== undefined && actual !== undefined && requested !== actual) {
        process.stderr.write(`[warn] ${QUEUE_DAEMON_PORT_ENV}=${requested} was ignored: the running daemon listens on port ${actual}. Fix: queue stop, then queue start\n`);
      }
      return;
    }
    spawnQueueDaemon(configDir);
    const started = await waitForDaemon(configDir, 5000);
    if (started) {
      process.stderr.write('[ok] daemon started\n');
    } else {
      process.stderr.write(daemonStartFailure(configDir));
      process.exit(1);
    }
    return;
  }

  if (command === 'stop') {
    const client = createQueueClient(configDir);
    // 'quit' is a built-in daemon command; cast to bypass typing
    const exitCode = await daemonStop({ isRunning: () => client.isRunning(), send: client.send as (cmd: 'quit', payload: undefined) => Promise<unknown> }, { stdout: process.stdout, stderr: process.stderr });
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
    return;
  }

  if (command === 'relay') {
    await relayCommand(configDir, rest);
    return;
  }

  // Backward-compatible top-level alias for `queue cli logs`
  if (command === 'logs') {
    await queueLogsCommand(configDir, { follow: rest.includes('--follow') || rest.includes('-f') });
    return;
  }

  if (command === 'events') {
    process.exit(await eventsCommand(rest, {
      configDir,
      io: { stdout: process.stdout, stderr: process.stderr },
      now: () => Date.now(),
      readFile: (path) => readFileSync(path, 'utf8'),
      protocolVersion: PROTOCOL_VERSION,
      register: async (request) => {
        await ensureDaemon(configDir);
        try {
          return { kind: 'response', response: await createQueueClient(configDir).send('register-events', request) };
        } catch (err) {
          // An older daemon answers 404 for a command it does not know
          if (err instanceof DaemonCommandNotFoundError) {
            return { kind: 'unsupported' };
          }
          throw err;
        }
      },
    }).catch((err: unknown) => {
      process.stderr.write(`[fail] queue events ${rest[0] ?? ''}: ${getErrorMessage(err)}\n`);
      return 1;
    }));
  }

  if (command === 'wait') {
    process.exit(await queueWaitCommand(configDir, rest, () => startRelayFromCli(configDir)));
  }

  if (command === 'remote') {
    process.exit(remoteCommand(rest, { io: { stdout: process.stdout, stderr: process.stderr } }));
  }

  if (command === 'distribute') {
    process.exit(distributeCommand(rest, { configDir, binPath: pathJoin(pathDirname(fileURLToPath(import.meta.url)), 'bin', 'queue.js'), nodePath: process.execPath, io: { stdout: process.stdout, stderr: process.stderr } }));
  }

  if (command === 'waiters') {
    process.exit(await waitersCommand(rest, { configDir, io: { stdout: process.stdout, stderr: process.stderr } }));
  }

  // Domain concept (audit trail), not CLI tooling -- top-level only, no `queue cli history`.
  if (command === 'history') {
    await queueHistoryCommand(configDir, rest);
    return;
  }

  if (command === 'cli') {
    const sub = rest[0];

    if (!sub || sub === '--help' || sub === '-h') {
      process.stdout.write(CLI_GROUP_HELP);
      return;
    }

    if (sub === 'self-check') {
      const client = createQueueClient(configDir);

      await runSelfCheck([
        async () => ({
          name: `version: ${VERSION}`,
          ok: VERSION !== 'undefined' && !VERSION.startsWith('0.0.0-dev'),
        }),
        async () => {
          // An old platform package (the unsigned Go executable) installed on its own survives the update: the check stays ok, the warning names the command that removes it
          // (this file runs from the bundle, which sits in <node_modules>/@wadeck-app/queue-cli)
          // The package dir is the folder of the bundle: the copy installed next to it (top level) and the one nested inside it are both looked at
          const packageDir = pathDirname(fileURLToPath(import.meta.url));
          const { found: leftovers, unreadable } = scanLeftoverPlatformPackages([pathDirname(packageDir), nestedScopeDir(packageDir)], { cliName: 'queue-cli' });
          for (const line of [...leftoverPlatformPackageWarnings(leftovers, 'queue'), ...unreadableLeftoverWarnings(unreadable)]) process.stderr.write(`[warn] launcher — ${line}\n`);
          const found = leftovers.length === 0 ? 'no native launcher installed' : `${leftovers.length} old native launcher package(s) found (see the warning)`;
          return { name: 'launcher', ok: true, detail: unreadable.length === 0 ? found : `${found}; ${unreadable.length} folder(s) could not be checked (see the warning)` };
        },
        async () => {
          // A stale launcher breaks the signed alias of 'machine distribute' on this node; one never created is only said (nobody may use distribute here)
          const binPath = pathJoin(pathDirname(fileURLToPath(import.meta.url)), 'bin', 'queue.js');
          const problem = launcherProblem(configDir, binPath);
          if (problem === undefined) return { name: 'distribute launcher', ok: true, detail: launcherPath(configDir) };
          if (existsSync(launcherPath(configDir))) process.stderr.write(`[warn] distribute launcher — ${problem}\n`);
          return { name: 'distribute launcher', ok: true, detail: existsSync(launcherPath(configDir)) ? 'stale (see the warning)' : 'not created (queue distribute launcher)' };
        },
        async () => ({
          name: 'config-dir',
          ok: isConfigDirWritable(configDir),
          detail: configDir,
        }),
        async () => {
          let daemonRunning = false;
          try { daemonRunning = await client.isRunning(); } catch { /* not running */ }
          if (!daemonRunning) {
            return { name: 'daemon', ok: true, detail: 'not running (skipped)' };
          }
          try {
            const info = await client.version();
            const ok = typeof info?.version === 'string' && info.version.length > 0;
            return {
              name: 'daemon',
              ok,
              detail: ok ? `running, v${info.version}` : `unexpected version response: ${JSON.stringify(info)}`,
            };
          } catch (e: unknown) {
            return { name: 'daemon', ok: false, detail: getErrorMessage(e) };
          }
        },
        async () => {
          const portFile = pathJoin(configDir, 'config.port');
          const { existsSync, readFileSync } = await import('node:fs');
          if (!existsSync(portFile)) {
            return { name: 'port-file', ok: true, detail: 'absent (skipped)' };
          }
          try {
            const data = JSON.parse(readFileSync(portFile, 'utf8'));
            const ok = typeof data?.port === 'number' && typeof data?.pid === 'number';
            return { name: 'port-file', ok, detail: ok ? 'port valid' : 'missing port or pid fields' };
          } catch (e: unknown) {
            return { name: 'port-file', ok: false, detail: getErrorMessage(e) };
          }
        },
      ]);
      process.exit(0);
    }

    if (sub === 'logs') {
      const subArgs = rest.slice(1);
      warnUnknownArgs(subArgs, ['--follow', '-f'], 'queue cli logs');
      await queueLogsCommand(configDir, { follow: subArgs.includes('--follow') || subArgs.includes('-f') });
      return;
    }

    if (sub === 'version') {
      warnUnknownArgs(rest.slice(1), [], 'queue cli version');
      const channel = readChannelFromConfig(configDir);
      await cliVersionCommand('@wadeck-app/queue-cli', VERSION, channel);
      return;
    }

    if (sub === 'update') {
      // Before anything with a side effect: a repo-built bundle must never run `npm install -g` (incident 2026-10-24/25).
      if (!isReleaseVersion(getVersion())) {
        process.stderr.write(`[fail] ${devBuildRefusalMessage('queue', getVersion())}\n`);
        process.exit(1);
      }
      const { dirname } = await import('node:path');
      const { existsSync } = await import('node:fs');
      const updaterPath = pathJoin(dirname(bundlePath), 'queue-updater.cjs');
      if (!existsSync(updaterPath)) {
        process.stderr.write(`[fail] updater not found at: ${updaterPath}\n`);
        process.exit(1);
      }
      await cliUpdateCommand(updaterPath, '@wadeck-app/queue-cli', { rawArgs: rest.slice(1) });
      return;
    }

    if (sub === 'rollback') {
      // Same rule as `update`: a repo-built bundle must never run `npm install -g`
      if (!isReleaseVersion(getVersion())) {
        process.stderr.write(`[fail] ${devBuildRefusalMessage('queue', getVersion())}\n`);
        process.exit(1);
      }
      await cliRollbackCommand('@wadeck-app/queue-cli', configDir);
      return;
    }

    process.stderr.write(`Unknown cli subcommand: ${sub}\nUse: queue cli version|self-check|update|rollback|logs\n`);
    process.exit(1);
  }

  if (command === 'sub' || command === 'subscribers') {
    const code = await runSubCommand(rest, {
      configDir,
      cwd: process.cwd(),
      registryDir: defaultRegistryDir(process.env),
      io: { stdout: process.stdout, stderr: process.stderr },
      isTTY: process.stdout.isTTY === true,
      actions: createBuiltinActionRegistry,
      listFromDaemon: async (event) => {
        await ensureDaemon(configDir);
        const response = await createQueueClient(configDir).send('list-subscribers', { event, cwd: process.cwd() });
        return response.subscribers;
      },
      waitingNow: (event) => waitingNowSection(configDir, event, process.stderr),
      help: SUB_GROUP_HELP,
    });
    if (code !== 0) {
      process.exit(code);
    }
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  usage();
  process.exit(1);

  } finally {
    // The version is passed so that a dev build (not a release) spawns nothing: it would run `npm install -g` from a repo build
    updateManager.scheduleBackgroundUpdate(bundlePath, 'queue-updater.cjs', getVersion());
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] === currentFile || process.argv[1]?.endsWith('QueueIndex.js') || process.argv[1]?.endsWith('QueueIndex.ts') || process.argv[1]?.endsWith('queue.cjs')) {
  main().catch((err: unknown) => {
    process.stderr.write(`[queue] Fatal error: ${getErrorMessage(err)}\n`);
    process.exit(1);
  });
}

export { main as runQueueCommand };
