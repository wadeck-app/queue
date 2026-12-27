import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load as yamlLoad } from 'js-yaml';
import { z } from 'zod';
import { getErrorMessage, isRecord, nearestEventNames } from '@wadeck-app/queue-core';
import { resolveRelayToken } from './identity/secrets.js';

const SubscriptionConfigSchema = z.object({
  eventType: z.array(z.string()).optional(),
  payloadMatch: z.record(z.string().min(1), z.union([z.string(), z.number(), z.boolean()])).optional(),
  /** Overrides the plugin's own mapEvent-derived event name when set. */
  queueEvent: z.string().nullable().optional(),
}).strict();

const PluginConfigSchema = z.object({
  /** Package name to dynamically import, e.g. "@wadeck-app/plugin-github". */
  module: z.string().min(1),
  subscriptions: z.array(SubscriptionConfigSchema).min(1),
}).strict();

// Validate relayUrl: must be wss://, or ws:// with localhost/127.0.0.1/[::1]
// Returns the validation result and error message if invalid
function validateRelayUrl(url: string): { valid: boolean; message?: string } {
  try {
    const parsed = new URL(url);
    const protocol = parsed.protocol;
    const hostname = parsed.hostname;

    // Allow wss:// for any hostname
    if (protocol === 'wss:') {
      return { valid: true };
    }

    // Allow ws:// only for localhost, 127.0.0.1, or [::1]
    if (protocol === 'ws:') {
      // URL.hostname includes brackets for IPv6, so check for '[::1]' as well
      const isLocalhost =
        hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
      if (isLocalhost) {
        return { valid: true };
      }
      return {
        valid: false,
        message: `relayUrl must use wss:// (the relay token is sent as the first message and would travel in clear over ws://); ws:// is only accepted for localhost. Got: ${url}`,
      };
    }

    // Reject all other protocols
    return {
      valid: false,
      message: `relayUrl must use wss:// (the relay token is sent as the first message and would travel in clear over ws://); ws:// is only accepted for localhost. Got: ${url}`,
    };
  } catch {
    // Invalid URL
    return {
      valid: false,
      message: `relayUrl must use wss:// (the relay token is sent as the first message and would travel in clear over ws://); ws:// is only accepted for localhost. Got: ${url}`,
    };
  }
}

export const RelayConfigSchema = z.object({
  relayUrl: z
    .string()
    .url()
    .superRefine((url, ctx) => {
      const result = validateRelayUrl(url);
      if (!result.valid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: result.message!,
        });
      }
    }),
  /** Token is resolved from env/secrets after this schema validates; may be undefined during parsing. */
  token: z.string().min(1).optional(),
  plugins: z.array(PluginConfigSchema).default([]),
}).strict();

const TOP_LEVEL_KEYS = ['relayUrl', 'token', 'plugins'];
const PLUGIN_KEYS = ['module', 'subscriptions'];
const SUBSCRIPTION_KEYS = ['eventType', 'payloadMatch', 'queueEvent'];

function unknownKeysOf(value: unknown, known: readonly string[], where: string): string[] {
  if (!isRecord(value)) {
    return [];
  }
  return Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key) => {
      const suggestion = nearestEventNames(key, [...known])[0];
      return `${where}: unknown key '${key}'${suggestion === undefined ? ` (valid keys: ${known.join(', ')})` : ` (did you mean '${suggestion}'?)`}`;
    });
}

/**
 * The keys of a parsed relay.yml that nothing reads. A typo such as `eventTypes` would otherwise be dropped and leave a
 * subscription that matches EVERY event. Works on the raw YAML value; a value of the wrong shape is the schema's to report.
 */
export function findUnknownRelayKeys(raw: unknown): string[] {
  const found = unknownKeysOf(raw, TOP_LEVEL_KEYS, 'top level of the file');
  if (!isRecord(raw) || !Array.isArray(raw['plugins'])) {
    return found;
  }
  raw['plugins'].forEach((plugin: unknown, pluginIndex) => {
    found.push(...unknownKeysOf(plugin, PLUGIN_KEYS, `plugins[${pluginIndex}]`));
    if (isRecord(plugin) && Array.isArray(plugin['subscriptions'])) {
      plugin['subscriptions'].forEach((subscription: unknown, index) => {
        found.push(...unknownKeysOf(subscription, SUBSCRIPTION_KEYS, `plugins[${pluginIndex}].subscriptions[${index}]`));
      });
    }
  });
  return found;
}

export type RelayConfig = Omit<z.infer<typeof RelayConfigSchema>, 'token'> & {
  /** Always present after loadRelayConfig succeeds; resolved from env/secrets or relay.yml. */
  token: string;
  /** Indicates where the token came from. */
  tokenSource?: 'env' | 'secrets' | 'relay.yml';
};
export type PluginConfig = z.infer<typeof PluginConfigSchema>;
export type SubscriptionConfig = z.infer<typeof SubscriptionConfigSchema>;

/**
 * Re-read every time, same "no caching, no file-watcher" philosophy ConfigLoader.ts uses for subscribers.yml.
 * Resolves the relay token from env/secrets and returns the config with tokenSource set.
 */
export function loadRelayConfig(configDir: string): (RelayConfig & { tokenSource: 'env' | 'secrets' | 'relay.yml' }) | null {
  const filePath = join(configDir, 'relay.yml');
  if (!existsSync(filePath)) {
    return null;
  }

  let raw: unknown;
  try {
    raw = yamlLoad(readFileSync(filePath, 'utf-8'));
  } catch (err) {
    throw new Error(
      `[queue-relay-client] Failed to parse YAML at ${filePath}: ${getErrorMessage(err)}\n` +
      `Fix the YAML syntax and retry.`
    );
  }

  const unknownKeys = findUnknownRelayKeys(raw);
  if (unknownKeys.length > 0) {
    throw new Error(
      `[queue-relay-client] Invalid relay.yml at ${filePath}:\n${unknownKeys.map((line) => `  - ${line}`).join('\n')}\n` +
      `Fix or remove the key(s): they would be ignored, and a misspelled filter widens the subscription (valid subscription keys: ${SUBSCRIPTION_KEYS.join(', ')}).`
    );
  }

  const result = RelayConfigSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(
      `[queue-relay-client] Invalid relay.yml at ${filePath}:\n${result.error.toString()}\n` +
      `Expected { relayUrl, plugins: [{ module, subscriptions: [{ eventType?, payloadMatch?, queueEvent? }] }] }; ` +
      `token is resolved from environment or _secrets_/.env.local, not from relay.yml (see docs).`
    );
  }

  // Resolve token from env/secrets
  const tokenResolution = resolveRelayToken({
    configDir,
    relayYmlToken: result.data.token,
  });

  const config: RelayConfig & { tokenSource: 'env' | 'secrets' | 'relay.yml' } = {
    ...result.data,
    token: tokenResolution.token,
    tokenSource: tokenResolution.source,
  };

  return config;
}
