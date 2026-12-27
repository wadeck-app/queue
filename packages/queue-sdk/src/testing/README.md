# testing

Fakes for the SDK's own tests, and for consumers through `@wadeck-app/queue-sdk/testing`.

- `fakeDaemon.ts`: a fake queue daemon over loopback HTTP.
- `fakeQueue.ts`: a fake `queue` program for start-on-demand tests.
- `waitFor.ts`: polls until a condition holds.
