import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProvider, validateProviderConfig, describeProvider, DEFAULT_PROVIDER, PROVIDER_TYPES } from '../providers/index.js';
import { ProviderConfigError } from '../providers/common.js';
import { createAnthropicProvider } from '../providers/anthropic.js';
import { createAzureOpenAiProvider } from '../providers/azure-openai.js';
import { createOpenAiCompatibleProvider } from '../providers/openai-compatible.js';
import { runProviderContract } from './provider-contract.js';

runProviderContract({
  name: 'anthropic',
  create: ({ baseUrl, apiKey }) => createAnthropicProvider({ apiKey, baseUrl }),
  reply: ({ text, usage }) => ({ content: [{ type: 'text', text }], ...(usage ? { usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens } } : {}) }),
  readRequest: (e) => ({ model: e.body.model, maxTokens: e.body.max_tokens, temperature: e.body.temperature, system: e.body.system, user: e.body.messages[0].content }),
});

const oaiReply = ({ text, usage }) => ({ choices: [{ message: { role: 'assistant', content: text } }], ...(usage ? { usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens } } : {}) });
const oaiRead = (param) => (e) => ({ model: e.body.model, maxTokens: e.body[param], temperature: e.body.temperature, system: e.body.messages[0].content, user: e.body.messages[1].content });

runProviderContract({
  name: 'openai-compatible',
  create: ({ baseUrl, apiKey }) => createOpenAiCompatibleProvider({ apiKey, baseUrl: `${baseUrl}/v1/`, model: 'my-model' }),
  reply: oaiReply,
  readRequest: oaiRead('max_tokens'),
});

runProviderContract({
  name: 'openai-compatible (max_completion_tokens)',
  create: ({ baseUrl, apiKey }) => createOpenAiCompatibleProvider({ apiKey, baseUrl, model: 'my-model', tokenLimitParam: 'max_completion_tokens' }),
  reply: oaiReply,
  readRequest: oaiRead('max_completion_tokens'),
});

runProviderContract({
  name: 'azure-openai',
  create: ({ baseUrl, apiKey }) => createAzureOpenAiProvider({ apiKey, endpoint: baseUrl, deployment: 'my-deploy', apiVersion: '2024-10-21' }),
  reply: oaiReply,
  readRequest: oaiRead('max_tokens'),
});

runProviderContract({
  name: 'azure-openai (bearer token, max_completion_tokens)',
  create: ({ baseUrl, apiKey }) => createAzureOpenAiProvider({ apiKey, endpoint: baseUrl, deployment: 'my-deploy', apiVersion: '2024-10-21', auth: 'bearer', tokenLimitParam: 'max_completion_tokens' }),
  reply: oaiReply,
  readRequest: oaiRead('max_completion_tokens'),
});

test('azure-openai: the address holds the deployment and API version, and the key goes in the api-key header', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => oaiReply({ text: 'hi' }) }; };
  const make = (extra) => createAzureOpenAiProvider({ apiKey: 'k-1', endpoint: 'https://res.openai.azure.com/', deployment: 'gpt4o', apiVersion: '2024-10-21', fetchFn, ...extra });
  const p = make();
  assert.equal(await p.complete('s', 'u'), 'hi');
  assert.equal(calls[0].url, 'https://res.openai.azure.com/openai/deployments/gpt4o/chat/completions?api-version=2024-10-21');
  assert.equal(calls[0].init.headers['api-key'], 'k-1');
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(p.id, 'azure-openai');
  assert.equal(p.defaultModel, 'gpt4o');
  await make({ auth: 'bearer' }).complete('s', 'u');
  assert.equal(calls[1].init.headers.authorization, 'Bearer k-1');
  assert.equal(calls[1].init.headers['api-key'], undefined);
});

const AZ = { type: 'azure-openai', endpoint: 'https://res.openai.azure.com', deployment: 'gpt4o', apiVersion: '2024-10-21' };

test('azure-openai config: needs endpoint, deployment and API version, reads AZURE_OPENAI_API_KEY, reports the deployment', () => {
  assert.deepEqual(validateProviderConfig({ ...AZ, endpoint: 'https://res.openai.azure.com/', auth: 'bearer', apiKeyEnv: 'AZ_TOKEN', tokenLimitParam: 'max_completion_tokens' }),
    { type: 'azure-openai', apiKeyEnv: 'AZ_TOKEN', endpoint: 'https://res.openai.azure.com', deployment: 'gpt4o', apiVersion: '2024-10-21', auth: 'bearer', tokenLimitParam: 'max_completion_tokens' });
  for (const k of ['endpoint', 'deployment', 'apiVersion']) {
    const { [k]: _omit, ...rest } = AZ;
    assert.throws(() => validateProviderConfig(rest), new RegExp(`provider\\.${k} is required`));
  }
  for (const bad of ['a/b', 'a b', '', 'x?y=1', '../x', 7]) assert.throws(() => validateProviderConfig({ ...AZ, deployment: bad }), /provider\.deployment must be/);
  for (const bad of ['v1', '2024-10', '2024-10-21; drop', 7]) assert.throws(() => validateProviderConfig({ ...AZ, apiVersion: bad }), /provider\.apiVersion must look like/);
  assert.throws(() => validateProviderConfig({ ...AZ, auth: 'basic' }), /provider\.auth must be one of: api-key, bearer/);
  assert.throws(() => validateProviderConfig({ ...AZ, endpoint: 'http://res.openai.azure.com' }), /^Error: provider\.endpoint must start with https/);
  assert.throws(() => validateProviderConfig({ ...AZ, endpoint: 'https://u:SECRET@res.openai.azure.com' }), (e) => /provider\.endpoint/.test(e.message) && !e.message.includes('SECRET'));
  assert.throws(() => validateProviderConfig({ ...AZ, model: 'm' }), /provider\.model is not a known setting/);
  assert.throws(() => validateProviderConfig({ ...OAI, deployment: 'd' }), /provider\.deployment is not a known setting/);
  assert.throws(() => createProvider(AZ, {}), (err) => err instanceof ProviderConfigError && err.missingEnv === 'AZURE_OPENAI_API_KEY');
  assert.equal(createProvider(AZ, { AZURE_OPENAI_API_KEY: 'k' }).id, 'azure-openai');
  assert.deepEqual(describeProvider(AZ, { AZURE_OPENAI_API_KEY: 'sk-secret-value' }),
    { type: 'azure-openai', model: 'gpt4o', capabilities: { replyFormat: 'json', jsonMode: false, local: false }, ready: true, keyEnv: 'AZURE_OPENAI_API_KEY' });
});

