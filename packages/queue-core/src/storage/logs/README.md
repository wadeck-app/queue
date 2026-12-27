# logs

What the daemon writes about dispatches, and the readers of it (`queue logs`, `queue history`, the dashboard).

- `EventLogger.ts`: writes the dispatch log and diagnostics.
- `HistoryLog.ts`: writes the history record of each event.
- `HistoryReader.ts`: reads the history (filters, trigger lookup).
- `LogFormatter.ts`: renders log lines for `queue logs`.
- `LogReader.ts`: tails and reads log files.
- `LogRecords.ts`: the log as structured records for the dashboard.
- `LogRetention.ts`: age and size policy that prunes the log files.
- `LogFiles.test.ts`, `EntryShape.test.ts`: log file listing, entry shape.
