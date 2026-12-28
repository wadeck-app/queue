import { createQueueAppClient } from './client.js';

export interface DaemonState {
  running: boolean;
  /** What to tell the user when the daemon is stopped (null when it runs). */
  hint: string | null;
}

export const DAEMON_DOWN_HINT = 'The daemon is stopped: nothing is retried until it runs. It starts by itself when you push, replay or retry.';

/** Whether the daemon answers. The queue files are read without it; the operations that run subscribers start it. */
export async function getDaemonState(configDir: string): Promise<DaemonState> {
  const running = await createQueueAppClient(configDir).isRunning().catch(() => false);
  return { running, hint: running ? null : DAEMON_DOWN_HINT };
}
