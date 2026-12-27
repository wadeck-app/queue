# transport

How an event reaches a subscriber: a command, an HTTP call or an action, and what is kept of the output.

- `CliTransport.ts`: runs a `cli` subscriber's command.
- `HttpTransport.ts`: calls an `http` subscriber.
- `ActionTransport.ts`: builds what an action plugin may do for one run.
- `OutputCapture.ts`, `BoundedOutput.ts`: bound and prepare child output for the log.
- `NpmShim.ts`, `windowsProgram.ts`: resolve npm `.cmd` shims and Windows program names without `cmd.exe`.
