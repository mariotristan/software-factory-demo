import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProvider, validateProviderConfig, describeProvider, DEFAULT_PROVIDER, PROVIDER_TYPES } from '../providers/index.js';
import { ProviderConfigError } from '../providers/common.js';
import { createAnthropicProvider } from '../providers/anthropic.js';
import { runProviderContract } from './provider-contract.js';

runProviderContract({
  name: 'anthropic',
  create: ({ baseUrl, apiKey }) => createAnthropicProvider({ apiKey, baseUrl }),
  reply: ({ text, usage }) => ({ content: [{ type: 'text', text }], ...(usage ? { usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens } } : {}) }),
  readRequest: (e) => ({ model: e.body.model, maxTokens: e.body.max_tokens, temperature: e.body.temperature, system: e.body.system, user: e.body.messages[0].content }),
});

test('the default provider is Anthropic, read from ANTHROPIC_API_KEY', () => {
  assert.deepEqual(DEFAULT_PROVIDER, { type: 'anthropic' });
  assert.deepEqual(validateProviderConfig(undefined), { type: 'anthropic' });
  const p = createProvider(DEFAULT_PROVIDER, { ANTHROPIC_API_KEY: 'k' });
  assert.equal(p.id, 'anthropic');
  assert.deepEqual(p.capabilities, { replyFormat: 'json', jsonMode: false, local: false });
});

test('createProvider names the missing environment variable', () => {
  assert.throws(() => createProvider(DEFAULT_PROVIDER, {}), (err) => {
    assert.ok(err instanceof ProviderConfigError);
    assert.equal(err.missingEnv, 'ANTHROPIC_API_KEY');
    assert.match(err.message, /ANTHROPIC_API_KEY/);
    return true;
  });
  assert.throws(() => createProvider({ type: 'anthropic', apiKeyEnv: 'MY_TEAM_KEY' }, { ANTHROPIC_API_KEY: 'k' }), /MY_TEAM_KEY/);
  assert.equal(createProvider({ type: 'anthropic', apiKeyEnv: 'MY_TEAM_KEY' }, { MY_TEAM_KEY: 'k' }).id, 'anthropic');
  assert.throws(() => createProvider(DEFAULT_PROVIDER, { ANTHROPIC_API_KEY: '' }), /ANTHROPIC_API_KEY/, 'an empty value counts as missing');
});

test('validateProviderConfig accepts the known shape and rejects the rest with clear messages', () => {
  assert.deepEqual(validateProviderConfig({ type: 'anthropic', apiKeyEnv: 'MY_KEY' }), { type: 'anthropic', apiKeyEnv: 'MY_KEY' });
  assert.throws(() => validateProviderConfig('anthropic'), /provider must be an object/);
  assert.throws(() => validateProviderConfig([]), /provider must be an object/);
  assert.throws(() => validateProviderConfig({}), /provider\.type/);
  assert.throws(() => validateProviderConfig({ type: 'nope' }), /provider\.type must be one of: anthropic/);
  assert.throws(() => validateProviderConfig({ type: 'anthropic', extra: 1 }), /provider\.extra is not a known setting/);
  assert.throws(() => validateProviderConfig({ type: 'anthropic', baseUrl: 'http://evil.test' }), /provider\.baseUrl is not a known setting/);
  assert.throws(() => validateProviderConfig({ type: 'anthropic', apiKeyEnv: 'lowercase-name' }), /provider\.apiKeyEnv must be the name of an environment variable/);
});

test('a key pasted into the config is refused and never echoed', () => {
  const pasted = 'sk-ant-api03-ABCDEFGHIJKLMNOP';
  for (const cfg of [{ type: 'anthropic', apiKey: pasted }, { type: 'anthropic', key: pasted }, { type: 'anthropic', apiKeyEnv: pasted }, { type: pasted }]) {
    assert.throws(() => validateProviderConfig(cfg), (err) => {
      assert.ok(!err.message.includes(pasted), 'the message must not repeat the value');
      return true;
    });
  }
  assert.throws(() => validateProviderConfig({ type: 'anthropic', apiKey: pasted }), /environment variable/);
});

test('describeProvider reports type, model, capabilities and readiness, never a credential', () => {
  const ready = describeProvider(DEFAULT_PROVIDER, { ANTHROPIC_API_KEY: 'sk-secret-value' });
  assert.deepEqual(ready, { type: 'anthropic', model: 'claude-sonnet-5-5', capabilities: { replyFormat: 'json', jsonMode: false, local: false }, ready: true, keyEnv: 'ANTHROPIC_API_KEY' });
  assert.ok(!JSON.stringify(ready).includes('sk-secret-value'));
  assert.equal(describeProvider(DEFAULT_PROVIDER, {}).ready, false);
});

test('every registered provider type has what the contract needs', () => {
  for (const [type, def] of Object.entries(PROVIDER_TYPES)) {
    assert.equal(typeof def.defaultKeyEnv, 'string', type);
    assert.equal(typeof def.create, 'function', type);
    assert.ok(['json', 'blocks'].includes(def.capabilities.replyFormat), type);
  }
});
