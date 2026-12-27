// violations-suppress: ts/no-barrel-index package entry point (package.json main/types): its exports are the package's public API, deleting it would expose dist internals to every consumer
// Public barrel for @wadeck-app/queue-relay-client.
export type { RelayPlugin, RelayEnvelope, MappedEvent } from './plugins/plugin-api.js';
export { loadPlugin, registerBuiltinPlugin, listBuiltinPlugins } from './plugins/plugin-api.js';
export type { RelayConfig, PluginConfig, SubscriptionConfig } from './config.js';
export { RelayConfigSchema, loadRelayConfig } from './config.js';
export { RelayConnection } from './connection/RelayConnection.js';
export type { RelayConnectionOptions } from './connection/RelayConnection.js';
export { startRelayDaemon, RELAY_DAEMON_PORT } from './daemon/RelayDaemon.js';
export type { RelayStatus, RelayCommands } from './daemon/RelayDaemon.js';
export { relayStateDir, createRelayClient } from './relayClient.js';
export { createRelayApiClient, RelayApiError, summarizePayload, httpBaseFromRelayUrl } from './relayApi.js';
export type { RelayApiClientOptions, WebhookConfigInfo, DeliveryInfo, DeliveryQuery } from './relayApi.js';
export { registerWaiter, unregisterWaiter, liveWaiterCount, markOnDemand, pinRelay, isOnDemand, startIdleWatchdog, DEFAULT_IDLE_GRACE_MS } from './onDemand.js';
export type { IdleWatchdogOptions } from './onDemand.js';
