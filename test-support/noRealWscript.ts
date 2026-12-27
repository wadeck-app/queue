// A test process never launches a REAL wscript.exe (the hidden-window launcher of spawnDetachedProcess, queue-core): it throws, naming the call, instead.
//
// Why: a launch whose queue-spawn-*.vbs the temp leak guard (tempLeakGuard.ts) or a test removed before wscript read it shows a modal Windows Script Host
// "file not found" dialog on the developer's screen (seen twice on 2026-12-05 during runs of QueueCli.test.ts; the launching test was not identified).
// With this guard such a launch fails the test that made it, with the stack, and nothing appears on screen.
//
// Only the process that runs the tests is covered: the bundle that an integration test spawns (a child process) keeps its real, intended launches.
// A test that mocks `node:child_process` with vi.mock is unaffected (its own spawn replaces this one).
import { createRequire, syncBuiltinESMExports } from 'node:module';

const WSCRIPT = /(^|[\\/])wscript(\.exe)?$/i;
const GUARDED = Symbol.for('queue.test.noRealWscript');
// Kept on globalThis: the setup file and a test file may load this module as two instances
const ALLOWED = Symbol.for('queue.test.noRealWscript.allowed');
const state = globalThis as unknown as { [ALLOWED]?: number };
const allowedCount = (): number => state[ALLOWED] ?? 0;

// A test that launches wscript on purpose, with a .vbs it created and keeps (the self-delete test of spawnDetachedProcess in queue-core), raises the counter
// Symbol.for('queue.test.noRealWscript.allowed') on globalThis around that one launch and lowers it after (no import: queue-core's tsconfig cannot reach this folder).

export function forbidRealWscript(): void {
  const childProcess = createRequire(import.meta.url)('node:child_process') as { spawn: ((...args: unknown[]) => unknown) & { [GUARDED]?: true } };
  if (childProcess.spawn[GUARDED] === true) {
    return;
  }
  const realSpawn = childProcess.spawn;
  const guarded = function guardedSpawn(this: unknown, command: unknown, ...rest: unknown[]): unknown {
    if (allowedCount() === 0 && typeof command === 'string' && WSCRIPT.test(command)) {
      throw new Error(`A test tried to launch a real wscript.exe (${String(Array.isArray(rest[0]) ? rest[0][0] : rest[0])}): it would show a Windows Script Host dialog if the .vbs is gone. Fix: mock the spawn of this test (vi.mock('node:child_process')) or inject the launcher, see test-support/noRealWscript.ts.`);
    }
    return realSpawn.call(this, command, ...rest);
  } as typeof realSpawn;
  guarded[GUARDED] = true;
  childProcess.spawn = guarded;
  // The named import `{ spawn }` of a builtin is a live binding only after this
  syncBuiltinESMExports();
}
