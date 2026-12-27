# wait

`queue wait <event>`, `queue waiters`, and the registration of a wait while it runs.

- `waitCli.ts`: the `queue wait` command.
- `eventWaitCommand.ts`, `eventWaitArgs.ts`, `eventWaitCatalog.ts`: the event wait, its flags, the catalog check of the name.
- `remoteWaitCommand.ts`: `queue wait --remote`.
- `waitSession.ts`: lists the wait, heartbeat, `end` record on every exit.
- `wakeSignal.ts`: the sleep between history reads, ended early by a wake.
- `waitersCli.ts`, `waitersView.ts`: `queue waiters` and the "Waiting now" view.
