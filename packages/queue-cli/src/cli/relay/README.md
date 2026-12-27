# relay

The `queue relay` commands (the webhook relay client).

- `relayStart.ts`, `relayStop.ts`: start and stop the relay daemon.
- `relayOnDemand.ts`: starts the relay for a wait on an `on.<source>.<type>` event.
- `relayStatusView.ts`: status text.
- `relayWebhookList.ts`, `relayWebhookHistory.ts`: webhooks and deliveries on the relay.
- `relayYmlTemplate.ts`: the `relay.yml` template and help.
