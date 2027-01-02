import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';
import { createProvider, describeProvider, PROVIDER_TYPES } from '../providers/index.js';
import { ProviderConfigError } from '../providers/common.js';
import { isLoopbackUrl, loopbackFetch, localOnlyRequested } from '../providers/local-only.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
const WEB = new URL('../../web', import.meta.url).pathname;
const HOSTED_ENV = { ANTHROPIC_API_KEY: 'sk-ant-fake-local-only-test', OPENAI_API_KEY: 'sk-fake', AZURE_OPENAI_API_KEY: 'az-fake', AWS_ACCESS_KEY_ID: 'AKIAFAKE', AWS_SECRET_ACCESS_KEY: 'fake', FACTORY_GITHUB_TOKEN: 'ghp_fake' };
const OLLAMA = { type: 'ollama', model: 'test-model' };

// A fake fetch that records every URL and answers like Ollama's /api/chat from a script of replies.
function recordingFetch(replies = [], { fail = false } = {}) {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(String(url));
    if (fail) throw new TypeError('connect ECONNREFUSED');
    return { ok: true, status: 200, json: async () => ({ message: { content: replies.shift() ?? '{}' }, prompt_eval_count: 1, eval_count: 1 }) };
  };
  return { urls, fetchFn };
}

const happyReplies = () => [
  '1. add tests',
  // Ollama asks code-writing agents for file blocks (#52), so the fake coder answers in that format.
  "=== FILE: test/d.test.js ===\nimport { test } from 'node:test'; test('d', () => {});\n=== END FILE ===",
  JSON.stringify({ findings: [] }),
];

