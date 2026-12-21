import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runPipeline } from '../pipeline.js';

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
  return { complete: async () => { if (!queue.length) throw new Error('fake llm exhausted'); return queue.shift(); } };
}

async function run({ replies, approve = true }) {
  const events = [];
  let asked = 0;
  await runPipeline({
    llm: fakeLlm(...replies),
    requirement: 'Add a discount code endpoint',
    srcDir: SRC,
    emit: (e) => events.push(e),
    waitForApproval: async () => { asked++; return approve; },
  });
  return { events, asked };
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

test('failing tests end failed and skip security and deployer', async () => {
  const before = tmpCount();
  const { events, asked } = await run({
    replies: ['plan', coderReply([{ path: 'test/bad.test.js', content: failingTest }])],
  });
  const s = stagesOf(events);
  assert.ok(s.includes('tester:failed'));
  assert.equal(s.some((x) => x.startsWith('security') || x.startsWith('deployer')), false);
  assert.equal(asked, 0);
  assert.equal(end(events).outcome, 'failed');
  assert.equal(tmpCount(), before, 'sandbox cleaned up on failure');
});

test('malformed coder JSON emits error and ends failed', async () => {
  const { events } = await run({ replies: ['plan', 'sorry, here is some prose'] });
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
