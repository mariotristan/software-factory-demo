import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ollamaBase, explain, createOllamaLlm } from '../bench/ollama.js';

test('the Ollama address must be local, whatever the environment says', () => {
  assert.equal(ollamaBase({}), 'http://127.0.0.1:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'localhost:9999' }), 'http://localhost:9999');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'http://127.0.0.1:11434' }), 'http://127.0.0.1:11434');
  for (const bad of ['example.com:11434', 'http://10.0.0.5:11434', 'https://127.0.0.1:11434', '127.0.0.1.evil.com', 'http://user@evil.com']) {
    assert.throws(() => ollamaBase({ OLLAMA_HOST: bad }), /local address/, bad);
  }
});

test('failures are explained in plain words, with no raw output', () => {
  assert.match(explain(404, '{"error":"model \'x\' not found"}', 'x'), /not installed.*ollama pull x/);
  assert.match(explain(500, 'model requires more system memory (12 GiB)', 'big'), /more memory/);
  assert.match(explain(500, 'boom', 'x'), /^The local model returned an error \(HTTP 500\)\.$/);
});

const reply = (body, ok = true, status = 200) => async () => ({ ok, status, json: async () => body, text: async () => JSON.stringify(body) });
const JSON_PROMPT = 'You are X. Reply with ONLY a JSON object: {}';

test('native API: maps model, tokens, temperature and JSON mode, and reports usage', async () => {
  let seen;
  const llm = createOllamaLlm({ base: 'http://127.0.0.1:11434', fetchFn: async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return reply({ message: { content: '{"a":1}' }, prompt_eval_count: 12, eval_count: 5 })(); } });
  let used;
  const out = await llm.complete(JSON_PROMPT, 'hi', { model: 'm', maxTokens: 300, temperature: 0.2, onUsage: (u) => { used = u; } });
  assert.equal(out, '{"a":1}');
  assert.equal(seen.url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(seen.body.model, 'm');
  assert.equal(seen.body.format, 'json');
  assert.equal(seen.body.options.num_predict, 300);
  assert.equal(seen.body.options.temperature, 0.2);
  assert.equal(seen.body.stream, false);
  assert.deepEqual(used, { inputTokens: 12, outputTokens: 5 });
  assert.deepEqual(seen.body.messages.map((m) => m.role), ['system', 'user']);
});

test('free-text agents do not get JSON mode, and json:false turns it off everywhere', async () => {
  const bodies = [];
  const fetchFn = async (url, init) => { bodies.push(JSON.parse(init.body)); return reply({ message: { content: 'ok' } })(); };
  await createOllamaLlm({ fetchFn }).complete('You plan things.', 'x', { model: 'm' });
  await createOllamaLlm({ fetchFn, json: false }).complete(JSON_PROMPT, 'x', { model: 'm' });
  assert.equal(bodies[0].format, undefined);
  assert.equal(bodies[1].format, undefined);
});

test('OpenAI-compatible API: its own path, token fields and response_format', async () => {
  let seen;
  const llm = createOllamaLlm({ api: 'openai', fetchFn: async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return reply({ choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } })(); } });
  let used;
  await llm.complete(JSON_PROMPT, 'hi', { model: 'm', maxTokens: 100, onUsage: (u) => { used = u; } });
  assert.match(seen.url, /\/v1\/chat\/completions$/);
  assert.deepEqual(seen.body.response_format, { type: 'json_object' });
  assert.equal(seen.body.max_tokens, 100);
  assert.deepEqual(used, { inputTokens: 3, outputTokens: 2 });
});

test('a missing model, a stopped Ollama and a timeout each give one plain message', async () => {
  await assert.rejects(createOllamaLlm({ fetchFn: reply({ error: "model 'x' not found" }, false, 404) }).complete('s', 'u', { model: 'x' }), /not installed.*ollama pull x/);
  await assert.rejects(createOllamaLlm({ fetchFn: async () => { throw new TypeError('fetch failed'); } }).complete('s', 'u', { model: 'x' }), /Ollama is not running/);
  await assert.rejects(createOllamaLlm({ fetchFn: async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); } }).complete('s', 'u', { model: 'x' }), /took too long/);
});
