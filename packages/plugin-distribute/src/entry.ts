// The program `queue plugin distribute` starts (bundled as plugins/distribute.cjs of the queue-cli package).
import { spawnSync } from 'node:child_process';
import { listReplayedEntries } from '@wadeck-app/queue-core';
import { distributeMain } from './distributeMain.js';

const code = distributeMain(process.argv.slice(2), {
  env: process.env,
  nowMs: () => Date.now(),
  nodePath: process.execPath,
  io: { stdout: process.stdout, stderr: process.stderr },
  replayedSince: (configDir, sinceMs) => listReplayedEntries(configDir, sinceMs).map((entry) => ({ eventId: entry.eventId, event: entry.event, ts: entry.ts })),
  pushToQueue: (bundleFile, args, env) => {
    const result = spawnSync(process.execPath, [bundleFile, ...args], { stdio: 'inherit', env, windowsHide: true });
    if (result.error !== undefined) {
      process.stderr.write(`[fail] cannot run queue (${bundleFile}): ${result.error.message}. Fix: queue cli update, or reinstall: npm install -g @wadeck-app/queue-cli\n`);
      return 1;
    }
    return result.status ?? 1;
  },
});
process.exit(code);
