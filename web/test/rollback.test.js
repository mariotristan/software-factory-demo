import test from 'node:test';
import assert from 'node:assert/strict';
import { invertDiff, revertEvents, canRollback, revertTitle } from '../rollback.js';
import { initialBatch, reduceBatch, addLane } from '../state.js';
import { rollbackRows } from '../summary.js';
import { auditEntries } from '../audit.js';
import { validateEvents } from '../validate.js';

const DIFF = '--- src/orders.js\n+++ src/orders.js\n-  return a;\n+  return b;\n+  // new\n\n+++ test/new.test.js\n+test();';

test('invertDiff swaps added and removed lines and keeps the file headers', () => {
  const inv = invertDiff(DIFF);
  assert.match(inv, /^--- src\/orders\.js\n\+\+\+ src\/orders\.js\n\+  return a;\n-  return b;\n-  \/\/ new/m);
  assert.ok(inv.includes('+++ test/new.test.js'));
  assert.ok(inv.includes('-test();'));
  assert.equal(invertDiff(invertDiff(DIFF)), DIFF, 'inverting twice gives the original back');
  assert.equal(invertDiff(''), '');
  assert.equal(invertDiff(undefined), '');
});

const source = () => {
  let b = initialBatch(['Discount code']);
  for (const e of [
    { at: 0, type: 'stage', stage: 'coder', status: 'done' },
    { at: 5, type: 'output', stage: 'coder', kind: 'diff', content: DIFF },
    { at: 9, type: 'output', stage: 'tester', kind: 'tests', content: '6 passed, 0 failed' },
    { at: 20, type: 'end', outcome: 'deployed' },
  ]) b = reduceBatch(b, { ...e, run: 0 });
  return b;
};

test('the revert is a complete, valid run that undoes the shipped change and waits for a person', () => {
  const lane = source().lanes[0];
  const events = revertEvents(lane);
  assert.deepEqual(validateEvents(events), []);
  assert.equal(events.at(-1).type, 'end');
  assert.equal(events.at(-1).outcome, 'deployed');
  const diff = events.find((e) => e.kind === 'diff');
  assert.equal(diff.content, invertDiff(DIFF));
  assert.match(events.find((e) => e.kind === 'plan').content, /src\/orders\.js/);
  assert.match(events.find((e) => e.kind === 'tests').content, /^6 passed, 0 failed$/);
  const gate = events.findIndex((e) => e.type === 'gate' && e.status === 'waiting');
  assert.ok(gate > 0 && events[gate + 1].status === 'approved', 'it stops at the same approval gate as any other item');
  assert.ok(events.some((e) => e.type === 'log' && e.stage === 'deployer' && /roll/i.test(e.text)));
  assert.deepEqual(events.map((e) => e.at), [...events.map((e) => e.at)].sort((a, b) => a - b));
});

test('a shipped item with no recorded diff still gets a sensible revert', () => {
  const lane = initialBatch(['X']).lanes[0];
  const events = revertEvents({ ...lane, state: { ...lane.state, outcome: 'deployed' } });
  assert.deepEqual(validateEvents(events), []);
  assert.equal(events.some((e) => e.kind === 'diff' && e.content), true);
});

test('only a shipped item can be rolled back, once, in a recorded run', () => {
  let b = source();
  assert.equal(canRollback(b, 0, 'recorded'), true);
  assert.equal(canRollback(b, 0, 'live'), false, 'live runs are not supported yet');
  assert.equal(canRollback(b, 3, 'recorded'), false, 'no such item');
  b = addLane(b, revertTitle('Discount code'), 0);
  assert.equal(canRollback(b, 0, 'recorded'), false, 'already rolled back');
  assert.equal(canRollback(b, 1, 'recorded'), false, 'a revert is not rolled back again');
  const rejected = reduceBatch(initialBatch(['R']), { type: 'end', outcome: 'rejected', run: 0 });
  assert.equal(canRollback(rejected, 0, 'recorded'), false, 'it never shipped');
});

test('addLane appends an empty item that remembers what it undoes, and events can reach it', () => {
  let b = addLane(initialBatch(['A']), 'Revert: A', 0);
  assert.equal(b.lanes.length, 2);
  assert.equal(b.lanes[1].revertOf, 0);
  assert.equal(b.lanes[1].events.length, 0);
  assert.equal(b.lanes[0].revertOf, undefined);
  b = reduceBatch(b, { at: 1, type: 'stage', stage: 'planner', status: 'running', run: 1 });
  assert.equal(b.lanes[1].state.stages.planner.status, 'running');
  assert.equal(addLane(b, 'x', 7), b, 'an unknown original is ignored');
});

test('Results lists rollbacks with the time to restore, and says when one is still going', () => {
  let b = source();
  assert.deepEqual(rollbackRows(b), []);
  b = addLane(b, 'Revert: Discount code', 0);
  assert.deepEqual(rollbackRows(b), [{ item: 'Discount code', revert: 'Revert: Discount code', seconds: null, restored: false }]);
  for (const e of [{ at: 0, type: 'stage', stage: 'planner', status: 'running' }, { at: 12000, type: 'gate', stage: 'deployer', status: 'waiting' }, { at: 14000, type: 'gate', stage: 'deployer', status: 'approved' }, { at: 15000, type: 'end', outcome: 'deployed' }]) b = reduceBatch(b, { ...e, run: 1 });
  assert.deepEqual(rollbackRows(b), [{ item: 'Discount code', revert: 'Revert: Discount code', seconds: 13, restored: true }]);
});

test('the audit trail links the revert to the item it undoes', () => {
  let b = addLane(source(), 'Revert: Discount code', 0);
  b = reduceBatch(b, { at: 0, type: 'stage', stage: 'requirement', status: 'running', run: 1 });
  const rows = auditEntries(b);
  assert.ok(rows.some((r) => r.item === 'Revert: Discount code' && /undo.*Discount code/i.test(r.action)));
});
