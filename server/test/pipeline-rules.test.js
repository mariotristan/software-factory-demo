import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runPipeline } from '../pipeline.js';
import { validateRules } from '../../web/rules.js';
import { reduce, initialState } from '../../web/state.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
process.env.SANDBOX_TMP = mkdtempSync(path.join(tmpdir(), 'factory-rules-test-'));

const passingTest = "import { test } from 'node:test'; test('discount works', () => {});";
const reply = (files) => JSON.stringify({ files });
const review = JSON.stringify({ findings: [] });
const base = { maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 };
const NET = { path: 'src/net.js', content: "export const get = () => fetch('http://example.test');\n" };
const TEST = { path: 'test/discount.test.js', content: passingTest };

async function go(rules, replies, { decide = true, policy = base } = {}) {
  const events = [];
  const gates = [];
  const queue = [...replies];
  const llm = { complete: async () => { if (!queue.length) throw new Error('fake llm exhausted'); return queue.shift(); } };
  await runPipeline({
    llm, requirement: 'Add a discount', srcDir: SRC, policy, rules: validateRules({ rules }),
    emit: (e) => events.push(e),
    waitForApproval: async (arg) => { gates.push(arg); return typeof decide === 'function' ? decide(arg) : decide; },
  });
  return { events, gates, left: queue.length };
}
const policyEvents = (events) => events.filter((e) => e.type === 'policy');
const outcome = (events) => events.find((e) => e.type === 'end').outcome;

test('a passing change: the rules run after the tester, report passed, and the gate is the usual approval', async () => {
  const { events, gates } = await go([{ id: 'net', check: 'noNetwork' }], ['plan', reply([TEST]), review]);
  const order = events.filter((e) => e.type === 'policy' || (e.type === 'stage' && e.status === 'done')).map((e) => e.type === 'policy' ? `policy:${e.status}` : e.stage);
  assert.deepEqual(order.slice(0, 5), ['requirement', 'planner', 'coder', 'tester', 'policy:passed']);
  assert.equal(policyEvents(events)[0].rules, 1);
  assert.equal(gates.length, 1);
  assert.equal(gates[0].kind, undefined, 'only the approval gate was raised');
  assert.equal(outcome(events), 'deployed');
});

test('no rules: no policy events at all, as before', async () => {
  const { events } = await go([], ['plan', reply([TEST]), review]);
  assert.equal(policyEvents(events).length, 0);
});

test('a "fix" violation goes back to the coder, and the fixed code is checked again', async () => {
  const { events, gates, left } = await go([{ id: 'net', check: 'noNetwork', onViolation: 'fix' }], ['plan', reply([TEST, NET]), reply([{ path: 'src/net.js', content: 'export const get = () => 1;\n' }]), review]);
  const checks = policyEvents(events);
  assert.deepEqual(checks.map((e) => e.status), ['violated', 'passed']);
  assert.deepEqual(checks[0].violations.map((v) => [v.rule, v.file, v.line, v.onViolation]), [['net', 'src/net.js', 1, 'fix']]);
  assert.ok(events.some((e) => e.type === 'log' && /policy rule was broken.*attempt 1 of 2/.test(e.text)));
  assert.equal(gates.length, 1);
  assert.equal(gates[0].kind, undefined);
  assert.equal(left, 0);
  assert.equal(outcome(events), 'deployed');
});

test('a "fix" violation still broken after maxFixes stops at the policy gate', async () => {
  const { events, gates } = await go([{ id: 'net', check: 'noNetwork' }], ['plan', reply([TEST, NET]), review], { policy: { ...base, maxFixes: 0 }, decide: false });
  assert.equal(gates.length, 1);
  assert.equal(gates[0].kind, 'policy');
  assert.equal(outcome(events), 'rejected');
});

test('a "block" rule raises a policy gate without asking the coder; Stop ends the item as rejected', async () => {
  const { events, gates, left } = await go([{ id: 'net', check: 'noNetwork', onViolation: 'block' }], ['plan', reply([TEST, NET]), 'unused'], { decide: false });
  assert.equal(left, 1, 'the coder was not asked to fix');
  assert.equal(gates[0].kind, 'policy');
  const gate = events.filter((e) => e.type === 'gate');
  assert.deepEqual(gate.map((e) => [e.kind, e.status, e.decision]), [['policy', 'waiting', undefined], ['policy', 'rejected', 'stop']]);
  assert.equal(gate[0].policy.violations[0].file, 'src/net.js');
  assert.equal(outcome(events), 'rejected');
  assert.equal(events.some((e) => e.type === 'stage' && e.stage === 'deployer' && e.status === 'running'), false);
});

test('Override at the policy gate goes on to the review and the normal approval gate, and the reducer follows', async () => {
  const { events, gates } = await go([{ id: 'net', check: 'noNetwork', onViolation: 'block' }], ['plan', reply([TEST, NET]), review], { decide: true });
  assert.deepEqual(gates.map((g) => g.kind ?? 'approval'), ['policy', 'approval']);
  assert.ok(events.some((e) => e.type === 'gate' && e.kind === 'policy' && e.status === 'approved' && e.decision === 'override'));
  assert.equal(outcome(events), 'deployed');
  const state = events.reduce(reduce, initialState());
  assert.equal(state.policyCheck.status, 'violated');
  assert.equal(state.outcome, 'deployed');
});

test('the tester runs before the rules: failing tests are fixed first', async () => {
  const failing = "import { test } from 'node:test'; import assert from 'node:assert'; test('b', () => assert.equal(1, 2));";
  const { events } = await go([{ id: 'small', check: 'maxChangedFiles', max: 5 }], ['plan', reply([{ path: 'test/d.test.js', content: failing }]), reply([{ path: 'test/d.test.js', content: passingTest }]), review]);
  const i = events.findIndex((e) => e.type === 'policy');
  assert.ok(events.slice(0, i).some((e) => e.type === 'output' && e.kind === 'tests' && /1 failed/.test(e.content)));
  assert.equal(outcome(events), 'deployed');
});
