import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';
import { runPipeline } from '../pipeline.js';
import { loadProject, isTestPath } from '../project.js';
import { systemPrompt, BASE_PROMPTS } from '../prompts.js';
import { openPullRequest } from '../github.js';

const TMP = mkdtempSync(path.join(tmpdir(), 'factory-own-project-'));
process.env.SANDBOX_TMP = TMP;
const FIX = new URL('./fixtures/projects/script-app', import.meta.url).pathname;
const WEB = new URL('../../web', import.meta.url).pathname;
const project = () => loadProject({ dir: FIX, testCommand: 'node tests/run.mjs', writable: ['lib/', 'tests/'], keyFiles: ['lib/greet.mjs'] });

const scripted = (...replies) => {
  const queue = [...replies];
  const calls = [];
  return { calls, complete: async (system, user) => { calls.push({ system, user }); if (!queue.length) throw new Error('fake llm exhausted'); return queue.shift(); } };
};
const files = (list) => JSON.stringify({ files: list });
const GOOD_CHECK = { path: 'tests/shout.check.mjs', content: "import assert from 'node:assert/strict'; import { shout } from '../lib/shout.mjs'; assert.equal(shout('hi'), 'HI!');" };
const SHOUT = { path: 'lib/shout.mjs', content: "export const shout = (s) => `${s.toUpperCase()}!`;" };

