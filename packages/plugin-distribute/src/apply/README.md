# apply

The apply side: reads what machine hands the tool (`MACHINE_LOG_*`) and decides the replay.

- `machineLogContext.ts`: parses `MACHINE_LOG_*` and gives the replay verdict.
- `machineLogPush.ts`: turns the context and `distribute.yml` into the flags of `queue push`.
