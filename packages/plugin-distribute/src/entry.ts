// The program `queue plugin distribute` starts (bundled as plugins/distribute.cjs of the queue-cli package).
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { getErrorMessage, listReplayedEntries } from '@wadeck-app/queue-core';
import { distributeMain } from './distributeMain.js';

const code = distributeMain(process.argv.slice(2), {
  env: process.env,
  nowMs: () => Date.now(),
  nodePath: process.execPath,
  io: { stdout: process.stdout, stderr: process.stderr },
  replayedSince: (configDir, sinceMs) => listReplayedEntries(configDir, sinceMs).map((entry) => ({ eventId: entry.eventId, event: entry.event, ts: entry.ts })),
  readStdin: () => {
    try {
      return readFileSync(0, 'utf8');
    } catch {
      // no standard input at all (a closed or absent stream) is an empty body
      return '';
    }
  },
  pushToQueue: (bundleFile, args, env, stdin) => {
    const result = spawnSync(process.execPath, [bundleFile, ...args], { stdio: ['pipe', 'inherit', 'inherit'], input: stdin, env, windowsHide: true });
    if (result.error !== undefined) {
      process.stderr.write(`[fail] cannot run queue (${bundleFile}): ${getErrorMessage(result.error)}. Fix: queue cli update, or reinstall: npm install -g @wadeck-app/queue-cli\n`);
      return 1;
    }
    return result.status ?? 1;
  },
});
process.exit(code);