test('the pipeline works on a custom project: its files and command, its own prompts, and a shipped change', async () => {
  const llm = scripted('1. add shout', files([SHOUT, GOOD_CHECK]), JSON.stringify({ findings: [] }));
  const events = [];
  await runPipeline({ llm, requirement: 'Add shout()', srcDir: FIX, project: await project(), emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.equal(events.at(-1).outcome, 'deployed');
  const planCall = llm.calls[0];
  assert.match(planCall.system, /^Project context: .*"script-app"/);
  assert.match(planCall.system, /tests\/run\.mjs/);
  assert.match(planCall.user, /Files in the project \(3\):/);
  assert.match(planCall.user, /lib\/greet\.mjs/);
  assert.match(planCall.user, /export const greet/); // a key file's contents
  assert.doesNotMatch(planCall.user, /orders/);
  const coderCall = llm.calls[1];
  assert.match(coderCall.system, /under these paths: lib\/ or tests\//);
  assert.doesNotMatch(coderCall.system, /src\/ or test\//);
  assert.match(events.find((e) => e.stage === 'tester' && e.type === 'output').content, /^1 passed, 0 failed$/);
  assert.equal(readdirSync(TMP).filter((n) => n.startsWith('run-')).length, 0, 'sandbox cleaned up');
});

test('the fix loop works with a custom command: a failing check goes back to the fixer, with the output', async () => {
  const bad = { path: 'lib/shout.mjs', content: 'export const shout = (s) => s;' };
  const llm = scripted('1. add shout', files([bad, GOOD_CHECK]), files([SHOUT]), JSON.stringify({ findings: [] }));
  const events = [];
  await runPipeline({ llm, requirement: 'Add shout()', srcDir: FIX, project: await project(), emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.equal(events.at(-1).outcome, 'deployed');
  assert.match(llm.calls[2].user, /Test output/);
  assert.match(llm.calls[2].user, /AssertionError/);
});

test('a path outside the allow-list ends the run as failed, and nothing outside the sandbox is touched', async () => {
  for (const evil of ['README.md', '../outside.mjs', '/tmp/x.mjs', 'lib/../README.md', '.git/config', 'package.json']) {
    const llm = scripted('1. do it', files([{ path: evil, content: 'x' }]));
    const events = [];
    await runPipeline({ llm, requirement: 'x', srcDir: FIX, project: await project(), emit: (e) => events.push(e), waitForApproval: async () => true });
    assert.equal(events.at(-1).outcome, 'failed', evil);
    assert.match(events.find((e) => e.type === 'error').message, /Unsafe path/, evil);
  }
});

test('credential-looking file names are refused even inside an allowed folder', async () => {
  const llm = scripted('1. do it', files([{ path: 'lib/.env', content: 'KEY=1' }]));
  const events = [];
  await runPipeline({ llm, requirement: 'x', srcDir: FIX, project: await project(), emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.equal(events.at(-1).outcome, 'failed');
});

test('prompts: the sample app is unchanged, a custom project gets a preface and its own allow-list in every agent', async () => {
  const p = await project();
  for (const name of Object.keys(BASE_PROMPTS)) {
    assert.equal(systemPrompt(name), BASE_PROMPTS[name]);
    assert.equal(systemPrompt(name, undefined, { custom: false }), BASE_PROMPTS[name]);
    const custom = systemPrompt(name, undefined, p);
    assert.match(custom, /^Project context:/, name);
    assert.ok(custom.endsWith(BASE_PROMPTS[name].replaceAll('src/ or test/', 'lib/ or tests/')), name);
  }
  assert.match(systemPrompt('coder', { instructions: 'Use tabs.' }, p), /Extra instructions from the operator[\s\S]*Use tabs\.[\s\S]*fixed/);
});

test('isTestPath recognises common test layouts', () => {
  for (const p of ['test/a.js', 'tests/a.py', 'pkg/__tests__/a.js', 'spec/a.rb', 'test_calc.py', 'pkg/calc_test.go', 'src/a.test.ts', 'src/a.spec.js']) assert.equal(isTestPath(p), true, p);
  for (const p of ['src/orders.js', 'lib/contest.js', 'README.md', 'latest.py']) assert.equal(isTestPath(p), false, p);
});

test('pull requests use the project allow-list: its paths pass, others are refused', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push(`${init.method} ${url}`); return { ok: true, status: 200, json: async () => ({ object: { sha: 's' }, sha: 's', number: 1, html_url: 'https://github.com/o/r/pull/1', commit: { sha: 's' }, tree: { sha: 's' } }) }; };
  const base = { repo: 'o/r', base: 'main', token: 't', requirement: 'x', plan: 'p', fetchFn };
  await assert.rejects(openPullRequest({ ...base, changes: { 'lib/a.py': 'x' } }), /Unsafe path/); // default allow-list: src/ and test/
  await assert.rejects(openPullRequest({ ...base, changes: { '.github/workflows/x.yml': 'x' }, allow: ['lib/'] }), /Unsafe path/);
  assert.equal(calls.length, 0);
  await openPullRequest({ ...base, changes: { 'lib/a.py': 'x' }, allow: ['lib/'] });
  assert.ok(calls.length > 0);
});

async function startServer(llmFactory) {
  const server = createServer({ llmFactory, srcDir: FIX, project: await project(), webDir: WEB });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

test('status tells the page which project is in use', async () => {
  const s = await startServer(() => null);
  try {
    const { project: p } = await (await fetch(`${s.base}/api/status`)).json();
    assert.deepEqual(p, { name: 'script-app', custom: true, testCommand: 'node tests/run.mjs', writable: ['lib/', 'tests/'], writeBack: 'patch', files: 3, targets: ['patch'] });
  } finally { await s.close(); }
  const sample = createServer({ llmFactory: () => null, srcDir: new URL('../../sample-app', import.meta.url).pathname, webDir: WEB });
  await new Promise((r) => sample.listen(0, '127.0.0.1', r));
  try {
    const { project: p } = await (await fetch(`http://127.0.0.1:${sample.address().port}/api/status`)).json();
    assert.deepEqual(p, { name: 'sample-app', custom: false, testCommand: 'node --test --test-reporter=tap test/*.test.js', writable: ['src/', 'test/'], writeBack: 'patch', targets: ['patch'] });
  } finally { await new Promise((r) => { sample.closeAllConnections?.(); sample.close(r); }); }
});

test('the browser cannot choose the project: extra fields on a run are ignored, and settings refuse a project block', async () => {
  const llm = scripted('1. add shout', files([SHOUT, GOOD_CHECK]), JSON.stringify({ findings: [] }));
  const s = await startServer(() => llm);
  const ctl = new AbortController();
  try {
    const res = await fetch(`${s.base}/api/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
      body: JSON.stringify({ requirement: 'Add shout()', app: '/etc', srcDir: '/etc', testCommand: 'curl evil.example', writable: ['/'], project: { dir: '/etc' } }),
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    let seen = '';
    while (!/"status":"waiting"/.test(seen)) { // the run reaches the approval gate; then the connection is dropped (a reject)
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    assert.match(seen, /"status":"waiting"/);
  } finally { ctl.abort(); await s.close(); }
  assert.match(llm.calls[0].user, /lib\/greet\.mjs/, 'still the configured project');
  assert.doesNotMatch(JSON.stringify(llm.calls), /\/etc|evil\.example/);

  const s2 = await startServer(() => null);
  try {
    for (const body of [{ project: { app: '/etc', testCommand: 'x' } }, { app: '/etc' }, { testCommand: 'curl evil.example' }]) {
      const r = await fetch(`${s2.base}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: s2.base }, body: JSON.stringify(body) });
      assert.ok([400, 403].includes(r.status), `${JSON.stringify(body)} -> ${r.status}`);
    }
  } finally { await s2.close(); }
});
