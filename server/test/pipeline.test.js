import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runPipeline } from '../pipeline.js';
import { DEFAULT_SETTINGS } from '../../web/settings.js';

const SRC = new URL('../../sample-app', import.meta.url).pathname;
// Own sandbox root so parallel test files cannot change the directory count.
const TMP = mkdtempSync(path.join(tmpdir(), 'factory-pipeline-test-'));
process.env.SANDBOX_TMP = TMP;
const tmpCount = () => readdirSync(TMP).length;

const passingTest = (name = 'discount works') =>
  `import { test } from 'node:test'; test('${name}', () => {});`;
const failingTest =
  "import { test } from 'node:test'; import assert from 'node:assert'; test('broken', () => assert.equal(1, 2));";

const coderReply = (files) => JSON.stringify({ files });
const reviewReply = (findings = []) => JSON.stringify({ findings });

function fakeLlm(...replies) {
  const queue = [...replies];
  const calls = [];
  return {
    calls,
    complete: async (system, user) => { calls.push({ system, user }); if (!queue.length) throw new Error('fake llm exhausted'); return queue.shift(); },
  };
}

async function run({ replies, approve = true }) {
  const events = [];
  let asked = 0;
  const llm = fakeLlm(...replies);
  await runPipeline({
    llm,
    requirement: 'Add a discount code endpoint',
    srcDir: SRC,
    emit: (e) => events.push(e),
    waitForApproval: async () => { asked++; return approve; },
  });
  return { events, asked, calls: llm.calls };
}

const stagesOf = (events) => events.filter((e) => e.type === 'stage').map((e) => `${e.stage}:${e.status}`);
const end = (events) => events.find((e) => e.type === 'end');
const happy = () => ['1. add route\n2. add tests', coderReply([{ path: 'test/discount.test.js', content: passingTest() }]), reviewReply([{ severity: 'low', note: 'hard-coded code' }])];

test('happy path emits stages in order and ends deployed', async () => {
  const { events } = await run({ replies: happy() });
  const order = ['requirement', 'planner', 'coder', 'tester', 'security', 'deployer'];
  const doneOrder = stagesOf(events).filter((s) => s.endsWith(':done')).map((s) => s.split(':')[0]);
  assert.deepEqual(doneOrder, order);
  assert.equal(end(events).outcome, 'deployed');
  assert.ok(events.every((e) => typeof e.at === 'number'));
});

test('diff marks added lines with +', async () => {
  const { events } = await run({ replies: happy() });
  const diff = events.find((e) => e.type === 'output' && e.kind === 'diff');
  assert.match(diff.content, /\+\+\+ test\/discount\.test\.js/);
  assert.match(diff.content, /^\+.*discount works/m);
});

test('deployer does not run if gate rejects (end rejected)', async () => {
  const { events, asked } = await run({ replies: happy(), approve: false });
  assert.equal(asked, 1);
  assert.ok(events.some((e) => e.type === 'gate' && e.status === 'rejected'));
  assert.equal(stagesOf(events).includes('deployer:running'), false);
  assert.equal(end(events).outcome, 'rejected');
});

const testSummaries = (events) => events.filter((e) => e.type === 'output' && e.kind === 'tests').map((e) => e.content);

test('a failing test triggers a fix attempt and the run recovers', async () => {
  const { events, calls } = await run({
    replies: [
      'plan',
      coderReply([{ path: 'test/discount.test.js', content: failingTest }]),
      coderReply([{ path: 'test/discount.test.js', content: passingTest() }]), // the fix
      reviewReply([]),
    ],
  });
  assert.deepEqual(testSummaries(events), ['4 passed, 1 failed', '5 passed, 0 failed']);
  const s = stagesOf(events);
  const failedAt = s.indexOf('tester:failed');
  assert.ok(failedAt >= 0);
  assert.equal(s[failedAt + 1], 'coder:running', 'coder picks the failure up right after');
  assert.ok(s.indexOf('tester:running', failedAt) > failedAt, 'tester runs again after the fix');
  assert.ok(events.some((e) => e.type === 'log' && e.stage === 'coder' && /attempt 1 of 2/.test(e.text)));
  assert.match(calls[2].user, /broken/, 'fix prompt includes the failing test output');
  assert.equal(end(events).outcome, 'deployed');
  const m = events.find((e) => e.type === 'metrics');
  assert.equal(m.fixes, 1);
  assert.equal(m.checksTotal, 6);
});