async function listen(opts) {
  const server = createServer({ srcDir: SRC, webDir: WEB, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

const postJson = (url, body, headers = {}, method = 'POST') => fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// Runs one requirement to the end over the event stream, approving the gate when it asks.
async function runToEnd(base) {
  const res = await postJson(`${base}/api/run`, { requirement: 'Add a discount code endpoint' });
  assert.equal(res.status, 200);
  const reader = res.body.getReader(); const dec = new TextDecoder();
  const events = []; let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      if (!chunk.startsWith('data: ')) continue;
      const e = JSON.parse(chunk.slice(6)); events.push(e);
      if (e.type === 'gate' && e.status === 'waiting') await postJson(`${base}/api/approve`, { approved: true });
    }
  }
  return events;
}

test('only this computer counts as loopback, including tricks with names and credentials', () => {
  for (const ok of ['http://127.0.0.1:11434/api/chat', 'http://localhost:8080/x', 'http://[::1]:1/x']) assert.equal(isLoopbackUrl(ok), true, ok);
  for (const bad of ['https://api.anthropic.com/v1/messages', 'https://api.github.com/repos/a/b', 'http://localhost.evil.com/', 'http://127.0.0.1.evil.com/', 'http://evil.com@127.0.0.1.evil.com/', 'http://0.0.0.0/', 'http://192.168.1.5/', 'ftp://127.0.0.1/', 'not a url', '']) assert.equal(isLoopbackUrl(bad), false, bad);
});

test('loopbackFetch refuses a remote address without calling the underlying fetch, and the message does not echo it', async () => {
  const { urls, fetchFn } = recordingFetch();
  const guarded = loopbackFetch(fetchFn);
  await assert.rejects(() => guarded('https://secret-host.example/v1?key=abc'), (e) => !/secret-host|abc/.test(e.message) && /Local-only/.test(e.message));
  assert.deepEqual(urls, []);
  await guarded('http://127.0.0.1:11434/api/chat');
  assert.equal(urls.length, 1);
});

test('the start-up option is a flag or FACTORY_LOCAL_ONLY, and nothing else turns it on', () => {
  assert.equal(localOnlyRequested(['--local-only'], {}), true);
  assert.equal(localOnlyRequested([], { FACTORY_LOCAL_ONLY: '1' }), true);
  assert.equal(localOnlyRequested([], { FACTORY_LOCAL_ONLY: 'true' }), true);
  assert.equal(localOnlyRequested([], { FACTORY_LOCAL_ONLY: '0' }), false);
  assert.equal(localOnlyRequested(['--other'], {}), false);
});

test('every hosted provider is refused, even with its key set, and no request is made', () => {
  const configs = {
    anthropic: { type: 'anthropic' },
    'openai-compatible': { type: 'openai-compatible', baseUrl: 'http://127.0.0.1:1234/v1', model: 'm' },
    'azure-openai': { type: 'azure-openai', endpoint: 'https://example.openai.azure.com', deployment: 'd', apiVersion: '2024-10-21' },
    bedrock: { type: 'bedrock', region: 'us-east-1', model: 'anthropic.claude-3-haiku-20240307-v1:0' },
  };
  const hosted = Object.keys(PROVIDER_TYPES).filter((t) => !PROVIDER_TYPES[t].capabilities.local);
  assert.deepEqual([...hosted].sort(), Object.keys(configs).sort(), 'a new provider needs a line here');
  for (const type of hosted) {
    const { urls, fetchFn } = recordingFetch();
    assert.throws(() => createProvider(configs[type], HOSTED_ENV, fetchFn, { localOnly: true }), (e) => e instanceof ProviderConfigError && /Local-only mode is on/.test(e.message) && !/sk-ant|AKIA|fake/.test(e.message), type);
    assert.deepEqual(urls, [], type);
    const info = describeProvider(configs[type], HOSTED_ENV, { localOnly: true });
    assert.equal(info.ready, false, type);
    assert.match(info.problem, /Local-only mode is on/);
  }
});

test('the local provider works in local-only mode, and a non-loopback OLLAMA_HOST is still refused', async () => {
  const { urls, fetchFn } = recordingFetch(['hello']);
  const llm = createProvider(OLLAMA, { OLLAMA_HOST: '127.0.0.1:11434' }, fetchFn, { localOnly: true });
  assert.equal(await llm.complete('s', 'u'), 'hello');
  assert.deepEqual(urls, ['http://127.0.0.1:11434/api/chat']);
  assert.throws(() => createProvider(OLLAMA, { OLLAMA_HOST: 'http://example.com' }, fetchFn, { localOnly: true }), ProviderConfigError);
});

test('a full pipeline in local-only mode makes requests only to loopback addresses, with hosted keys present and pull requests switched on', async () => {
  const model = recordingFetch(happyReplies());
  const github = recordingFetch();
  const s = await listen({
    localOnly: true,
    providerInfo: describeProvider(OLLAMA, HOSTED_ENV, { localOnly: true }),
    llmFactory: () => createProvider(OLLAMA, HOSTED_ENV, model.fetchFn, { localOnly: true }),
    pullRequest: { enabled: true, repo: 'acme/sandbox', base: 'main' },
    githubToken: HOSTED_ENV.FACTORY_GITHUB_TOKEN,
    githubFetch: github.fetchFn,
  });
  try {
    const status = await (await fetch(`${s.base}/api/status`)).json();
    assert.equal(status.localOnly, true);
    assert.equal(status.pullRequest.enabled, false);
    assert.equal(status.pullRequest.ready, false);
    const events = await runToEnd(s.base);
    assert.ok(events.some((e) => e.type === 'end'), 'the run finished');
    assert.ok(!events.some((e) => e.type === 'error'), 'no error');
    assert.ok(model.urls.length >= 3, 'the model was called');
    assert.deepEqual([...model.urls, ...github.urls].filter((u) => !isLoopbackUrl(u)), [], 'no request left this computer');
    assert.deepEqual(github.urls, [], 'no pull request call');
    assert.ok(!JSON.stringify(events).includes(HOSTED_ENV.ANTHROPIC_API_KEY));
  } finally { await s.close(); }
});

test('a hosted provider is refused in local-only mode: every route answers 503 and nothing is sent anywhere', async () => {
  const hosted = recordingFetch(happyReplies());
  const s = await listen({
    localOnly: true,
    providerInfo: describeProvider({ type: 'anthropic' }, HOSTED_ENV, { localOnly: true }),
    llmFactory: () => { try { return createProvider({ type: 'anthropic' }, HOSTED_ENV, hosted.fetchFn, { localOnly: true }); } catch (e) { if (e instanceof ProviderConfigError) return null; throw e; } },
  });
  try {
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).live, false);
    for (const [route, body] of [['/api/run', { requirement: 'x' }], ['/api/intake', { ticket: 'x' }], ['/api/batch', { requirements: ['x'] }]]) {
      const res = await postJson(`${s.base}${route}`, body);
      assert.equal(res.status, 503, route);
      assert.match((await res.json()).error, /Local-only mode is on/);
    }
    assert.deepEqual(hosted.urls, []);
  } finally { await s.close(); }
});

test('a failing local model is an error, never a fallback to a hosted provider', async () => {
  const model = recordingFetch([], { fail: true });
  const hosted = recordingFetch(happyReplies());
  const s = await listen({
    localOnly: true,
    llmFactory: () => createProvider(OLLAMA, HOSTED_ENV, model.fetchFn, { localOnly: true }),
    githubFetch: hosted.fetchFn,
  });
  try {
    const events = await runToEnd(s.base);
    assert.match(JSON.stringify(events.filter((e) => e.type === 'error')), /Ollama is not running/);
    assert.ok(model.urls.length >= 1);
    assert.ok(model.urls.every(isLoopbackUrl));
    assert.deepEqual(hosted.urls, []);
  } finally { await s.close(); }
});

test('saving the settings cannot switch pull requests on in local-only mode', async () => {
  const configFile = path.join(mkdtempSync(path.join(tmpdir(), 'lo-')), 'factory.config.json');
  const s = await listen({ localOnly: true, configFile, llmFactory: () => null });
  try {
    const res = await postJson(`${s.base}/api/settings`, { pullRequest: { enabled: true, repo: 'acme/sandbox', base: 'main' } }, { origin: `http://${new URL(s.base).host}` }, 'PUT');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).settings.pullRequest.enabled, false);
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).pullRequest.enabled, false);
  } finally { await s.close(); }
});
