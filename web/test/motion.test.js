import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedSlice, parseTestSummary, progressFraction } from '../motion.js';
import { STAGE_INFO, captionFor } from '../captions.js';
import { STAGE_IDS } from '../state.js';

test('typedSlice reveals nothing at time zero', () => assert.equal(typedSlice('hello', 0, 100), ''));
test('typedSlice reveals chars proportional to elapsed time', () => assert.equal(typedSlice('hello world', 50, 100), 'hello'));
test('typedSlice never exceeds the text', () => assert.equal(typedSlice('hi', 10_000, 100), 'hi'));
test('typedSlice treats negative elapsed as nothing yet', () => assert.equal(typedSlice('hi', -5, 100), ''));
test('typedSlice shows everything when speed is zero or infinite (animations off)', () => {
  assert.equal(typedSlice('hi there', 0, 0), 'hi there');
  assert.equal(typedSlice('hi there', 0, Infinity), 'hi there');
});

test('parseTestSummary reads passed and failed counts', () =>
  assert.deepEqual(parseTestSummary('7 passed, 0 failed'), { passed: 7, failed: 0 }));
test('parseTestSummary returns null for other text', () => assert.equal(parseTestSummary('all good'), null));

test('progressFraction is done stages over total', () => {
  assert.equal(progressFraction(['done', 'done', 'running', 'idle']), 0.5);
  assert.equal(progressFraction([]), 0);
});

test('every stage has a plain-language caption with what and why', () => {
  for (const id of STAGE_IDS) {
    assert.ok(STAGE_INFO[id]?.what?.length > 10, `${id} what`);
    assert.ok(STAGE_INFO[id]?.why?.length > 10, `${id} why`);
  }
});

const stagesWith = (testerOutputs) => ({ tester: { outputs: testerOutputs.map((content) => ({ kind: 'tests', content })) }, coder: { outputs: [] } });

test('captionFor explains self-correction for the coder after a failed test run', () => {
  const c = captionFor(stagesWith(['4 passed, 1 failed']), 'coder');
  assert.equal(c, STAGE_INFO.fix);
});

test('captionFor uses the normal coder caption when tests have not failed', () => {
  assert.equal(captionFor(stagesWith(['5 passed, 0 failed']), 'coder'), STAGE_INFO.coder);
  assert.equal(captionFor(stagesWith([]), 'coder'), STAGE_INFO.coder);
});

test('captionFor explains a failed test run on the tester stage', () => {
  assert.equal(captionFor(stagesWith(['4 passed, 1 failed']), 'tester'), STAGE_INFO.testFailed);
});

test('fix captions have what and why', () => {
  for (const k of ['fix', 'testFailed']) {
    assert.ok(STAGE_INFO[k].what.length > 10 && STAGE_INFO[k].why.length > 10, k);
  }
});

test('captionFor explains a security review that sends a finding back, and it has what and why', () => {
  const stages = { security: { status: 'failed', outputs: [{ kind: 'findings', content: '- medium: weak' }] } };
  const c = captionFor(stages, 'security');
  assert.equal(c, STAGE_INFO.securityFix);
  assert.ok(c.what.length > 10 && c.why.length > 10);
  assert.equal(captionFor({ security: { status: 'done', outputs: [] } }, 'security'), STAGE_INFO.security);
});
