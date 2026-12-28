import type { DaemonClient } from '@wadeck-app/singleton-daemon-kit';
import type { QueueCommands } from '@wadeck-app/queue-core';
import { defaultStartDeps, startDaemon } from '@wadeck-app/queue-sdk/start';
import { createQueueAppClient } from './client.js';
import { DaemonUnreachableError } from '../shared/errors.js';

const isRunning = (client: DaemonClient<QueueCommands>): Promise<boolean> => client.isRunning().catch(() => false);

/** One check-and-start at a time per config dir: actions arriving together wait for the same one. */
const inFlight = new Map<string, Promise<DaemonClient<QueueCommands>>>();

async function checkAndStart(configDir: string): Promise<DaemonClient<QueueCommands>> {
  const client = createQueueAppClient(configDir);
  if (await isRunning(client)) {
    return client;
  }
  // `queue start` (found on the PATH of the app-core server), then a wait until the daemon answers
  const result = await startDaemon(configDir, defaultStartDeps(() => isRunning(client)));
  if (!result.ok) {
    throw new DaemonUnreachableError(`The queue daemon was stopped and could not be started: ${result.reason}`);
  }
  return client;
}

/** The client of a running daemon, starting it first when it is stopped. Throws DaemonUnreachableError, saying why, when it cannot be started. */
export function ensureDaemonClient(configDir: string): Promise<DaemonClient<QueueCommands>> {
  let pending = inFlight.get(configDir);
  if (pending === undefined) {
    pending = checkAndStart(configDir).finally(() => inFlight.delete(configDir));
    inFlight.set(configDir, pending);
  }
  return pending;
}
