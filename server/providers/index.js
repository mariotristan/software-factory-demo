// Chooses the model provider. Add a provider by adding one entry to PROVIDER_TYPES and one file next to this one;
// it must pass the shared contract suite in server/test/provider-contract.js.
import { ProviderConfigError } from './common.js';
import { loopbackFetch, refusedHosted } from './local-only.js';
import { createBedrockProvider, credentialsFromEnv, AUTH_MODES, REGION, MODEL_ID, BEDROCK_CAPABILITIES } from './bedrock.js';
import { createOllamaProvider, ollamaBase, OLLAMA_CAPABILITIES, NUM_CTX_RANGE } from './ollama.js';
import { createAnthropicProvider, ANTHROPIC_MODEL, ANTHROPIC_CAPABILITIES } from './anthropic.js';
import { createAzureOpenAiProvider, AZURE_OPENAI_CAPABILITIES, AUTH_SCHEMES } from './azure-openai.js';
import { createOpenAiCompatibleProvider, OPENAI_COMPATIBLE_CAPABILITIES, TOKEN_LIMIT_PARAMS } from './openai-compatible.js';

export const PROVIDER_TYPES = {
  anthropic: {
    defaultKeyEnv: 'ANTHROPIC_API_KEY',
    defaultModel: ANTHROPIC_MODEL,
    capabilities: ANTHROPIC_CAPABILITIES,
    settings: [],
    create: ({ apiKey, fetchFn }) => createAnthropicProvider({ apiKey, fetchFn }),
  },
  'openai-compatible': {
    defaultKeyEnv: 'OPENAI_API_KEY',
    capabilities: OPENAI_COMPATIBLE_CAPABILITIES,
    settings: ['baseUrl', 'model', 'tokenLimitParam'],
    required: ['baseUrl', 'model'],
    create: ({ apiKey, fetchFn, config }) => createOpenAiCompatibleProvider({ apiKey, fetchFn, baseUrl: config.baseUrl, model: config.model, tokenLimitParam: config.tokenLimitParam }),
  },
  'azure-openai': {
    defaultKeyEnv: 'AZURE_OPENAI_API_KEY',
    capabilities: AZURE_OPENAI_CAPABILITIES,
    settings: ['endpoint', 'deployment', 'apiVersion', 'auth', 'tokenLimitParam'],
    required: ['endpoint', 'deployment', 'apiVersion'],
    create: ({ apiKey, fetchFn, config: c }) => createAzureOpenAiProvider({ apiKey, fetchFn, endpoint: c.endpoint, deployment: c.deployment, apiVersion: c.apiVersion, auth: c.auth, tokenLimitParam: c.tokenLimitParam }),
  },
  // Runs on this computer: no key, and the address comes from OLLAMA_HOST (loopback only), never from the config file.
  ollama: {
    readsOwnEnv: true,
    apiKeyEnvNote: 'it runs on this computer and needs no key',
    keyEnvLabel: () => null,
    capabilities: OLLAMA_CAPABILITIES,
    settings: ['model', 'numCtx'],
    required: ['model'],
    create: ({ fetchFn, config: c, env }) => createOllamaProvider({ base: ollamaBase(env), model: c.model, numCtx: c.numCtx, fetchFn }),
  },
  // Amazon Bedrock (Converse API). Credentials are the standard AWS variables, read here rather than through apiKeyEnv.
  bedrock: {
    readsOwnEnv: true,
    apiKeyEnvNote: 'Bedrock reads the standard AWS variables (AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or AWS_BEARER_TOKEN_BEDROCK with auth "api-key")',
    keyEnvLabel: (cfg) => (cfg.auth === 'api-key' ? 'AWS_BEARER_TOKEN_BEDROCK' : 'AWS_ACCESS_KEY_ID'),
    capabilities: BEDROCK_CAPABILITIES,
    settings: ['region', 'model', 'auth'],
    required: ['region', 'model'],
    create: ({ fetchFn, config: c, env }) => createBedrockProvider({ region: c.region, model: c.model, credentials: credentialsFromEnv(c.auth, env), fetchFn }),
  },
};

