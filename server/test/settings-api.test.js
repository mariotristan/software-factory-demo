import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';
import { loadSettings } from '../config.js';
import { DEFAULT_SETTINGS } from '../../web/settings.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
const WEB = new URL('../../web', import.meta.url).pathname;
process.env.SANDBOX_TMP = mkdtempSync(path.join(tmpdir(), 'factory-settings-api-'));

async function start({ llmFactory = () => null, file = true, initial, githubToken, githubFetch } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-settings-'));
  const configFile = path.join(dir, 'factory.config.json');
  if (initial) writeFileSync(configFile, JSON.stringify(initial));
  const settings = loadSettings(configFile);
  const server = createServer({ llmFactory, srcDir: SRC, webDir: WEB, policy: settings.policy, agents: settings.agents, pullRequest: settings.pullRequest, githubToken, githubFetch, configFile: file ? configFile : undefined });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, dir, configFile, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const put = (s, body, headers = {}) => fetch(`${s.base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: s.base, ...headers }, body: JSON.stringify(body) });
const fileText = (s) => { try { return readFileSync(s.configFile, 'utf8'); } catch { return null; } };

test('GET returns the effective settings, the defaults and whether they can be edited', async () => {
  const s = await start();
  try {
    const body = await (await fetch(`${s.base}/api/settings`)).json();
    assert.deepEqual(body.settings, DEFAULT_SETTINGS);
    assert.deepEqual(body.defaults, DEFAULT_SETTINGS);
    assert.equal(body.canEdit, true);
  } finally { await s.close(); }
  const ro = await start({ file: false });
  try { assert.equal((await (await fetch(`${ro.base}/api/settings`)).json()).canEdit, false); } finally { await ro.close(); }
});

test('PUT saves, GET shows it, and the file loads back with loadSettings', async () => {
  const s = await start();
  try {
    const res = await put(s, { maxFixes: 1, agents: { coder: { model: 'claude-haiku-5-5', instructions: 'Be brief.' } } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.settings.policy.maxFixes, 1);
    const got = await (await fetch(`${s.base}/api/settings`)).json();
    assert.equal(got.settings.agents.coder.model, 'claude-haiku-5-5');
    assert.deepEqual(loadSettings(s.configFile), got.settings);
    assert.deepEqual(readdirSync(s.dir), ['factory.config.json'], 'no temp file left behind');
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).policy.maxFixes, 1, 'the rules panel sees it too');
  } finally { await s.close(); }
});

test('invalid input returns field-level messages and changes nothing', async () => {
  const s = await start({ initial: { maxFixes: 1 } });
  try {
    const before = fileText(s);
    const res = await put(s, { maxFixes: 9, agents: { coder: { model: 'gpt-x' }, planner: { enabled: false } } });
    assert.equal(res.status, 400);
    const { errors } = await res.json();
    assert.deepEqual(errors.map((e) => e.path).sort(), ['agents.coder.model', 'agents.planner.enabled', 'maxFixes']);
    assert.equal(fileText(s), before);
    assert.equal((await (await fetch(`${s.base}/api/settings`)).json()).settings.policy.maxFixes, 1);
  } finally { await s.close(); }
});

test('a key or a home folder path in the instructions is refused', async () => {
  const s = await start();
  try {
    const res = await put(s, { agents: { coder: { instructions: 'use sk-ant-abcdefghijkl' } } });
    assert.equal(res.status, 400);
    assert.match((await res.json()).errors[0].message, /API key/);
    assert.equal(fileText(s), null);
  } finally { await s.close(); }
});

test('PUT is refused from another site, without an origin, with a foreign Host, or with a form post', async () => {
  const s = await start();
  try {
    assert.equal((await put(s, {}, { origin: 'https://evil.example' })).status, 403);
    const noOrigin = await new Promise((resolve) => {
      const req = http.request(`${s.base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' } }, (r) => { r.resume(); resolve(r.statusCode); });
      req.end('{}');
    });
    assert.equal(noOrigin, 403);
    const rebinding = await new Promise((resolve) => {
      const req = http.request(`${s.base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json', host: 'evil.example', origin: 'http://evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); });
      req.end('{}');
    });
    assert.equal(rebinding, 403);
    const form = await fetch(`${s.base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: s.base }, body: 'a=b' });
    assert.equal(form.status, 415);
    assert.equal(fileText(s), null);
  } finally { await s.close(); }
});

