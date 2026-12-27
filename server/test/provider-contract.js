// The contract every provider must pass (not a test file itself: each provider's test imports it).
// It runs against a fake HTTP server on the loopback address, so no real network is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const KEY = 'sk-test-contract-key-0123456789';

async function fakeServer(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
      seen.push(entry);
      handler(entry, res);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { seen, baseUrl: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

// `adapter` describes one provider:
//   name, create({ baseUrl, apiKey }) -> provider,
//   reply({ text, usage }) -> the JSON body the fake server sends for a good reply (usage may be undefined),
//   readRequest(entry) -> { model, maxTokens, temperature, system, user } read from what the provider sent.
export function runProviderContract(adapter) {
  const withServer = async (handler, fn) => {
    const srv = await fakeServer(handler);
    try { await fn(srv, adapter.create({ baseUrl: srv.baseUrl, apiKey: KEY })); } finally { await srv.close(); }
  };
  const ok = (body) => (entry, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const t = (name, fn) => test(`${adapter.name} provider: ${name}`, fn);

  t('describes itself: id, default model and capabilities', () => {
    const p = adapter.create({ baseUrl: 'http://127.0.0.1:1', apiKey: KEY });
    assert.equal(typeof p.id, 'string');
    assert.ok(p.id.length > 0);
    assert.equal(typeof p.defaultModel, 'string');
    assert.ok(['json', 'blocks'].includes(p.capabilities.replyFormat));
    assert.equal(typeof p.capabilities.jsonMode, 'boolean');
    assert.equal(typeof p.capabilities.local, 'boolean');
    assert.equal(typeof p.complete, 'function');
  });

  t('returns the reply text', async () => {
    await withServer(ok(adapter.reply({ text: 'hello world' })), async (srv, p) => {
      assert.equal(await p.complete('system text', 'user text'), 'hello world');
      assert.equal(srv.seen.length, 1);
      const req = adapter.readRequest(srv.seen[0]);
      assert.equal(req.system, 'system text');
      assert.equal(req.user, 'user text');
      assert.equal(req.model, p.defaultModel, 'no model asked for means the default');
    });
  });

  t('sends model, token limit and temperature only as asked', async () => {
    await withServer(ok(adapter.reply({ text: 'x' })), async (srv, p) => {
      await p.complete('s', 'u');
      await p.complete('s', 'u', { model: 'some-other-model', maxTokens: 900, temperature: 0 });
      const [a, b] = srv.seen.map(adapter.readRequest);
      assert.equal(a.temperature, undefined);
      assert.equal(typeof a.maxTokens, 'number');
      assert.equal(b.model, 'some-other-model');
      assert.equal(b.maxTokens, 900);
      assert.equal(b.temperature, 0, 'zero is a real setting');
    });
  });

  t('reports token usage, and tolerates a reply without it', async () => {
    const seen = [];
    await withServer(ok(adapter.reply({ text: 'x', usage: { inputTokens: 120, outputTokens: 45 } })), async (srv, p) => {
      await p.complete('s', 'u', { onUsage: (u) => seen.push(u) });
    });
    assert.deepEqual(seen, [{ inputTokens: 120, outputTokens: 45 }]);
    await withServer(ok(adapter.reply({ text: 'x' })), async (srv, p) => {
      await p.complete('s', 'u', { onUsage: (u) => seen.push(u) });
    });
    assert.equal(seen.length, 1, 'no usage in the reply means no callback');
  });

  t('maps an HTTP error to one message with no key and no response body', async () => {
    const handler = (entry, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `bad key ${KEY}`, detail: 'SECRET-BODY-TEXT' })); };
    await withServer(handler, async (srv, p) => {
      await assert.rejects(p.complete('s', 'u'), (err) => {
        assert.equal(err.message, 'Model API error (HTTP 401)');
        assert.ok(!err.message.includes(KEY) && !String(err.stack).includes(KEY));
        assert.ok(!err.message.includes('SECRET-BODY-TEXT'));
        return true;
      });
    });
  });

  t('maps an unreadable reply to the same style of message', async () => {
    const handler = (entry, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`not json ${KEY}`); };
    await withServer(handler, async (srv, p) => {
      await assert.rejects(p.complete('s', 'u'), (err) => {
        assert.match(err.message, /^Model API error \(/);
        assert.ok(!err.message.includes(KEY));
        return true;
      });
    });
  });

  t('a connection failure does not leak the key', async () => {
    const srv = await fakeServer(() => {});
    const baseUrl = srv.baseUrl;
    await srv.close();
    await assert.rejects(adapter.create({ baseUrl, apiKey: KEY }).complete('s', 'u'), (err) => {
      assert.ok(!String(err.message).includes(KEY) && !String(err.stack).includes(KEY));
      return true;
    });
  });

  t('honours an abort signal', async () => {
    await withServer(() => { /* never answers */ }, async (srv, p) => {
      const ac = new AbortController();
      const pending = p.complete('s', 'u', { signal: ac.signal });
      setTimeout(() => ac.abort(), 30);
      await assert.rejects(pending, (err) => /abort/i.test(err.name + err.message));
    });
  });
}
