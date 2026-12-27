// How long a command waits for the queue daemon it just spawned to answer.

/** What a command waits for a freshly spawned queue daemon to answer, when nothing else is configured. */
export const DEFAULT_DAEMON_START_TIMEOUT_MS = 5000;

/** Environment variable that overrides DEFAULT_DAEMON_START_TIMEOUT_MS (integer milliseconds, 1000-600000). The tests set it high: a start measured in real time depends on the load of the machine. */
export const QUEUE_DAEMON_START_TIMEOUT_ENV = 'QUEUE_DAEMON_START_TIMEOUT_MS';

const MIN_MS = 1000;
const MAX_MS = 600_000;

/** A start timeout variable that is set but is not an integer in 1000-600000. Never swallowed: the command stops and says how to fix it. */
export class InvalidStartTimeoutEnvError extends Error {
  constructor(readonly value: string) {
    super(
      `${QUEUE_DAEMON_START_TIMEOUT_ENV}=${JSON.stringify(value)} is not a valid timeout: expected an integer number of milliseconds between ${MIN_MS} and ${MAX_MS}. ` +
      `Fix: set ${QUEUE_DAEMON_START_TIMEOUT_ENV} to such a number, or unset it to wait ${DEFAULT_DAEMON_START_TIMEOUT_MS} ms.`,
    );
    this.name = 'InvalidStartTimeoutEnvError';
  }
}

/** The wait for a freshly spawned daemon, in ms. A set but invalid value (including the empty string) throws InvalidStartTimeoutEnvError. */
export function resolveDaemonStartTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[QUEUE_DAEMON_START_TIMEOUT_ENV];
  if (raw === undefined) {
    return DEFAULT_DAEMON_START_TIMEOUT_MS;
  }
  const ms = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(ms) || ms < MIN_MS || ms > MAX_MS) {
    throw new InvalidStartTimeoutEnvError(raw);
  }
  return ms;
}
