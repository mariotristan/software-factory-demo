import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { plan, code, fix, fixSecurity, review, merge, compare, intake } from '../agents.js';
import { runPipeline } from '../pipeline.js';
import { DEFAULT_SETTINGS, validateSettings } from '../../web/settings.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
process.env.SANDBOX_TMP = mkdtempSync(path.join(tmpdir(), 'factory-agent-settings-'));

const recorder = (reply) => { const calls = []; return { calls, complete: async (system, user, opts) => { calls.push({ system, user, opts }); return typeof reply === 'function' ? reply(calls.length) : reply; } }; };
const FILES = JSON.stringify({ files: [{ path: 'src/a.js', content: 'x' }] });
const cfg = { model: 'claude-haiku-5-5', maxTokens: 1000, temperature: 0.2, instructions: 'EXTRA' };

test('each agent passes its own model, token limit, temperature and instructions to the model call', async () => {
  const cases = [
    ['plan', (l, c) => plan(l, 'req', 'src', c), 'plan text'],
    ['code', (l, c) => code(l, 'plan', 'src', c), FILES],
    ['fix', (l, c) => fix(l, 'plan', [{ path: 'src/a.js', content: 'x' }], 'out', c), FILES],
    ['fixSecurity', (l, c) => fixSecurity(l, 'plan', [{ path: 'src/a.js', content: 'x' }], '- a', c), FILES],
    ['review', (l, c) => review(l, 'diff', c), '{"findings":[]}'],
    ['merge', (l, c) => merge(l, { requirements: ['a', 'b'], originals: { 'src/a.js': 'o' }, changesA: { 'src/a.js': 'a' }, changesB: { 'src/a.js': 'b' } }, c), FILES],
    ['compare', (l, c) => compare(l, { requirements: ['a', 'b'], plans: ['p', 'q'] }, c), '{"overlap":false}'],
    ['intake', (l, c) => intake(l, 'ticket', c), '{"title":"T","requirement":"R","criteria":["c"]}'],
  ];
  for (const [name, call, reply] of cases) {
    const l = recorder(reply);
    await call(l, cfg);
    assert.equal(l.calls.length, 1, name);
    assert.deepEqual(l.calls[0].opts, { model: 'claude-haiku-5-5', maxTokens: 1000, temperature: 0.2 }, name);
    assert.ok(l.calls[0].system.includes('EXTRA'), `${name} gets its instructions`);
  }
});

test('without settings an agent makes the same call as before: no model options, no extra text', async () => {
  const l = recorder('plan text');
  await plan(l, 'req', 'src');
  assert.deepEqual(l.calls[0].opts, {});
  assert.ok(!l.calls[0].system.includes('Extra instructions'));
  const nulls = recorder('plan text');
  await plan(nulls, 'req', 'src', { model: undefined, temperature: null, instructions: '' });
  assert.deepEqual(nulls.calls[0].opts, {});
});

const passing = "import { test } from 'node:test'; test('ok', () => {});";
const scripted = (calls) => ({
  complete: async (system, user, opts) => {
    calls.push({ system, opts });
    if (calls.length === 1) return '1. add tests';
    if (calls.length === 2) return JSON.stringify({ files: [{ path: 'test/x.test.js', content: passing }] });
    return JSON.stringify({ findings: [] });
  },
});
const runWith = async (agents) => {
  const calls = [];
  const events = [];
  await runPipeline({ llm: scripted(calls), requirement: 'Add x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true, agents });
  return { calls, events };
};

test('the pipeline gives instructions and a model only to the agent they were set for', async () => {
  const { agents } = validateSettings({ agents: { coder: { instructions: 'CODER-ONLY', model: 'claude-opus-5-5' }, planner: { model: 'claude-haiku-5-5' } } }).settings;
  const { calls } = await runWith(agents);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].opts.model, 'claude-haiku-5-5');
  assert.ok(!calls[0].system.includes('CODER-ONLY'));
  assert.equal(calls[1].opts.model, 'claude-opus-5-5');
  assert.ok(calls[1].system.includes('CODER-ONLY'));
  assert.ok(!calls[2].system.includes('CODER-ONLY'));
  assert.equal(calls[2].opts.model, 'claude-sonnet-5-5');
});

