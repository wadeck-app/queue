# connection

The WebSocket link to the webhook relay.

- `RelayConnection.ts`: connects, reconnects with backoff, hands each envelope to the plugin.
- `RelayConnection.*.test.ts`: backoff, client side, duplicate source, garbage frames.
