# action

The propose side: the `distribute` action that the daemon runs, and the runner that calls `machine distribute`.

- `distributeAction.ts`: the `ActionPlugin` (builds the command, calls the runner).
- `distributeRunner.ts`: the runner contract (call and outcome types).
- `machineDistributeRunner.ts`: spawns `machine distribute --stdin -- <words>` and reads its result.
