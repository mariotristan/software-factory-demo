import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLlm, MODEL } from '../llm.js';

test('complete posts to messages API and joins text blocks', async () => {
  let seen;
  const fetchFn = async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }) };
  };
  const llm = createLlm('k', fetchFn);
  assert.equal(await llm.complete('sys', 'hi'), 'ab');
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers['x-api-key'], 'k');
  assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
  assert.equal(seen.body.model, MODEL);
  assert.equal(seen.body.system, 'sys');
  assert.deepEqual(seen.body.messages, [{ role: 'user', content: 'hi' }]);
});

test('complete throws with status on non-2xx', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, text: async () => 'nope' });
  await assert.rejects(createLlm('k', fetchFn).complete('s', 'u'), /401/);
});

test('complete passes an abort signal to fetch', async () => {
  let seen;
  const fetchFn = async (url, init) => { seen = init.signal; return { ok: true, status: 200, json: async () => ({ content: [] }) }; };
  const ac = new AbortController();
  await createLlm('k', fetchFn).complete('s', 'u', { signal: ac.signal });
  assert.equal(seen, ac.signal);
});

test('complete reports token usage to onUsage, and tolerates a reply without usage', async () => {
  const ok = (extra) => async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'x' }], ...extra }) });
  const seen = [];
  await createLlm('k', ok({ usage: { input_tokens: 120, output_tokens: 45 } })).complete('s', 'u', { onUsage: (u) => seen.push(u) });
  assert.deepEqual(seen, [{ inputTokens: 120, outputTokens: 45 }]);
  await createLlm('k', ok({})).complete('s', 'u', { onUsage: (u) => seen.push(u) });
  assert.equal(seen.length, 1, 'no usage in the reply means no callback');
});

test('complete sends the model, token limit and temperature only when asked, and keeps today\'s defaults otherwise', async () => {
  const bodies = [];
  const fetchFn = async (url, init) => { bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ content: [] }) }; };
  const llm = createLlm('k', fetchFn);
  await llm.complete('s', 'u');
  await llm.complete('s', 'u', { model: 'claude-haiku-5-5', maxTokens: 900, temperature: 0 });
  assert.equal(bodies[0].model, MODEL);
  assert.equal(bodies[0].max_tokens, 4096);
  assert.ok(!('temperature' in bodies[0]));
  assert.equal(bodies[1].model, 'claude-haiku-5-5');
  assert.equal(bodies[1].max_tokens, 900);
  assert.equal(bodies[1].temperature, 0, 'zero is a real setting');
});
