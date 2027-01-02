import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createProvider, validateProviderConfig, describeProvider, DEFAULT_PROVIDER, PROVIDER_TYPES } from '../providers/index.js';
import { ProviderConfigError } from '../providers/common.js';
import { createAnthropicProvider } from '../providers/anthropic.js';
import { createBedrockProvider, credentialsFromEnv } from '../providers/bedrock.js';
import { signRequest } from '../providers/sigv4.js';
import { createOllamaProvider, ollamaBase } from '../providers/ollama.js';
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

const ollamaReply = ({ text, usage }) => ({ message: { role: 'assistant', content: text }, done: true, ...(usage ? { prompt_eval_count: usage.inputTokens, eval_count: usage.outputTokens } : {}) });
runProviderContract({
  name: 'ollama',
  create: ({ baseUrl }) => createOllamaProvider({ base: baseUrl, model: 'my-local-model' }),
  reply: ollamaReply,
  readRequest: (e) => ({ model: e.body.model, maxTokens: e.body.options.num_predict, temperature: e.body.options.temperature, system: e.body.messages[0].content, user: e.body.messages[1].content }),
});

// A fake Ollama on the loopback address, for the tests that need more than the contract.
async function fakeOllama(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { const e = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null }; seen.push(e); handler(e, res); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}
const json = (status, body) => (e, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

test('ollama: sends the native chat request with an explicit context size and no key', async () => {
  const srv = await fakeOllama(json(200, ollamaReply({ text: 'hi' })));
  try {
    const p = createOllamaProvider({ base: srv.base, model: 'm', numCtx: 4096 });
    await p.complete('plain system prompt', 'u');
    await p.complete('Reply with ONLY a JSON object like {"a":1}', 'u', { maxTokens: 100, temperature: 0 });
    const [a, b] = srv.seen;
    assert.equal(a.url, '/api/chat');
    assert.equal(a.body.stream, false);
    assert.equal(a.body.options.num_ctx, 4096);
    assert.equal(a.body.format, undefined, 'JSON mode only when the prompt demands a JSON object');
    assert.equal(b.body.format, 'json');
    assert.equal(createOllamaProvider({ base: srv.base, model: 'm' }).capabilities.local, true);
    await createOllamaProvider({ base: srv.base, model: 'm' }).complete('s', 'u');
    assert.equal(srv.seen[2].body.options.num_ctx, 8192, 'the default context size is explicit too');
  } finally { await srv.close(); }
});

test('ollama: plain messages for not running, not installed, out of memory and too slow, none repeating the reply', async () => {
  const msg = async (handler, opts = {}) => {
    const srv = await fakeOllama(handler);
    try { return await createOllamaProvider({ base: srv.base, model: 'qwen2.5-coder:7b', ...opts }).complete('s', 'u').then(() => null, (e) => e.message); } finally { await srv.close(); }
  };
  assert.equal(await msg(json(404, { error: 'model "SECRET" not found, try pulling it first' })), 'The model "qwen2.5-coder:7b" is not installed. Run: ollama pull qwen2.5-coder:7b');
  assert.match(await msg(json(500, { error: 'model requires more system memory (9.0 GiB) than is available (4.0 GiB) SECRET' })), /^The model "qwen2\.5-coder:7b" needs more memory than this machine has free\. Try a smaller model\.$/);
  assert.equal(await msg(json(500, { error: 'boom SECRET' })), 'Model API error (HTTP 500)');
  assert.equal(await msg(() => { /* never answers */ }, { timeoutMs: 50 }), 'The local model took too long to answer.');
  const gone = await fakeOllama(() => {});
  const base = gone.base;
  await gone.close();
  await assert.rejects(createOllamaProvider({ base, model: 'm' }).complete('s', 'u'), { message: 'Ollama is not running. Start it with: ollama serve' });
  await assert.rejects(createOllamaProvider({ base, model: 'm' }).listModels(), { message: 'Ollama is not running. Start it with: ollama serve' });
});

test('ollama: lists the installed models from /api/tags', async () => {
  const srv = await fakeOllama(json(200, { models: [{ name: 'qwen2.5-coder:7b' }, { name: 'gemma3:4b' }, { size: 1 }] }));
  try {
    assert.deepEqual(await createOllamaProvider({ base: srv.base, model: 'm' }).listModels(), ['qwen2.5-coder:7b', 'gemma3:4b']);
    assert.equal(srv.seen[0].url, '/api/tags');
  } finally { await srv.close(); }
  const bad = await fakeOllama(json(200, { nope: 1 }));
  try { await assert.rejects(createOllamaProvider({ base: bad.base, model: 'm' }).listModels(), /unreadable reply/); } finally { await bad.close(); }
});

test('OLLAMA_HOST: the default and the loopback forms are accepted', () => {
  assert.equal(ollamaBase({}), 'http://127.0.0.1:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: '127.0.0.1:9999' }), 'http://127.0.0.1:9999');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'localhost:11434' }), 'http://localhost:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'http://localhost:11434/' }), 'http://localhost:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: '[::1]:11434' }), 'http://[::1]:11434');
});

test('OLLAMA_HOST: bad addresses are refused, and the message never repeats them', () => {
  const bad = ['evil.example.test:11434', '10.0.0.5:11434', 'https://127.0.0.1:11434', '127.0.0.1.evil.test:11434', 'user:pw-SECRET@127.0.0.1:11434', '0.0.0.0:11434', 'http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434?x=SECRET', 'ftp://127.0.0.1', '192.168.1.20'];
  for (const host of bad) {
    assert.throws(() => ollamaBase({ OLLAMA_HOST: host }), (err) => {
      assert.ok(err instanceof ProviderConfigError, host);
      assert.match(err.message, /^OLLAMA_HOST must be a local address/);
      assert.ok(!err.message.includes('SECRET') && !err.message.includes(host), 'the message must not repeat the value');
      return true;
    }, host);
  }
});

const OLL = { type: 'ollama', model: 'qwen2.5-coder:7b' };

test('ollama config: needs a model, takes no key, reads OLLAMA_HOST, and says plainly when the address is wrong', () => {
  assert.deepEqual(validateProviderConfig({ ...OLL, numCtx: 16384 }), { type: 'ollama', model: 'qwen2.5-coder:7b', numCtx: 16384 });
  assert.throws(() => validateProviderConfig({ type: 'ollama' }), /provider\.model is required/);
  assert.throws(() => validateProviderConfig({ ...OLL, apiKeyEnv: 'X' }), /provider\.apiKeyEnv is not used.*needs no key/);
  assert.throws(() => validateProviderConfig({ ...OLL, apiKey: 'sk-SECRET' }), (e) => /environment variable/.test(e.message) && !e.message.includes('SECRET'));
  assert.throws(() => validateProviderConfig({ ...OLL, host: 'http://evil.test' }), /provider\.host is not a known setting/);
  assert.throws(() => validateProviderConfig({ ...OLL, baseUrl: 'http://evil.test' }), /provider\.baseUrl is not a known setting/);
  for (const bad of [100, 2047, 131073, 8192.5, '8192']) assert.throws(() => validateProviderConfig({ ...OLL, numCtx: bad }), /provider\.numCtx must be a whole number/);
  const p = createProvider(OLL, {});
  assert.equal(p.id, 'ollama');
  assert.equal(p.defaultModel, 'qwen2.5-coder:7b');
  assert.deepEqual(describeProvider(OLL, {}), { type: 'ollama', model: 'qwen2.5-coder:7b', capabilities: { replyFormat: 'blocks', jsonMode: true, local: true }, ready: true, keyEnv: null });
  const wrong = describeProvider(OLL, { OLLAMA_HOST: 'evil.example.test:1' });
  assert.equal(wrong.ready, false);
  assert.match(wrong.problem, /^OLLAMA_HOST must be a local address/);
  assert.throws(() => createProvider(OLL, { OLLAMA_HOST: 'evil.example.test:1' }), ProviderConfigError);
});

const bedrockReply = ({ text, usage }) => ({ output: { message: { role: 'assistant', content: [{ text }] } }, stopReason: 'end_turn', ...(usage ? { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, totalTokens: usage.inputTokens + usage.outputTokens } } : {}) });
const bedrockRead = (e) => ({ model: decodeURIComponent(e.url.match(/^\/model\/([^/]+)\/converse$/)[1]), maxTokens: e.body.inferenceConfig.maxTokens, temperature: e.body.inferenceConfig.temperature, system: e.body.system[0].text, user: e.body.messages[0].content[0].text });
const SIGV4 = (key) => ({ mode: 'sigv4', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: key });
runProviderContract({
  name: 'bedrock (signed)',
  create: ({ baseUrl, apiKey }) => createBedrockProvider({ region: 'us-east-1', model: 'my.model-v1:0', credentials: SIGV4(apiKey), baseUrl }),
  reply: bedrockReply,
  readRequest: bedrockRead,
});
runProviderContract({
  name: 'bedrock (API key)',
  create: ({ baseUrl, apiKey }) => createBedrockProvider({ region: 'us-east-1', model: 'my.model-v1:0', credentials: { mode: 'api-key', token: apiKey }, baseUrl }),
  reply: bedrockReply,
  readRequest: bedrockRead,
});

test('bedrock: the request is the Converse shape and its signature is the one the signer gives for those exact bytes', async () => {
  const srv = await fakeOllama(json(200, bedrockReply({ text: 'hi' }))); // a plain loopback fake, though not Ollama
  try {
    const when = new Date('2026-12-27T12:00:00Z');
    const p = createBedrockProvider({ region: 'eu-central-1', model: 'anthropic.claude-3-5-haiku-20241022-v1:0', credentials: { ...SIGV4('SECRET-ACCESS-KEY'), sessionToken: 'SESSION-TOKEN' }, baseUrl: srv.base, now: () => when });
    await p.complete('sys', 'usr', { maxTokens: 50, temperature: 0.2 });
    const [seen] = srv.seen;
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/model/anthropic.claude-3-5-haiku-20241022-v1%3A0/converse', 'the model id is one encoded path segment');
    assert.deepEqual(seen.body, { system: [{ text: 'sys' }], messages: [{ role: 'user', content: [{ text: 'usr' }] }], inferenceConfig: { maxTokens: 50, temperature: 0.2 } });
    // Re-sign the same request independently and compare what the server received.
    const want = signRequest({ method: 'POST', url: `${srv.base}${seen.url}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(seen.body), region: 'eu-central-1', service: 'bedrock', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'SECRET-ACCESS-KEY', sessionToken: 'SESSION-TOKEN', now: when }).headers;
    assert.equal(seen.headers.authorization, want.authorization);
    assert.match(seen.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261227\/eu-central-1\/bedrock\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
    assert.equal(seen.headers['x-amz-date'], '20261227T120000Z');
    assert.equal(seen.headers['x-amz-security-token'], 'SESSION-TOKEN');
    assert.ok(!seen.headers.authorization.includes('SECRET-ACCESS-KEY'));
  } finally { await srv.close(); }
});

test('bedrock: an API key goes as a bearer token with no signature', async () => {
  const srv = await fakeOllama(json(200, bedrockReply({ text: 'hi' })));
  try {
    await createBedrockProvider({ region: 'us-east-1', model: 'm', credentials: { mode: 'api-key', token: 'BEDROCK-KEY' }, baseUrl: srv.base }).complete('s', 'u');
    const [{ headers }] = srv.seen;
    assert.equal(headers.authorization, 'Bearer BEDROCK-KEY');
    assert.equal(headers['x-amz-date'], undefined);
  } finally { await srv.close(); }
});

test('bedrock: the real address is built from the region only', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => bedrockReply({ text: 'x' }) }; };
  await createBedrockProvider({ region: 'us-west-2', model: 'amazon.nova-lite-v1:0', credentials: SIGV4('k'), fetchFn }).complete('s', 'u');
  assert.equal(calls[0].url, 'https://bedrock-runtime.us-west-2.amazonaws.com/model/amazon.nova-lite-v1%3A0/converse');
  assert.equal(calls[0].init.redirect, 'error');
});

test('bedrock: the reply text is every text block, and a reply without blocks is unreadable', async () => {
  const make = (data) => createBedrockProvider({ region: 'us-east-1', model: 'm', credentials: SIGV4('k'), fetchFn: async () => ({ ok: true, json: async () => data }) });
  assert.equal(await make({ output: { message: { content: [{ text: 'a' }, { toolUse: {} }, { text: 'b' }] } } }).complete('s', 'u'), 'ab');
  await assert.rejects(make({ output: {} }).complete('s', 'u'), /unreadable reply/);
});

const BR = { type: 'bedrock', region: 'us-east-1', model: 'anthropic.claude-3-5-haiku-20241022-v1:0' };
const AWS_ENV = { AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'SECRET-VALUE' };

test('bedrock config: needs region and model, takes no apiKeyEnv, and checks the region and model id', () => {
  assert.deepEqual(validateProviderConfig({ ...BR, auth: 'api-key' }), { ...BR, auth: 'api-key' });
  assert.throws(() => validateProviderConfig({ type: 'bedrock', model: 'm' }), /provider\.region is required/);
  assert.throws(() => validateProviderConfig({ type: 'bedrock', region: 'us-east-1' }), /provider\.model is required/);
  for (const bad of ['us-east', 'US-EAST-1', 'evil.example.test/x', 'us-east-1.evil.test', 'cn-north-1', 'us-east-1\n', '', 7]) assert.throws(() => validateProviderConfig({ ...BR, region: bad }), /provider\.region must be an AWS region/, String(bad));
  for (const bad of ['a b', 'a/../b?x=1', 'm'.repeat(2049), 'm;rm']) assert.throws(() => validateProviderConfig({ ...BR, model: bad }), /provider\.model must be a model name/);
  assert.equal(validateProviderConfig({ ...BR, model: 'arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-x-v1:0' }).type, 'bedrock');
  assert.throws(() => validateProviderConfig({ ...BR, auth: 'basic' }), /provider\.auth must be one of: sigv4, api-key/);
  assert.throws(() => validateProviderConfig({ ...BR, apiKeyEnv: 'X' }), /provider\.apiKeyEnv is not used.*standard AWS variables/);
  assert.throws(() => validateProviderConfig({ ...BR, secretAccessKey: 'SECRET' }), (e) => /environment variable/.test(e.message) && !e.message.includes('SECRET'));
  assert.throws(() => validateProviderConfig({ ...BR, baseUrl: 'http://evil.test' }), /provider\.baseUrl is not a known setting/);
  assert.throws(() => validateProviderConfig({ ...OAI, region: 'us-east-1' }), /provider\.region is not a known setting/);
});

test('bedrock credentials: from the standard AWS variables, named in the message when missing, never repeated', () => {
  assert.equal(createProvider(BR, AWS_ENV).id, 'bedrock');
  assert.deepEqual(credentialsFromEnv('sigv4', { ...AWS_ENV, AWS_SESSION_TOKEN: 'T' }), { mode: 'sigv4', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'SECRET-VALUE', sessionToken: 'T' });
  assert.throws(() => createProvider(BR, {}), (e) => e instanceof ProviderConfigError && e.missingEnv === 'AWS_ACCESS_KEY_ID' && /AWS_SECRET_ACCESS_KEY/.test(e.message));
  assert.throws(() => createProvider(BR, { AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE' }), (e) => e.missingEnv === 'AWS_SECRET_ACCESS_KEY');
  assert.throws(() => createProvider({ ...BR, auth: 'api-key' }, AWS_ENV), (e) => e.missingEnv === 'AWS_BEARER_TOKEN_BEDROCK');
  assert.equal(createProvider({ ...BR, auth: 'api-key' }, { AWS_BEARER_TOKEN_BEDROCK: 'k' }).id, 'bedrock');
  const ready = describeProvider(BR, AWS_ENV);
  assert.deepEqual(ready, { type: 'bedrock', model: BR.model, capabilities: { replyFormat: 'json', jsonMode: false, local: false }, ready: true, keyEnv: 'AWS_ACCESS_KEY_ID' });
  assert.ok(!JSON.stringify(ready).includes('SECRET-VALUE'));
  const missing = describeProvider(BR, {});
  assert.equal(missing.ready, false);
  assert.match(missing.problem, /AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY/);
  assert.equal(describeProvider({ ...BR, auth: 'api-key' }, {}).keyEnv, 'AWS_BEARER_TOKEN_BEDROCK');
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
    if (!def.readsOwnEnv) assert.equal(typeof def.defaultKeyEnv, 'string', type);
    assert.equal(typeof def.create, 'function', type);
    assert.ok(['json', 'blocks'].includes(def.capabilities.replyFormat), type);
  }
});
