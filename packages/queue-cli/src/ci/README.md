# ci

`queue wait ci <sha>`: waits for the GitHub workflow runs a push starts.

- `ciWaitCommand.ts`, `ciWait.ts`: the command and the wait loop.
- `ciWaitArgs.ts`: its flags.
- `ciInfer.ts`: which workflows a commit is expected to start (from `.github/workflows`).
- `ciGit.ts`: git facts (repo, branch, pushed state).
- `ciGithubRuns.ts`: reads the runs of a commit from GitHub.
- `ciWaitRelayHistory.ts`: reads the relay's webhook deliveries.