test('openai-compatible: sends to /chat/completions with a bearer key and refuses redirects', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => oaiReply({ text: 'hi' }) }; };
  const p = createOpenAiCompatibleProvider({ apiKey: 'k-123', baseUrl: 'https://gw.example.test/v1/', model: 'm', fetchFn });
  assert.equal(await p.complete('s', 'u'), 'hi');
  assert.equal(calls[0].url, 'https://gw.example.test/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer k-123');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(p.id, 'openai-compatible');
  assert.equal(p.defaultModel, 'm');
});

test('openai-compatible: accepts a reply made of text parts, rejects one with no text', async () => {
  const reply = (content) => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  const make = (content) => createOpenAiCompatibleProvider({ apiKey: 'k', baseUrl: 'https://x.test', model: 'm', fetchFn: reply(content) });
  assert.equal(await make([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]).complete('s', 'u'), 'ab');
  for (const bad of [null, undefined, 42]) await assert.rejects(make(bad).complete('s', 'u'), /unreadable reply/);
  const noChoices = createOpenAiCompatibleProvider({ apiKey: 'k', baseUrl: 'https://x.test', model: 'm', fetchFn: async () => ({ ok: true, json: async () => ({}) }) });
  await assert.rejects(noChoices.complete('s', 'u'), /unreadable reply/);
});

const OAI = { type: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' };

test('openai-compatible config: needs baseUrl and model, reads OPENAI_API_KEY, and reports the configured model', () => {
  assert.deepEqual(validateProviderConfig({ ...OAI, baseUrl: 'https://api.openai.com/v1/', apiKeyEnv: 'GATEWAY_KEY', tokenLimitParam: 'max_completion_tokens' }),
    { type: 'openai-compatible', apiKeyEnv: 'GATEWAY_KEY', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', tokenLimitParam: 'max_completion_tokens' });
  assert.throws(() => validateProviderConfig({ type: 'openai-compatible', model: 'm' }), /provider\.baseUrl is required/);
  assert.throws(() => validateProviderConfig({ type: 'openai-compatible', baseUrl: OAI.baseUrl }), /provider\.model is required/);
  assert.throws(() => validateProviderConfig({ ...OAI, model: 'two words' }), /provider\.model must be a model name/);
  assert.throws(() => validateProviderConfig({ ...OAI, model: 7 }), /provider\.model must be a model name/);
  assert.throws(() => validateProviderConfig({ ...OAI, tokenLimitParam: 'nope' }), /provider\.tokenLimitParam must be one of/);
  assert.throws(() => validateProviderConfig({ ...OAI, extra: 1 }), /provider\.extra is not a known setting/);
  assert.throws(() => createProvider(OAI, {}), (err) => err instanceof ProviderConfigError && err.missingEnv === 'OPENAI_API_KEY');
  assert.equal(createProvider(OAI, { OPENAI_API_KEY: 'k' }).defaultModel, 'gpt-4o-mini');
  assert.deepEqual(describeProvider(OAI, { OPENAI_API_KEY: 'sk-secret-value' }),
    { type: 'openai-compatible', model: 'gpt-4o-mini', capabilities: { replyFormat: 'json', jsonMode: false, local: false }, ready: true, keyEnv: 'OPENAI_API_KEY' });
  assert.throws(() => validateProviderConfig({ type: 'anthropic', model: 'm' }), /provider\.model is not a known setting/);
});

test('openai-compatible config: the base URL is https, or http to this computer only, with no credentials in it', () => {
  for (const ok of ['https://gw.example.test/v1', 'http://localhost:11434/v1', 'http://127.0.0.1:8080/v1', 'http://[::1]:8080/v1']) {
    assert.equal(validateProviderConfig({ ...OAI, baseUrl: ok }).baseUrl, ok);
  }
  for (const bad of ['http://gw.example.test/v1', 'ftp://gw.example.test', 'gw.example.test/v1', 'https://user:pass-SECRET@gw.example.test/v1', 'https://gw.example.test/v1?api-key=SECRET', 'https://gw.example.test/v1#SECRET', 42]) {
    assert.throws(() => validateProviderConfig({ ...OAI, baseUrl: bad }), (err) => {
      assert.match(err.message, /^provider\.baseUrl /);
      assert.ok(!err.message.includes('SECRET') && !err.message.includes(String(bad)), 'the message must not repeat the value');
      return true;
    });
  }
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
