import { ensureDaemonClient } from '../daemon/ensure.js';
import type { PushResponse } from '@wadeck-app/queue-core';

/** Pushes a one-off event, mirroring `queue push <event> <payload>`. For manual testing from the dashboard, not a delivery-guaranteed API. */
export async function pushEvent(configDir: string, event: string, payload: unknown, opts: { cwd?: string; timeout?: number } = {}): Promise<PushResponse> {
  const client = await ensureDaemonClient(configDir);
  return client.send('push', { event, payload, cwd: opts.cwd ?? process.cwd(), timeout: opts.timeout });
}
