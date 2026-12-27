// Chooses the model provider. Add a provider by adding one entry to PROVIDER_TYPES and one file next to this one;
// it must pass the shared contract suite in server/test/provider-contract.js.
import { ProviderConfigError } from './common.js';
import { createAnthropicProvider, ANTHROPIC_MODEL, ANTHROPIC_CAPABILITIES } from './anthropic.js';

export const PROVIDER_TYPES = {
  anthropic: {
    defaultKeyEnv: 'ANTHROPIC_API_KEY',
    defaultModel: ANTHROPIC_MODEL,
    capabilities: ANTHROPIC_CAPABILITIES,
    create: ({ apiKey, fetchFn }) => createAnthropicProvider({ apiKey, fetchFn }),
  },
};

export const DEFAULT_PROVIDER = Object.freeze({ type: 'anthropic' });

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const KNOWN_KEYS = ['type', 'apiKeyEnv'];
// Names people use for a credential. A value under one of these is refused, with a message that does not repeat it.
const CREDENTIAL_KEY = /key|token|secret|password/i;

// Checks the `provider` block of factory.config.json and returns it (the default when absent). Throws a clear message on
// anything wrong. The message never repeats a value, so a key pasted into the file is not echoed anywhere.
export function validateProviderConfig(cfg) {
  if (cfg === undefined) return { ...DEFAULT_PROVIDER };
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('provider must be an object such as {"type":"anthropic"}.');
  for (const k of Object.keys(cfg)) {
    if (KNOWN_KEYS.includes(k)) continue;
    if (CREDENTIAL_KEY.test(k)) throw new Error(`provider.${k} is not accepted here. Credentials are read only from environment variables: set apiKeyEnv to the name of the variable that holds the key.`);
    throw new Error(`provider.${k} is not a known setting. Known settings: ${KNOWN_KEYS.join(', ')}.`);
  }
  if (typeof cfg.type !== 'string' || !(cfg.type in PROVIDER_TYPES)) throw new Error(`provider.type must be one of: ${Object.keys(PROVIDER_TYPES).join(', ')}.`);
  const out = { type: cfg.type };
  if (cfg.apiKeyEnv !== undefined) {
    if (typeof cfg.apiKeyEnv !== 'string' || !ENV_NAME.test(cfg.apiKeyEnv)) throw new Error('provider.apiKeyEnv must be the name of an environment variable, such as ANTHROPIC_API_KEY (capital letters, digits and underscores), not the key itself.');
    out.apiKeyEnv = cfg.apiKeyEnv;
  }
  return out;
}

const keyEnvOf = (config) => config.apiKeyEnv ?? PROVIDER_TYPES[config.type].defaultKeyEnv;

// Builds the provider, or throws a ProviderConfigError that names the environment variable that is not set.
export function createProvider(config, env = process.env, fetchFn = fetch) {
  const cfg = validateProviderConfig(config);
  const keyEnv = keyEnvOf(cfg);
  const apiKey = env[keyEnv];
  if (!apiKey) throw new ProviderConfigError(`Live mode needs the environment variable ${keyEnv} (provider "${cfg.type}").`, { missingEnv: keyEnv });
  return PROVIDER_TYPES[cfg.type].create({ apiKey, fetchFn });
}

// What /api/status and the start-up message may say about the provider. Only the name of the key variable, never a value.
export function describeProvider(config, env = process.env) {
  const cfg = validateProviderConfig(config);
  const def = PROVIDER_TYPES[cfg.type];
  const keyEnv = keyEnvOf(cfg);
  return { type: cfg.type, model: def.defaultModel, capabilities: { ...def.capabilities }, ready: Boolean(env[keyEnv]), keyEnv };
}