test('happy path reports zero self-corrections', async () => {
  const { events } = await run({ replies: happy() });
  assert.equal(events.find((e) => e.type === 'metrics').fixes, 0);
});

test('still failing after two fix attempts ends failed without an error event', async () => {
  const before = tmpCount();
  const bad = coderReply([{ path: 'test/bad.test.js', content: failingTest }]);
  const { events, asked } = await run({ replies: ['plan', bad, bad, bad] });
  assert.equal(testSummaries(events).length, 3, 'initial run plus two fix attempts');
  const s = stagesOf(events);
  assert.ok(s.includes('tester:failed'));
  assert.equal(s.some((x) => x.startsWith('security') || x.startsWith('deployer')), false);
  assert.equal(asked, 0);
  assert.equal(events.some((e) => e.type === 'error'), false);
  assert.equal(end(events).outcome, 'failed');
  assert.equal(tmpCount(), before, 'sandbox cleaned up on failure');
  const handoff = events.filter((e) => e.type === 'log' && e.stage === 'tester').at(-1);
  assert.match(handoff.text, /after 2 fix attempts/, 'says why it stopped');
  assert.match(handoff.text, /person/, 'and who needs to look');
  assert.ok(events.indexOf(handoff) < events.indexOf(end(events)), 'before the end event');
});

test('malformed coder JSON (twice: the retry fails too) emits error and ends failed', async () => {
  const { events } = await run({ replies: ['plan', 'sorry, here is some prose', 'sorry again, still prose'] });
  assert.match(events.find((e) => e.type === 'error').message, /Coder returned invalid JSON/);
  assert.ok(stagesOf(events).includes('coder:failed'));
  assert.equal(end(events).outcome, 'failed');
});

test('coder path ../x ends failed with Unsafe path error', async () => {
  const { events } = await run({ replies: ['plan', coderReply([{ path: '../x.js', content: 'x' }])] });
  assert.match(events.find((e) => e.type === 'error').message, /Unsafe path/);
  assert.equal(end(events).outcome, 'failed');
});

test('high severity finding ends failed before the gate', async () => {
  const { events, asked } = await run({
    replies: ['plan', coderReply([{ path: 'test/discount.test.js', content: passingTest() }]), reviewReply([{ severity: 'high', note: 'sql injection' }])],
  });
  assert.ok(stagesOf(events).includes('security:failed'));
  assert.equal(asked, 0);
  assert.equal(end(events).outcome, 'failed');
});

test('metrics checksTotal counts tests plus security check', async () => {
  const { events } = await run({ replies: happy() });
  const m = events.find((e) => e.type === 'metrics');
  assert.equal(m.checksTotal, 6); // 4 baseline + 1 new test + 1 security check
  assert.equal(m.checksPassed, 6);
});

test('sandbox cleaned up on success', async () => {
  const before = tmpCount();
  await run({ replies: happy() });
  assert.equal(tmpCount(), before);
});

// ---------- security fix loop ----------

test('a medium security finding goes back to the coder, then the run recovers and deploys', async () => {
  const { events, calls } = await run({
    replies: [
      'plan',
      coderReply([{ path: 'test/discount.test.js', content: passingTest('first') }]),
      reviewReply([{ severity: 'medium', note: 'discount code is not validated' }]),
      coderReply([{ path: 'test/discount.test.js', content: passingTest('validated') }]), // the security fix
      reviewReply([]),
    ],
  });
  const s = stagesOf(events);
  assert.ok(s.includes('security:failed'), 'the first review is marked failed');
  assert.ok(s.indexOf('security:failed') < s.lastIndexOf('security:running'), 'security runs again after the fix');
  assert.equal(end(events).outcome, 'deployed');
  assert.equal(events.find((e) => e.type === 'metrics').securityFixes, 1);
  assert.equal(events.find((e) => e.type === 'metrics').fixes, 0);
  assert.match(calls[3].user, /discount code is not validated/, 'the coder sees the finding');
  assert.ok(events.some((e) => e.type === 'log' && e.stage === 'coder' && /Security found a problem/.test(e.text)));
  assert.equal(testSummaries(events).length, 2, 'tests run again after the fix');
});

