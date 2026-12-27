# daemon

Finding, reaching and starting the queue daemon.

- `configDir.ts`: resolves the queue config dir.
- `daemon.ts`: reads the daemon's port and token files and probes it.
- `start.ts`: starts the daemon on demand through `queue start`.
- `http.ts`: loopback HTTP request helper.