test('PUT without a config file to write to is refused as read-only', async () => {
  const s = await start({ file: false });
  try { assert.equal((await put(s, {})).status, 403); } finally { await s.close(); }
});

const fastLlm = () => ({ complete: async (system) => (system.includes('planning agent') ? '1. add tests'
  : system.includes('coding agent') ? JSON.stringify({ files: [{ path: 'test/d.test.js', content: "import { test } from 'node:test'; test('d', () => {});" }] })
  : JSON.stringify({ findings: [] })) });

test('PUT while a run is in progress returns 409 and leaves the file alone', async () => {
  const gate = { release: null };
  const slow = { complete: (system, user, opts) => (system.includes('planning agent') ? new Promise((resolve, reject) => { gate.release = () => resolve('1. plan'); opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))); }) : fastLlm().complete(system)) };
  const s = await start({ llmFactory: () => slow });
  try {
    const ac = new AbortController();
    const run = fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: 'Add x' }), signal: ac.signal }).catch(() => {});
    for (let i = 0; i < 50 && !gate.release; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(gate.release, 'the run started');
    const res = await put(s, { maxFixes: 3 });
    assert.equal(res.status, 409);
    assert.equal(fileText(s), null);
    ac.abort();
    await run;
  } finally { await s.close(); }
});

test('a saved change applies to the next run: instructions reach that agent\'s call only, and the model is passed', async () => {
  const seen = [];
  const llm = { complete: async (system, user, opts) => { seen.push({ system, opts }); return fastLlm().complete(system); } };
  const s = await start({ llmFactory: () => llm });
  try {
    assert.equal((await put(s, { agents: { planner: { instructions: 'PLANNER-RULE', model: 'claude-haiku-5-5' } } })).status, 200);
    const res = await fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: 'Add x' }) });
    const reader = res.body.getReader();
    let text = '';
    const dec = new TextDecoder();
    while (!text.includes('"waiting"')) { const { value, done } = await reader.read(); if (done) break; text += dec.decode(value); }
    await reader.cancel();
    const planner = seen.find((c) => c.system.includes('planning agent'));
    assert.ok(planner.system.includes('PLANNER-RULE'));
    assert.equal(planner.opts.model, 'claude-haiku-5-5');
    assert.ok(seen.filter((c) => !c.system.includes('planning agent')).every((c) => !c.system.includes('PLANNER-RULE')));
  } finally { await s.close(); }
});

test('status shows the agent settings with long instructions cut short', async () => {
  const s = await start({ initial: { agents: { coder: { instructions: 'x'.repeat(500) } } } });
  try {
    const st = await (await fetch(`${s.base}/api/status`)).json();
    assert.equal(st.agents.coder.instructions.length, 201);
    assert.match(st.agents.coder.instructions, /…$/);
    assert.equal(st.agents.planner.model, 'claude-sonnet-5-5');
  } finally { await s.close(); }
});

async function waitingTwice(base) {
  const res = await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirements: ['Free shipping over 50', 'Flat shipping of 5'] }) });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = '';
  while ((text.match(/"status":"waiting"/g) ?? []).length < 2) { const { value, done } = await reader.read(); if (done) break; text += dec.decode(value); }
  await reader.cancel();
  return text;
}

test('the comparer runs by default and is skipped when it is switched off', async () => {
  for (const [initial, expected] of [[undefined, true], [{ agents: { comparer: { enabled: false } } }, false]]) {
    let compared = 0;
    const llm = { complete: async (system) => {
      if (system.includes('comparing agent')) { compared += 1; return '{"overlap":false}'; }
      return fastLlm().complete(system);
    } };
    const s = await start({ llmFactory: () => llm, initial });
    try {
      await waitingTwice(s.base);
      assert.equal(compared > 0, expected);
    } finally { await s.close(); }
  }
});