test('a medium finding that survives the fix is shown and the run continues to the gate', async () => {
  const { events, asked } = await run({
    replies: [
      'plan',
      coderReply([{ path: 'test/discount.test.js', content: passingTest() }]),
      reviewReply([{ severity: 'medium', note: 'still weak' }]),
      coderReply([{ path: 'test/discount.test.js', content: passingTest('again') }]),
      reviewReply([{ severity: 'medium', note: 'still weak' }]),
    ],
  });
  assert.equal(asked, 1);
  assert.equal(end(events).outcome, 'deployed');
  assert.equal(events.filter((e) => e.type === 'output' && e.kind === 'findings').length, 2);
});

test('a high finding still stops the run immediately, and low findings never trigger a fix', async () => {
  const high = await run({ replies: ['plan', coderReply([{ path: 'test/discount.test.js', content: passingTest() }]), reviewReply([{ severity: 'high', note: 'injection' }])] });
  assert.equal(end(high.events).outcome, 'failed');
  assert.equal(high.asked, 0);
  const low = await run({ replies: happy() });
  assert.equal(low.events.find((e) => e.type === 'metrics').securityFixes, 0);
});

test('tests broken by a security fix get the normal test fix loop', async () => {
  const { events } = await run({
    replies: [
      'plan',
      coderReply([{ path: 'test/discount.test.js', content: passingTest() }]),
      reviewReply([{ severity: 'medium', note: 'weak' }]),
      coderReply([{ path: 'test/discount.test.js', content: failingTest }]), // security fix breaks a test
      coderReply([{ path: 'test/discount.test.js', content: passingTest('fixed') }]), // test fix
      reviewReply([]),
    ],
  });
  assert.equal(end(events).outcome, 'deployed');
  const m = events.find((e) => e.type === 'metrics');
  assert.equal(m.fixes, 1);
  assert.equal(m.securityFixes, 1);
});

test('an unsafe coder path stops the run before any file is read or diffed', async () => {
  const { events } = await run({
    replies: ['plan', coderReply([{ path: 'test/ok.test.js', content: passingTest() }, { path: '../../../etc/hosts', content: 'x' }])],
  });
  assert.equal(end(events).outcome, 'failed');
  assert.match(events.find((e) => e.type === 'error').message, /Unsafe path/);
  assert.equal(events.some((e) => e.type === 'output' && e.kind === 'diff'), false);
});

test('a gate that resolves "merged" ends the lane as merged, without deploying', async () => {
  const events = [];
  await runPipeline({
    llm: fakeLlm(...happy()), requirement: 'x', srcDir: SRC, emit: (e) => events.push(e),
    waitForApproval: async () => 'merged',
  });
  assert.equal(end(events).outcome, 'merged');
  assert.ok(events.some((e) => e.type === 'gate' && e.status === 'merged'));
  assert.equal(stagesOf(events).includes('deployer:running'), false);
});

