# waiters

The record of `queue wait` calls and the wake that releases them.

- `WaiterRecord.ts`: the waiter file format.
- `WaiterRegistry.ts`: registers and unregisters a wait.
- `WaiterLiveness.ts`: when a waiter counts as live.
- `WaiterScan.ts`: reads the waiter files.
- `WaiterHistory.ts`, `WaiterHistoryReader.ts`: the history of waits, write and read.
- `WaiterMatch.ts`: whether a history record satisfies a wait.
- `WaiterWake.ts`, `WaiterWakeListener.ts`, `WaiterNotifier.ts`: the wake pipe, its listener and the daemon's notifier.
- `waiterName.ts`: the `<who>.<what>` name format.
- `waitingText.ts`: the "Waiting now" text.