// ---------- pull request output ----------

const PR_ON = { pullRequest: { enabled: true, repo: 'acme/sandbox' } };

test('pull request settings are saved, shown by GET, and the status says whether the token is there', async () => {
  const s = await start({ githubToken: 'ghp_x' });
  try {
    assert.equal((await put(s, PR_ON)).status, 200);
    const got = await (await fetch(`${s.base}/api/settings`)).json();
    assert.deepEqual(got.settings.pullRequest, { enabled: true, repo: 'acme/sandbox', base: 'main' });
    assert.deepEqual((await (await fetch(`${s.base}/api/status`)).json()).pullRequest, { enabled: true, repo: 'acme/sandbox', base: 'main', ready: true });
    const bad = await put(s, { pullRequest: { enabled: true, repo: 'nope' } });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).errors[0].path, 'pullRequest.repo');
    const tok = await put(s, { pullRequest: { token: 'ghp_abc' } });
    assert.equal(tok.status, 400);
    assert.ok(!readFileSync(s.configFile, 'utf8').includes('ghp_'), 'a token never reaches the file');
  } finally { await s.close(); }
});

test('with pull requests on and no token, a run is refused up front and the status says not ready', async () => {
  const s = await start({ llmFactory: () => fastLlm(), initial: PR_ON });
  try {
    const res = await fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: 'Add x' }) });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /FACTORY_GITHUB_TOKEN/);
    assert.equal((await (await fetch(`${s.base}/api/status`)).json()).pullRequest.ready, false);
    const batch = await fetch(`${s.base}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirements: ['a'] }) });
    assert.equal(batch.status, 503);
  } finally { await s.close(); }
});

test('an approved item opens a pull request on the configured repo, and nothing is ever merged', async () => {
  const calls = [];
  const githubFetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(`${init.method ?? 'GET'} ${u.pathname}`);
    const ok = (json, status = 200) => ({ ok: true, status, json: async () => json });
    if (u.pathname.endsWith('/git/ref/heads/main')) return ok({ object: { sha: 's' } });
    if (u.pathname.includes('/contents/') && (init.method ?? 'GET') === 'GET') return { ok: false, status: 404, json: async () => ({}) };
    if (u.pathname.endsWith('/pulls')) return ok({ number: 3, html_url: 'https://github.com/acme/sandbox/pull/3' }, 201);
    return ok({}, 201);
  };
  const s = await start({ llmFactory: () => fastLlm(), initial: PR_ON, githubToken: 'ghp_x', githubFetch });
  try {
    const res = await fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: 'Add x' }) });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    let approved = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
      if (!approved && text.includes('"waiting"')) {
        approved = true;
        await fetch(`${s.base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approved: true }) });
      }
      if (text.includes('"type":"end"')) break;
    }
    assert.match(text, /Opened pull request #3: https:\/\/github\.com\/acme\/sandbox\/pull\/3/);
    assert.ok(calls.includes('POST /repos/acme/sandbox/pulls'));
    assert.ok(calls.every((c) => !/merge/i.test(c)));
    assert.ok(calls.every((c) => c.includes('/repos/acme/sandbox/')), 'only the configured repo is touched');
  } finally { await s.close(); }
});

test('with pull requests off, an approved item is the simulated deploy and GitHub is never called', async () => {
  let called = 0;
  const s = await start({ llmFactory: () => fastLlm(), githubToken: 'ghp_x', githubFetch: async () => { called++; return { ok: true, status: 200, json: async () => ({}) }; } });
  try {
    const res = await fetch(`${s.base}/api/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requirement: 'Add x' }) });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    let approved = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
      if (!approved && text.includes('"waiting"')) { approved = true; await fetch(`${s.base}/api/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approved: true }) }); }
      if (text.includes('"type":"end"')) break;
    }
    assert.match(text, /simulated/);
    assert.equal(called, 0);
  } finally { await s.close(); }
});