export const DEFAULT_PROVIDER = Object.freeze({ type: 'anthropic' });

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const COMMON_KEYS = ['type', 'apiKeyEnv'];
// Names people use for a credential. A value under one of these is refused, with a message that does not repeat it.
const CREDENTIAL_KEY = /key|token|secret|password/i;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

// The key is sent to this address, so it must be https (plain http only to this computer), carry no credentials of its
// own, and have no query or fragment. Messages never repeat the value.
function validateBaseUrl(value, name = 'baseUrl') {
  let url;
  try { url = new URL(value); } catch { url = null; }
  if (typeof value !== 'string' || !url) throw new Error(`provider.${name} must be a web address such as https://api.openai.com/v1.`);
  if (url.username || url.password) throw new Error(`provider.${name} must not contain a user name or password. Credentials are read only from environment variables.`);
  if (url.search || url.hash) throw new Error(`provider.${name} must not contain a query or fragment.`);
  const local = url.protocol === 'http:' && LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error(`provider.${name} must start with https:// (http:// is accepted only for localhost, 127.0.0.1 or [::1]), so the key is never sent unencrypted.`);
  return value.replace(/\/+$/, '');
}

// Checks the `provider` block of factory.config.json and returns it (the default when absent). Throws a clear message on
// anything wrong. The message never repeats a value, so a key pasted into the file is not echoed anywhere.
export function validateProviderConfig(cfg) {
  if (cfg === undefined) return { ...DEFAULT_PROVIDER };
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('provider must be an object such as {"type":"anthropic"}.');
  const def = typeof cfg.type === 'string' && Object.hasOwn(PROVIDER_TYPES, cfg.type) ? PROVIDER_TYPES[cfg.type] : null;
  const known = [...(def?.readsOwnEnv ? ['type'] : COMMON_KEYS), ...(def?.settings ?? [])];
  for (const k of Object.keys(cfg)) {
    if (known.includes(k)) continue;
    if (def?.readsOwnEnv && k === 'apiKeyEnv') throw new Error(`provider.apiKeyEnv is not used by type "${cfg.type}": ${def.apiKeyEnvNote}.`);
    if (CREDENTIAL_KEY.test(k)) throw new Error(`provider.${k} is not accepted here. Credentials are read only from environment variables: set apiKeyEnv to the name of the variable that holds the key.`);
    throw new Error(`provider.${k} is not a known setting. Known settings: ${known.join(', ')}.`);
  }
  if (!def) throw new Error(`provider.type must be one of: ${Object.keys(PROVIDER_TYPES).join(', ')}.`);
  const out = { type: cfg.type };
  if (cfg.apiKeyEnv !== undefined) {
    if (typeof cfg.apiKeyEnv !== 'string' || !ENV_NAME.test(cfg.apiKeyEnv)) throw new Error('provider.apiKeyEnv must be the name of an environment variable, such as ANTHROPIC_API_KEY (capital letters, digits and underscores), not the key itself.');
    out.apiKeyEnv = cfg.apiKeyEnv;
  }
  for (const k of def.required ?? []) if (cfg[k] === undefined) throw new Error(`provider.${k} is required for type "${cfg.type}".`);
  if (cfg.baseUrl !== undefined) out.baseUrl = validateBaseUrl(cfg.baseUrl);
  if (cfg.endpoint !== undefined) out.endpoint = validateBaseUrl(cfg.endpoint, 'endpoint');
  if (cfg.deployment !== undefined) {
    if (typeof cfg.deployment !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(cfg.deployment)) throw new Error('provider.deployment must be the name of your Azure deployment (letters, digits, dot, dash and underscore).');
    out.deployment = cfg.deployment;
  }
  if (cfg.apiVersion !== undefined) {
    if (typeof cfg.apiVersion !== 'string' || !/^\d{4}-\d{2}-\d{2}(-preview)?$/.test(cfg.apiVersion)) throw new Error('provider.apiVersion must look like 2024-10-21 or 2025-01-01-preview.');
    out.apiVersion = cfg.apiVersion;
  }
  if (cfg.auth !== undefined) {
    const modes = cfg.type === 'bedrock' ? AUTH_MODES : AUTH_SCHEMES;
    if (!modes.includes(cfg.auth)) throw new Error(`provider.auth must be one of: ${modes.join(', ')}.`);
    out.auth = cfg.auth;
  }
  if (cfg.model !== undefined) {
    if (typeof cfg.model !== 'string' || !cfg.model.trim() || /\s/.test(cfg.model) || (cfg.type === 'bedrock' && !MODEL_ID.test(cfg.model))) throw new Error('provider.model must be a model name such as "gpt-4o-mini" or "qwen2.5-coder:7b", with no spaces.');
    out.model = cfg.model;
  }
  if (cfg.region !== undefined) {
    if (typeof cfg.region !== 'string' || !REGION.test(cfg.region)) throw new Error('provider.region must be an AWS region such as us-east-1 or eu-central-1.');
    out.region = cfg.region;
  }
  if (cfg.numCtx !== undefined) {
    if (!Number.isInteger(cfg.numCtx) || cfg.numCtx < NUM_CTX_RANGE[0] || cfg.numCtx > NUM_CTX_RANGE[1]) throw new Error(`provider.numCtx must be a whole number from ${NUM_CTX_RANGE[0]} to ${NUM_CTX_RANGE[1]}.`);
    out.numCtx = cfg.numCtx;
  }
  if (cfg.tokenLimitParam !== undefined) {
    if (!TOKEN_LIMIT_PARAMS.includes(cfg.tokenLimitParam)) throw new Error(`provider.tokenLimitParam must be one of: ${TOKEN_LIMIT_PARAMS.join(', ')}.`);
    out.tokenLimitParam = cfg.tokenLimitParam;
  }
  return out;
}

