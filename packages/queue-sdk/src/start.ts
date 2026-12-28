// Entry point `@wadeck-app/queue-sdk/start`: starts the daemon on demand, for programs that call its HTTP API themselves (the app-core module).
export { defaultStartDeps, startDaemon } from './daemon/start.js';
export type { StartDeps, StartResult } from './daemon/start.js';