test('the default settings make exactly the calls the pipeline always made', async () => {
  const { calls, events } = await runWith(DEFAULT_SETTINGS.agents);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.system && !c.system.includes('Extra instructions')));
  assert.equal(events.at(-1).outcome, 'deployed');
});

test('usage events say which model was used, so cost can use that model\'s price', async () => {
  const { agents } = validateSettings({ agents: { planner: { model: 'claude-haiku-5-5' } } }).settings;
  const events = [];
  const replies = ['1. plan', JSON.stringify({ files: [{ path: 'test/x.test.js', content: passing }] }), '{"findings":[]}'];
  const llm = { complete: async (s, u, opts) => { opts.onUsage?.({ inputTokens: 10, outputTokens: 5 }); return replies.shift(); } };
  await runPipeline({ llm, requirement: 'Add x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true, agents });
  const usage = events.filter((e) => e.type === 'usage');
  assert.equal(usage[0].model, 'claude-haiku-5-5');
  assert.equal(usage[1].model, 'claude-sonnet-5-5');
});

test('a switched-off security reviewer is skipped, with a plain log line, and the item still reaches approval', async () => {
  const { agents } = validateSettings({ agents: { reviewer: { enabled: false } } }).settings;
  const { calls, events } = await runWith(agents);
  assert.equal(calls.length, 2, 'planner and coder only');
  assert.ok(events.some((e) => e.type === 'log' && e.stage === 'security' && /switched off/i.test(e.text)));
  assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'security' && e.status === 'done'));
  assert.ok(!events.some((e) => e.type === 'output' && e.kind === 'findings'));
  assert.ok(events.some((e) => e.type === 'gate' && e.status === 'waiting'));
  assert.equal(events.at(-1).outcome, 'deployed');
});

// ---------- the deployer opens a pull request when a deliver hook is given ----------

test('with a deliver hook, approval opens a pull request instead of the simulated deploy, and never merges', async () => {
  let given;
  const events = [];
  const deliver = async (d) => { given = d; return { number: 7, url: 'https://github.com/acme/sandbox/pull/7', branch: 'factory/x' }; };
  await runPipeline({ llm: scripted([]), requirement: 'Add x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true, deliver });
  assert.equal(given.requirement, 'Add x');
  assert.equal(given.plan, '1. add tests');
  assert.deepEqual(Object.keys(given.changes), ['test/x.test.js']);
  assert.deepEqual(given.findings, []);
  assert.equal(given.tests.failed, 0);
  const out = events.find((e) => e.type === 'output' && e.kind === 'deploy');
  assert.match(out.content, /Opened pull request #7: https:\/\/github\.com\/acme\/sandbox\/pull\/7/);
  assert.match(out.content, /not merged/i);
  assert.ok(!/simulated/i.test(out.content));
  assert.ok(events.some((e) => e.type === 'log' && e.stage === 'deployer' && /pull request/i.test(e.text)));
  assert.equal(events.at(-1).outcome, 'deployed');
});

test('a rejected item never reaches the deliver hook', async () => {
  let called = 0;
  const events = [];
  await runPipeline({ llm: scripted([]), requirement: 'Add x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => false, deliver: async () => { called++; } });
  assert.equal(called, 0);
  assert.equal(events.at(-1).outcome, 'rejected');
});

test('if the pull request cannot be opened the item fails with the reason', async () => {
  const events = [];
  await runPipeline({ llm: scripted([]), requirement: 'Add x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true, deliver: async () => { throw new Error('GitHub refused while creating the branch (HTTP 403).'); } });
  assert.ok(events.some((e) => e.type === 'error' && /GitHub refused/.test(e.message)));
  assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'deployer' && e.status === 'failed'));
  assert.equal(events.at(-1).outcome, 'failed');
});

test('without a deliver hook the deploy is the simulated one it always was', async () => {
  const events = [];
  await runPipeline({ llm: scripted([]), requirement: 'Add x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.match(events.find((e) => e.kind === 'deploy').content, /simulated/);
});