const keyEnvOf = (config) => (PROVIDER_TYPES[config.type].readsOwnEnv ? PROVIDER_TYPES[config.type].keyEnvLabel(config) : config.apiKeyEnv ?? PROVIDER_TYPES[config.type].defaultKeyEnv);

// Builds the provider, or throws a ProviderConfigError that names the environment variable that is not set.
// With `localOnly`, a provider that is not local is refused before any key is read, and every request it makes must go to
// this computer. There is no fallback: a refused or failing local provider is an error, never a hosted call.
export function createProvider(config, env = process.env, fetchFn = fetch, { localOnly = false } = {}) {
  const cfg = validateProviderConfig(config);
  if (localOnly) {
    if (!PROVIDER_TYPES[cfg.type].capabilities.local) throw refusedHosted();
    return PROVIDER_TYPES[cfg.type].create({ fetchFn: loopbackFetch(fetchFn), config: cfg, env: { OLLAMA_HOST: env.OLLAMA_HOST } });
  }
  if (PROVIDER_TYPES[cfg.type].readsOwnEnv) return PROVIDER_TYPES[cfg.type].create({ fetchFn, config: cfg, env });
  const keyEnv = keyEnvOf(cfg);
  const apiKey = env[keyEnv];
  if (!apiKey) throw new ProviderConfigError(`Live mode needs the environment variable ${keyEnv} (provider "${cfg.type}").`, { missingEnv: keyEnv });
  return PROVIDER_TYPES[cfg.type].create({ apiKey, fetchFn, config: cfg });
}

// What /api/status and the start-up message may say about the provider. Only the name of the key variable, never a value.
export function describeProvider(config, env = process.env, { localOnly = false } = {}) {
  const cfg = validateProviderConfig(config);
  const def = PROVIDER_TYPES[cfg.type];
  if (localOnly && !def.capabilities.local) return { type: cfg.type, model: cfg.model ?? cfg.deployment ?? def.defaultModel, capabilities: { ...def.capabilities }, ready: false, keyEnv: keyEnvOf(cfg), problem: refusedHosted().message };
  const keyEnv = keyEnvOf(cfg);
  const info = { type: cfg.type, model: cfg.model ?? cfg.deployment ?? def.defaultModel, capabilities: { ...def.capabilities }, ready: Boolean(env[keyEnv]), keyEnv };
  if (!def.readsOwnEnv) return info;
  // No key to look for: it is ready when the address in OLLAMA_HOST is acceptable, and `problem` says what is wrong if not.
  try { def.create({ config: cfg, env }); return { ...info, ready: true }; } catch (err) {
    if (!(err instanceof ProviderConfigError)) throw err;
    return { ...info, ready: false, problem: err.message };
  }
}
