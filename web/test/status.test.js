import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneStatus } from '../status.js';
import { initialState } from '../state.js';

const IDS = ['requirement', 'planner', 'coder', 'tester', 'security', 'deployer'];
const st = (patch = {}) => ({ ...initialState(), ...patch });

test('the two moments that need the person have the attention tone and their usual words', () => {
  assert.deepEqual(laneStatus(st({ gate: 'waiting' }), IDS), { label: 'needs you', tone: 'attention' });
  assert.deepEqual(laneStatus(st({ clarify: { status: 'asking', questions: ['How much?'] } }), IDS), { label: 'has a question for you', tone: 'attention' });
});

test('outcomes win over everything: shipped and merged are good, stopped ones are bad', () => {
  assert.deepEqual(laneStatus(st({ outcome: 'deployed', gate: 'waiting' }), IDS), { label: 'shipped', tone: 'good' });
  assert.equal(laneStatus(st({ outcome: 'merged' }), IDS).tone, 'good');
  for (const o of ['rejected', 'stopped', 'failed']) assert.equal(laneStatus(st({ outcome: o }), IDS).tone, 'bad', o);
  assert.equal(laneStatus(st({ outcome: 'failed' }), IDS).label, 'stopped');
  assert.equal(laneStatus(st({ outcome: 'rejected' }), IDS).label, 'stopped by you');
});

test('a running stage is active, a coder run after failing tests is fixing, and nothing yet is idle', () => {
  const running = (id, extra = {}) => { const s = st(); s.stages = { ...s.stages, [id]: { ...s.stages[id], status: 'running' }, ...extra }; return s; };
  assert.deepEqual(laneStatus(running('planner'), IDS), { label: 'planner…', tone: 'active' });
  const fixing = running('coder');
  fixing.stages.tester = { ...fixing.stages.tester, status: 'failed' };
  assert.deepEqual(laneStatus(fixing, IDS), { label: 'fixing…', tone: 'active' });
  assert.deepEqual(laneStatus(st(), IDS), { label: 'waiting', tone: 'idle' });
  const failedTests = st();
  failedTests.stages.tester = { ...failedTests.stages.tester, status: 'failed' };
  assert.deepEqual(laneStatus(failedTests, IDS), { label: 'tests failed', tone: 'bad' });
});
