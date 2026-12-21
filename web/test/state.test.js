import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce } from '../state.js';

test('stage event updates only that stage', () => {
  const s = reduce(initialState(), { at: 0, type: 'stage', stage: 'coder', status: 'running' });
  assert.equal(s.stages.coder.status, 'running');
  assert.equal(s.stages.planner.status, 'idle');
});

test('log appends in order', () => {
  let s = initialState();
  s = reduce(s, { at: 0, type: 'log', stage: 'planner', text: 'a' });
  s = reduce(s, { at: 1, type: 'log', stage: 'planner', text: 'b' });
  assert.deepEqual(s.stages.planner.logs, ['a', 'b']);
});

test('output appends with kind', () => {
  const s = reduce(initialState(), { at: 0, type: 'output', stage: 'planner', kind: 'plan', content: 'p' });
  assert.deepEqual(s.stages.planner.outputs, [{ kind: 'plan', content: 'p' }]);
});

test('gate waiting sets gate and deployer status waiting', () => {
  const s = reduce(initialState(), { at: 0, type: 'gate', stage: 'deployer', status: 'waiting' });
  assert.equal(s.gate, 'waiting');
  assert.equal(s.stages.deployer.status, 'waiting');
});

test('end sets outcome', () => {
  const s = reduce(initialState(), { at: 0, type: 'end', outcome: 'deployed' });
  assert.equal(s.outcome, 'deployed');
});

test('error event sets error', () => {
  const s = reduce(initialState(), { at: 0, type: 'error', message: 'boom' });
  assert.equal(s.error, 'boom');
});

test('metrics event sets metrics', () => {
  const s = reduce(initialState(), { at: 0, type: 'metrics', cycleSeconds: 42, checksPassed: 8, checksTotal: 8 });
  assert.deepEqual(s.metrics, { cycleSeconds: 42, checksPassed: 8, checksTotal: 8, fixes: 0 });
});

test('unknown event type leaves state unchanged', () => {
  const before = initialState();
  assert.deepEqual(reduce(before, { at: 0, type: 'mystery' }), before);
});

test('reduce does not mutate previous state', () => {
  const before = initialState();
  reduce(before, { at: 0, type: 'log', stage: 'planner', text: 'a' });
  assert.deepEqual(before.stages.planner.logs, []);
});

test('metrics event carries the number of self-corrections', () => {
  const s = reduce(initialState(), { at: 0, type: 'metrics', cycleSeconds: 50, checksPassed: 9, checksTotal: 9, fixes: 2 });
  assert.equal(s.metrics.fixes, 2);
});

test('a failed stage can start running again (fix loop)', () => {
  let s = initialState();
  s = reduce(s, { at: 0, type: 'stage', stage: 'tester', status: 'failed' });
  s = reduce(s, { at: 1, type: 'stage', stage: 'tester', status: 'running' });
  assert.equal(s.stages.tester.status, 'running');
});
