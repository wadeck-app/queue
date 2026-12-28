import type { RetryResponse } from '@wadeck-app/queue-core';
import { ensureDaemonClient } from '../daemon/ensure.js';

/** Re-dispatches a pending event of the WAL (`queue retry --event <id>`). This runs the subscribers again, so it goes through the daemon. */
export async function retryEvent(configDir: string, eventId: string): Promise<RetryResponse> {
  const client = await ensureDaemonClient(configDir);
  return client.send('retry', { eventId });
}