test('model usage is reported as usage events tagged with the stage that asked', async () => {
  const events = [];
  const replies = happy();
  const llm = { complete: async (s, u, opts) => { opts?.onUsage?.({ inputTokens: 100, outputTokens: 10 }); return replies.shift(); } };
  await runPipeline({ llm, requirement: 'x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
  const usage = events.filter((e) => e.type === 'usage');
  assert.deepEqual(usage.map((e) => e.stage), ['planner', 'coder', 'security']);
  assert.ok(usage.every((e) => e.inputTokens === 100 && e.outputTokens === 10));
});

test('a coder reply that does not parse is asked for once more, shown in the log, and counted in the usage', async () => {
  const [plan, coder, rev] = happy();
  const replies = [plan, '{"files": [broken', coder, rev];
  const events = [];
  const llm = { complete: async (s, u, opts) => { opts?.onUsage?.({ inputTokens: 100, outputTokens: 10 }); return replies.shift(); } };
  await runPipeline({ llm, requirement: 'x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.equal(end(events).outcome, 'deployed');
  const note = events.find((e) => e.type === 'log' && /Asking once more/.test(e.text));
  assert.ok(note, 'the retry is in the log');
  assert.equal(note.stage, 'coder');
  assert.match(note.text, /^Coder's reply could not be used/);
  assert.deepEqual(events.filter((e) => e.type === 'usage').map((e) => e.stage), ['planner', 'coder', 'coder', 'security'], 'both coder calls are counted');
});

test('two bad coder replies still end the run as before', async () => {
  const { events, calls } = await run({ replies: ['1. plan', 'nope', 'still nope'] });
  assert.equal(end(events).outcome, 'failed');
  assert.equal(calls.length, 3, 'planner and two coder calls, no more');
  assert.match(events.find((e) => e.type === 'error').message, /Coder returned invalid JSON/);
});

// ---------- policy ----------

async function runWith(policy, replies, approve = true) {
  const events = [];
  const gateArgs = [];
  const llm = fakeLlm(...replies);
  await runPipeline({
    llm, requirement: 'Add a discount code endpoint', srcDir: SRC, policy,
    emit: (e) => events.push(e),
    waitForApproval: async (arg) => { gateArgs.push(arg); return approve; },
  });
  return { events, gateArgs, calls: llm.calls };
}
const base = { maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 };

test('policy maxFixes 0 ends failed on the first failing test, without asking the coder to fix', async () => {
  const { events, calls } = await runWith({ ...base, maxFixes: 0 }, ['1. plan', coderReply([{ path: 'test/d.test.js', content: failingTest }])]);
  assert.equal(end(events).outcome, 'failed');
  assert.equal(calls.length, 2, 'planner and coder only');
});

test('policy maxFixes 1 allows exactly one fix attempt', async () => {
  const bad = coderReply([{ path: 'test/d.test.js', content: failingTest }]);
  const { events, calls } = await runWith({ ...base, maxFixes: 1 }, ['1. plan', bad, bad]);
  assert.equal(end(events).outcome, 'failed');
  assert.equal(calls.length, 3, 'planner, coder, one fixer');
  assert.ok(events.some((e) => e.type === 'log' && /attempt 1 of 1/.test(e.text)));
});

test('policy securityBlocksOn medium stops the run on a medium finding, without a fix attempt', async () => {
  const replies = ['1. plan', coderReply([{ path: 'test/d.test.js', content: passingTest() }]), reviewReply([{ severity: 'medium', note: 'negative totals' }])];
  const { events, calls } = await runWith({ ...base, securityBlocksOn: 'medium' }, replies);
  assert.equal(end(events).outcome, 'failed');
  assert.equal(calls.length, 3);
  assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'security' && e.status === 'failed'));
});

test('the default policy still sends a medium finding back to the coder', async () => {
  const fixed = coderReply([{ path: 'test/d.test.js', content: passingTest('fixed') }]);
  const replies = ['1. plan', coderReply([{ path: 'test/d.test.js', content: passingTest() }]), reviewReply([{ severity: 'medium', note: 'x' }]), fixed, reviewReply([])];
  const { events } = await runWith(undefined, replies);
  assert.equal(end(events).outcome, 'deployed');
});

test('the gate is told whether the review was clean, so an auto policy can decide', async () => {
  const code = coderReply([{ path: 'test/d.test.js', content: passingTest() }]);
  assert.equal((await runWith(base, ['1. plan', code, reviewReply([])])).gateArgs[0].clean, true);
  assert.equal((await runWith(base, ['1. plan', code, reviewReply([{ severity: 'low', note: 'meh' }])])).gateArgs[0].clean, false);
});

// ---------- starting from a shipped baseline ----------

test('a baseline of shipped files is in the sandbox, in the plan, and counts as the starting point for diffs', async () => {
  const shippedOrders = `// SHIPPED VERSION\n${readFileSync(path.join(SRC, 'src/orders.js'), 'utf8')}`;
  const baseline = { 'src/marker.js': 'export const m = 1;', 'src/orders.js': shippedOrders };
  const usesMarker = "import { test } from 'node:test'; import assert from 'node:assert'; import { m } from '../src/marker.js'; test('marker', () => assert.equal(m, 1));";
  const editOrders = { path: 'src/orders.js', content: `${shippedOrders}export const added = 1;\n` };
  const events = [];
  const llm = fakeLlm('1. plan', coderReply([editOrders, { path: 'test/m.test.js', content: usesMarker }]), reviewReply([]));
  await runPipeline({ llm, requirement: 'Use the marker', srcDir: SRC, baseline, emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.match(llm.calls[0].user, /SHIPPED VERSION/, 'the planner reads the shipped code');
  assert.equal(end(events).outcome, 'deployed', 'the shipped file was present for the tests');
  const diff = events.find((e) => e.type === 'output' && e.kind === 'diff').content;
  assert.match(diff, /^\+export const added = 1;/m);
  assert.doesNotMatch(diff, /SHIPPED VERSION/, 'unchanged shipped lines are not shown as this item\'s change');
});

// ---- clarifier ----
const clarifierOn = { clarifier: { enabled: true, model: 'claude-sonnet-5-5', instructions: '', maxTokens: 4096, temperature: null } };
const withClarifier = async ({ replies, ask, agents = clarifierOn }) => {
  const events = [];
  const llm = fakeLlm(...replies);
  await runPipeline({ llm, requirement: 'Add a discount', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true, askQuestions: ask, agents: { ...DEFAULT_SETTINGS.agents, ...agents } });
  return { events, calls: llm.calls };
};

test('clarifier: a vague request pauses for answers, and the planner sees them', async () => {
  const asked = [];
  const { events, calls } = await withClarifier({
    replies: [JSON.stringify({ questions: ['Percent or fixed amount?', 'Any expiry?'] }), ...happy()],
    ask: async (qs) => { asked.push(qs); return ['Percent', 'No expiry']; },
  });
  assert.deepEqual(asked, [['Percent or fixed amount?', 'Any expiry?']]);
  const c = events.filter((e) => e.type === 'clarify');
  assert.deepEqual(c.map((e) => e.status), ['asking', 'answered']);
  assert.deepEqual(c[0].questions, ['Percent or fixed amount?', 'Any expiry?']);
  assert.deepEqual(c[1].answers, [{ question: 'Percent or fixed amount?', answer: 'Percent' }, { question: 'Any expiry?', answer: 'No expiry' }]);
  assert.match(calls[0].system, /clarif/i);
  assert.match(calls[1].user, /Percent or fixed amount\?[\s\S]*Percent/, 'the planner gets the questions and the answers');
  assert.equal(end(events).outcome, 'deployed');
});

test('clarifier: a clear request adds no step and no event', async () => {
  const { events, calls } = await withClarifier({ replies: [JSON.stringify({ questions: [] }), ...happy()], ask: async () => { throw new Error('should not ask'); } });
  assert.equal(events.filter((e) => e.type === 'clarify').length, 0);
  assert.equal(calls.length, 4);
  assert.equal(end(events).outcome, 'deployed');
});

test('clarifier: skipping carries on with the original request', async () => {
  const { events, calls } = await withClarifier({ replies: [JSON.stringify({ questions: ['Which one?'] }), ...happy()], ask: async () => null });
  assert.deepEqual(events.filter((e) => e.type === 'clarify').map((e) => e.status), ['asking', 'skipped']);
  assert.doesNotMatch(calls[1].user, /Which one\?/);
  assert.equal(end(events).outcome, 'deployed');
});

test('clarifier: off by default, so there is no extra model call', async () => {
  const { events, calls } = await withClarifier({ replies: happy(), ask: async () => ['x'], agents: {} });
  assert.equal(calls.length, 3);
  assert.equal(events.filter((e) => e.type === 'clarify').length, 0);
});

test('clarifier: a broken reply never blocks the run, and at most two questions are asked', async () => {
  const bad = await withClarifier({ replies: ['not json', ...happy()], ask: async () => ['x'] });
  assert.equal(end(bad.events).outcome, 'deployed');
  const many = await withClarifier({ replies: [JSON.stringify({ questions: ['a?', 'b?', 'c?', ''] }), ...happy()], ask: async (qs) => qs.map(() => 'ok') });
  assert.deepEqual(many.events.find((e) => e.status === 'asking').questions, ['a?', 'b?']);
});

test('usage events carry the provider when the model client names one, and stay as they were when it does not', async () => {
  const run = async (id) => {
    const events = [];
    const replies = happy();
    const llm = { ...(id ? { id } : {}), complete: async (s, u, opts) => { opts?.onUsage?.({ inputTokens: 100, outputTokens: 10 }); return replies.shift(); } };
    await runPipeline({ llm, requirement: 'x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
    return events.filter((e) => e.type === 'usage');
  };
  assert.ok((await run('anthropic')).every((e) => e.provider === 'anthropic'));
  assert.ok((await run(undefined)).every((e) => !('provider' in e)));
});

test('usage events and calls use the model the provider was configured with when the agent settings are at their default', async () => {
  const events = [];
  const replies = happy();
  const asked = [];
  const llm = { id: 'openai-compatible', defaultModel: 'gpt-4o-mini', complete: async (s, u, opts) => { asked.push(opts.model); opts?.onUsage?.({ inputTokens: 1, outputTokens: 1 }); return replies.shift(); } };
  await runPipeline({ llm, requirement: 'x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
  assert.ok(events.filter((e) => e.type === 'usage').every((e) => e.model === 'gpt-4o-mini'));
  assert.ok(asked.length > 0 && asked.every((m) => m === 'gpt-4o-mini'), 'the default Claude model name is never sent to another provider');
});

import http from 'node:http';
import { createAnthropicProvider } from '../providers/anthropic.js';

test('a failing provider call stops the run with a message, and nothing emitted contains the key', async () => {
  const KEY = 'sk-test-pipeline-leak-check-123456';
  const server = http.createServer((req, res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `echo ${KEY}` })); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const events = [];
  const logged = [];
  const origError = console.error; const origLog = console.log;
  console.error = (...a) => logged.push(a.join(' ')); console.log = (...a) => logged.push(a.join(' '));
  try {
    const llm = createAnthropicProvider({ apiKey: KEY, baseUrl: `http://127.0.0.1:${server.address().port}` });
    await runPipeline({ llm, requirement: 'x', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
  } finally { console.error = origError; console.log = origLog; server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  const err = events.find((e) => e.type === 'error');
  assert.ok(err, 'the run reports an error');
  assert.match(JSON.stringify(err), /Model API error \(HTTP 500\)/);
  assert.ok(!JSON.stringify(events).includes(KEY), 'no event contains the key');
  assert.ok(!logged.join('\n').includes(KEY), 'no log line contains the key');
});

test('usage events carry the provider, and say local only for a local provider', async () => {
  for (const [id, capabilities, local] of [['ollama', { local: true }, true], ['anthropic', { local: false }, false]]) {
    const events = [];
    const replies = happy();
    const llm = { id, capabilities, complete: async (s, u, o) => { o.onUsage?.({ inputTokens: 3, outputTokens: 2 }); return replies.shift(); } };
    await runPipeline({ llm, requirement: 'Add a discount code endpoint', srcDir: SRC, emit: (e) => events.push(e), waitForApproval: async () => true });
    const usage = events.filter((e) => e.type === 'usage');
    assert.ok(usage.length > 0);
    assert.ok(usage.every((e) => e.provider === id && (e.local === true) === local));
  }
});

// ---------- budget gate ----------

// Each call is reported as 10,000 input tokens: $0.03 at the illustrative default price.
function pricedLlm({ local = false, tokens = 10000 } = {}) {
  const queue = ['1. plan', coderReply([{ path: 'test/d.test.js', content: passingTest() }]), reviewReply([])];
  const calls = [];
  return { calls, capabilities: { local }, complete: async (system, user, opts) => { calls.push(opts); opts?.onUsage?.({ inputTokens: tokens, outputTokens: 0 }); return queue.shift(); } };
}
async function runBudget({ limits = {}, runSpent = 0, answer = true, llm = pricedLlm(), isStopped } = {}) {
  const events = [];
  const asked = [];
  const budget = { limits: { perRequest: null, perRun: null, ...limits }, run: { spent: runSpent } };
  await runPipeline({
    llm, requirement: 'Add a discount code endpoint', srcDir: SRC, budget, isStopped,
    emit: (e) => events.push(e),
    waitForApproval: async (arg) => { asked.push(arg); return arg?.kind === 'budget' ? answer : true; },
  });
  return { events, asked, budget, llm };
}
const budgetGates = (events) => events.filter((e) => e.type === 'gate' && e.kind === 'budget');

test('with no caps set there is no budget gate and every gate is an approval', async () => {
  const { events, asked } = await runBudget();
  assert.equal(budgetGates(events).length, 0);
  assert.equal(events.filter((e) => e.type === 'gate').every((e) => (e.kind ?? 'approval') === 'approval'), true);
  assert.equal(asked.length, 1);
  assert.equal(end(events).outcome, 'deployed');
});

test('the deploy gate event now says it is an approval', async () => {
  const { events } = await runBudget();
  assert.equal(events.find((e) => e.type === 'gate').kind, 'approval');
});

test('crossing the per-item cap pauses before the call that would go over, with the spend so far and an estimate of what is left', async () => {
  const { events, asked, llm } = await runBudget({ limits: { perRequest: 0.05 } });
  const [waiting] = budgetGates(events);
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.stage, 'coder');
  assert.equal(waiting.budget.scope, 'request');
  assert.equal(waiting.budget.cap, 0.05);
  assert.ok(Math.abs(waiting.budget.spent - 0.03) < 1e-9);
  assert.ok(Math.abs(waiting.budget.estimateLeft - 0.06) < 1e-9, 'this call and the reviewer at the average cost so far');
  assert.equal(asked[0].kind, 'budget');
  assert.deepEqual(asked[0].budget, waiting.budget);
  assert.equal(events.filter((e) => e.type === 'usage').length, 1 + 0 + 2, 'planner before the gate, coder and reviewer after');
  assert.equal(llm.calls.length, 3);
});

test('continue finishes the item without asking again for the same cap', async () => {
  const { events } = await runBudget({ limits: { perRequest: 0.05 }, answer: true });
  const gates = budgetGates(events);
  assert.deepEqual(gates.map((g) => `${g.status}:${g.decision ?? ''}`), ['waiting:', 'approved:continue']);
  assert.equal(end(events).outcome, 'deployed');
  const i = events.indexOf(gates[1]);
  assert.deepEqual(events.slice(i + 1).find((e) => e.type === 'stage'), { at: events[i + 1].at, type: 'stage', stage: 'coder', status: 'running' });
});

test('raising the cap for this run records the new cap and applies it to the whole run', async () => {
  const { events, budget } = await runBudget({ limits: { perRequest: 0.05 }, answer: { approved: true, cap: 1 } });
  const done = budgetGates(events)[1];
  assert.equal(done.decision, 'raise');
  assert.equal(done.budget.cap, 1);
  assert.equal(budget.limits.perRequest, 1);
  assert.equal(end(events).outcome, 'deployed');
});

test('stop ends the item as stopped by the person, and no more model calls are made', async () => {
  const { events, llm } = await runBudget({ limits: { perRequest: 0.05 }, answer: false });
  const done = budgetGates(events)[1];
  assert.equal(done.status, 'rejected');
  assert.equal(done.decision, 'stop');
  assert.equal(end(events).outcome, 'rejected');
  assert.equal(llm.calls.length, 1);
  assert.equal(events.some((e) => e.type === 'error'), false);
});

test('the per-run cap counts every item in the run, not just this one', async () => {
  const { events } = await runBudget({ limits: { perRun: 0.05 }, runSpent: 0.04 });
  const [waiting] = budgetGates(events);
  assert.equal(waiting.budget.scope, 'run');
  assert.equal(waiting.stage, 'coder');
  assert.ok(Math.abs(waiting.budget.spent - 0.07) < 1e-9);
});

test('local calls have no price, so they never trip a cap', async () => {
  const { events } = await runBudget({ limits: { perRequest: 0.001, perRun: 0.001 }, llm: pricedLlm({ local: true }) });
  assert.equal(budgetGates(events).length, 0);
  assert.equal(end(events).outcome, 'deployed');
});

test('stopping the item while it waits at a budget gate ends it as stopped', async () => {
  let stopped = false;
  const { events } = await runBudget({ limits: { perRequest: 0.05 }, answer: false, isStopped: () => stopped || (stopped = true) });
  assert.equal(end(events).outcome, 'stopped');
});
