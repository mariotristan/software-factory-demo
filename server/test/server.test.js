import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
const WEB = new URL('../../web', import.meta.url).pathname;

const happyLlm = () => {
  const replies = [
    '1. add tests',
    JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] }),
    JSON.stringify({ findings: [] }),
  ];
  return { complete: async () => replies.shift() };
};

async function start(llmFactory) {
  const server = createServer({ llmFactory, srcDir: SRC, webDir: WEB });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

// Opens the SSE run and returns helpers to read events one by one.
async function openRun(base, signal) {
  const res = await fetch(`${base}/api/run`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requirement: 'Add a discount code endpoint' }), signal,
  });
  if (res.status !== 200) return { res };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  async function until(pred) {
    while (!events.some(pred)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        if (chunk.startsWith('data: ')) events.push(JSON.parse(chunk.slice(6)));
      }
    }
    return events;
  }
  return { res, events, until };
}

const approve = (base, approved) =>
  fetch(`${base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approved }) });

const isGateWaiting = (e) => e.type === 'gate' && e.status === 'waiting';
const isEnd = (e) => e.type === 'end';

test('status reports live false without key', async () => {
  const s = await start(() => null);
  try {
    const body = await (await fetch(`${s.base}/api/status`)).json();
    assert.deepEqual(body, { live: false });
  } finally { await s.close(); }
});

test('status reports live true with key', async () => {
  const s = await start(happyLlm);
  try {
    assert.deepEqual(await (await fetch(`${s.base}/api/status`)).json(), { live: true });
  } finally { await s.close(); }
});

test('run returns 503 without key', async () => {
  const s = await start(() => null);
  try {
    const { res } = await openRun(s.base);
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /ANTHROPIC_API_KEY/);
  } finally { await s.close(); }
});

test('run rejects an empty requirement with 400', async () => {
  const s = await start(happyLlm);
  try {
    const res = await fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: '  ' }) });
    assert.equal(res.status, 400);
  } finally { await s.close(); }
});

test('run streams SSE events ending with end', async () => {
  const s = await start(happyLlm);
  try {
    const run = await openRun(s.base);
    assert.match(run.res.headers.get('content-type'), /text\/event-stream/);
    await run.until(isGateWaiting);
    assert.equal((await approve(s.base, true)).status, 200);
    const events = await run.until(isEnd);
    assert.equal(events.at(-1).outcome, 'deployed');
  } finally { await s.close(); }
});

test('approve false ends rejected', async () => {
  const s = await start(happyLlm);
  try {
    const run = await openRun(s.base);
    await run.until(isGateWaiting);
    await approve(s.base, false);
    const events = await run.until(isEnd);
    assert.equal(events.at(-1).outcome, 'rejected');
  } finally { await s.close(); }
});

test('approve with no waiting gate returns 409', async () => {
  const s = await start(happyLlm);
  try {
    assert.equal((await approve(s.base, true)).status, 409);
  } finally { await s.close(); }
});

test('second concurrent run gets 409', async () => {
  const s = await start(happyLlm);
  try {
    const run = await openRun(s.base);
    await run.until(isGateWaiting);
    const second = await openRun(s.base);
    assert.equal(second.res.status, 409);
    await approve(s.base, true);
    await run.until(isEnd);
  } finally { await s.close(); }
});

test('client disconnect cleans up and allows a new run', async () => {
  const s = await start(happyLlm);
  try {
    const ac = new AbortController();
    const run = await openRun(s.base, ac.signal);
    await run.until(isGateWaiting);
    ac.abort();
    let next;
    for (let i = 0; i < 40; i++) {
      next = await openRun(s.base);
      if (next.res.status === 200) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(next.res.status, 200);
    await next.until(isGateWaiting);
    await approve(s.base, true);
    assert.equal((await next.until(isEnd)).at(-1).outcome, 'deployed');
  } finally { await s.close(); }
});

test('serves the web app at /', async () => {
  const s = await start(happyLlm);
  try {
    const res = await fetch(`${s.base}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Software factory/);
  } finally { await s.close(); }
});

test('static file traversal is refused', async () => {
  const s = await start(happyLlm);
  try {
    const status = await new Promise((resolve) => {
      const { port } = new URL(s.base);
      http.get({ host: '127.0.0.1', port, path: '/../package.json' }, (r) => { r.resume(); resolve(r.statusCode); });
    });
    assert.ok([403, 404].includes(status), `got ${status}`);
  } finally { await s.close(); }
});

test('POST without a JSON content type is refused with 415 (blocks cross-site form posts)', async () => {
  const s = await start(happyLlm);
  try {
    for (const url of ['/api/run', '/api/approve']) {
      const res = await fetch(`${s.base}${url}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"requirement":"x","approved":true}' });
      assert.equal(res.status, 415, url);
    }
  } finally { await s.close(); }
});

test('a disconnected run releases the slot without waiting for in-flight model calls', async () => {
  let calls = 0;
  // First run's model call hangs until aborted; later runs are fast.
  const factory = () => {
    calls++;
    if (calls > 1) return happyLlm();
    return { complete: (_s, _u, { signal } = {}) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))) };
  };
  const s = await start(factory);
  try {
    const ac = new AbortController();
    const first = fetch(`${s.base}/api/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requirement: 'Add a discount code endpoint' }), signal: ac.signal,
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 200)); // let the run start and hit the hanging call
    ac.abort();
    await first;
    let status;
    for (let i = 0; i < 20; i++) { // 1s budget; before the fix this stays 409 forever
      const next = await openRun(s.base);
      status = next.res.status;
      if (status === 200) { await next.until(isGateWaiting); await approve(s.base, true); await next.until(isEnd); break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(status, 200);
  } finally { await s.close(); }
});
