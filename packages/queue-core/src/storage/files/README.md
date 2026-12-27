# files

Crash-safe file primitives under the stores, and the tests of their durability.

- `AppendLine.ts`: appends one ndjson line, repairing a torn tail first.
- `AtomicRename.ts`: replaces a file by rename, retrying the transient Windows errors.
- `FileLock.ts`: cross-process lock file with takeover detection.
- `StorageDiagnostics.ts`: the diagnostic callback shape the stores report through.
- `Durability.test.ts`, `RenameWiring.test.ts`, `StorageModes.test.ts`, `concurrency.test.ts`: durability, rename wiring, storage modes, multi-process writes.
