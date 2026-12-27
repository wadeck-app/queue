# push

Pushing mapped events into the queue daemon.

- `push.ts`: client of the queue daemon (starts it when needed, pushes events).
- `pushLogLine.ts`: the one-line log summary of a push.
- `payloadMatch.ts`: payload-path matching of a subscription filter.
