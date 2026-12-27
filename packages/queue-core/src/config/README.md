# config

Where the queue's configuration lives and how it is read.

- `ConfigLoader.ts`: loads and validates `subscribers.yml`.
- `unknownKeys.ts`: reports keys of `subscribers.yml` that nothing reads.
- `configDir.ts`: resolves the config dir (`QUEUE_CONFIG_DIR`, XDG, `~/.config/queue`).
- `reservedEvents.ts`: the `queue.` event namespace reserved to the daemon.
- `configDirSdkParity.test.ts`: checks that core and the SDK resolve the same dir.
