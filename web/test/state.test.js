import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, initialBatch, reduceBatch, laneActiveMs, batchSummary, splitRequirements } from '../state.js';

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
  assert.deepEqual(s.metrics, { cycleSeconds: 42, checksPassed: 8, checksTotal: 8, fixes: 0, securityFixes: 0 });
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

// ---------- batch (parallel lanes) ----------

const ev = (at, extra = {}) => ({ at, type: 'log', stage: 'planner', text: 'x', ...extra });

test('initialBatch makes one idle lane per title', () => {
  const b = initialBatch(['a', 'b']);
  assert.equal(b.lanes.length, 2);
  assert.deepEqual(b.lanes.map((l) => l.title), ['a', 'b']);
  assert.equal(b.lanes[0].state.stages.planner.status, 'idle');
  assert.deepEqual(b.lanes[1].events, []);
});

test('reduceBatch routes events to the lane in run', () => {
  const b = reduceBatch(initialBatch(['a', 'b']), { at: 0, type: 'stage', stage: 'coder', status: 'running', run: 1 });
  assert.equal(b.lanes[1].state.stages.coder.status, 'running');
  assert.equal(b.lanes[0].state.stages.coder.status, 'idle');
  assert.equal(b.lanes[1].events.length, 1);
});

test('reduceBatch treats a missing run as lane 0', () => {
  const b = reduceBatch(initialBatch(['a', 'b']), { at: 0, type: 'stage', stage: 'coder', status: 'running' });
  assert.equal(b.lanes[0].state.stages.coder.status, 'running');
});

test('reduceBatch ignores out-of-range or non-integer run', () => {
  const before = initialBatch(['a']);
  for (const run of [1, -1, 1.5, '0', null]) {
    assert.deepEqual(reduceBatch(before, { at: 0, type: 'end', outcome: 'deployed', run }), before, String(run));
  }
});

test('reduceBatch does not mutate its input', () => {
  const before = initialBatch(['a']);
  reduceBatch(before, { at: 0, type: 'log', stage: 'planner', text: 'x', run: 0 });
  assert.deepEqual(before.lanes[0].events, []);
  assert.deepEqual(before.lanes[0].state.stages.planner.logs, []);
});

test('laneActiveMs subtracts gate waiting time', () => {
  const events = [ev(0), ev(1000), { at: 2000, type: 'gate', stage: 'deployer', status: 'waiting' },
    { at: 5000, type: 'gate', stage: 'deployer', status: 'approved' }, { at: 6000, type: 'end', outcome: 'deployed' }];
  assert.equal(laneActiveMs(events), 3000);
});

test('laneActiveMs counts a rejected gate the same way', () => {
  const events = [{ at: 1000, type: 'gate', stage: 'deployer', status: 'waiting' },
    { at: 4000, type: 'gate', stage: 'deployer', status: 'rejected' }, { at: 4000, type: 'end', outcome: 'rejected' }];
  assert.equal(laneActiveMs(events), 1000);
});

test('laneActiveMs is 0 for no events', () => assert.equal(laneActiveMs([]), 0));

const laneOf = (title, outcome, lastAt) => {
  let b = initialBatch([title]);
  if (lastAt !== undefined) b = reduceBatch(b, ev(lastAt, { run: 0 }));
  if (outcome) b = reduceBatch(b, { at: lastAt, type: 'end', outcome, run: 0 });
  return b.lanes[0];
};

test('batchSummary counts shipped stopped and running', () => {
  const batch = { lanes: [laneOf('a', 'deployed', 4000), laneOf('b', 'failed', 2000), laneOf('c', 'rejected', 3000), laneOf('d', null, 1000), laneOf('e', null)] };
  const s = batchSummary(batch);
  assert.equal(s.shipped, 1);
  assert.equal(s.stopped, 2);
  assert.equal(s.running, 1, 'a lane with no events yet is not running');
});

test('batchSummary parallel is the longest lane and sequential is the sum', () => {
  const batch = { lanes: [laneOf('a', 'deployed', 4000), laneOf('b', 'deployed', 6000), laneOf('c', 'deployed', 2000)] };
  const s = batchSummary(batch);
  assert.equal(s.parallelSeconds, 6);
  assert.equal(s.sequentialSeconds, 12);
});

test('batchSummary of an empty batch and of lanes with no events is all zeros', () => {
  const zero = { shipped: 0, stopped: 0, running: 0, parallelSeconds: 0, sequentialSeconds: 0 };
  assert.deepEqual(batchSummary({ lanes: [] }), zero);
  assert.deepEqual(batchSummary(initialBatch(['a', 'b'])), zero);
});

test('splitRequirements trims and drops blank lines', () => {
  assert.deepEqual(splitRequirements('  one \n\n two\r\n   \nthree'), ['one', 'two', 'three']);
  assert.deepEqual(splitRequirements(''), []);
});

test('a lane rejected at the gate keeps its working time when local events reuse the last timestamp', () => {
  const events = [ev(0), ev(9000), { at: 10000, type: 'gate', stage: 'deployer', status: 'waiting' },
    { at: 10000, type: 'gate', stage: 'deployer', status: 'rejected' }, { at: 10000, type: 'end', outcome: 'rejected' }];
  assert.equal(laneActiveMs(events), 10000);
});

import { blockedLanes, initialBatch as ib2, reduceBatch as rb2 } from '../state.js';

const found = { at: 1, type: 'conflict', status: 'found', runs: [0, 1], files: ['src/orders.js'], details: [{ run: 0, snippet: 'a' }, { run: 1, snippet: 'b' }] };
const atGate = (b, run) => rb2(b, { at: 1, type: 'gate', stage: 'deployer', status: 'waiting', run });

test('a conflict event is stored on the batch and never touches a lane', () => {
  let b = ib2(['A', 'B']);
  b = rb2(b, found);
  assert.equal(b.conflicts.length, 1);
  assert.equal(b.conflicts[0].status, 'open');
  assert.deepEqual(b.lanes.map((l) => l.events.length), [0, 0]);
});

test('lanes in an open conflict are blocked while both wait at the gate', () => {
  let b = rb2(ib2(['A', 'B', 'C']), found);
  assert.equal(blockedLanes(b).size, 0, 'neither lane is at the gate yet');
  b = atGate(atGate(b, 0), 1);
  assert.deepEqual([...blockedLanes(b)].sort(), [0, 1]);
});

test('resolving the conflict unblocks, and so does one lane leaving the gate', () => {
  let b = atGate(atGate(rb2(ib2(['A', 'B']), found), 0), 1);
  const resolved = rb2(b, { at: 2, type: 'conflict', status: 'resolved', runs: [0, 1], keep: 1 });
  assert.equal(resolved.conflicts[0].status, 'resolved');
  assert.equal(resolved.conflicts[0].keep, 1);
  assert.equal(blockedLanes(resolved).size, 0);
  const left = rb2(b, { at: 2, type: 'end', outcome: 'rejected', run: 0 });
  assert.equal(blockedLanes(left).size, 0);
});

test('conflict events with bad lane numbers are ignored', () => {
  const b = ib2(['A']);
  assert.equal(rb2(b, { ...found, runs: [0, 5] }).conflicts.length, 0);
  assert.equal(rb2(b, { type: 'conflict', status: 'found' }).conflicts.length, 0);
});

test('metrics event carries security fixes, and corrections() adds both kinds', async () => {
  const { corrections } = await import('../state.js');
  const s = reduce(initialState(), { at: 0, type: 'metrics', cycleSeconds: 9, checksPassed: 5, checksTotal: 5, fixes: 1, securityFixes: 1 });
  assert.equal(s.metrics.securityFixes, 1);
  assert.equal(corrections(s.metrics), 2);
  assert.equal(corrections(undefined), 0);
  assert.equal(corrections({ fixes: 3 }), 3);
});

import { unfinishedLanes } from '../state.js';

test('unfinishedLanes lists lanes that never reported an outcome', () => {
  let b = ib2(['A', 'B', 'C']);
  b = rb2(b, { at: 1, type: 'stage', stage: 'coder', status: 'running', run: 0 });
  b = rb2(b, { at: 2, type: 'end', outcome: 'deployed', run: 1 });
  assert.deepEqual(unfinishedLanes(b), [0, 2]);
  assert.deepEqual(unfinishedLanes(rb2(rb2(rb2(ib2(['A']), { at: 1, type: 'end', outcome: 'failed', run: 0 }), { at: 2, type: 'log', stage: 'coder', text: 'x', run: 0 }), { at: 3, type: 'end', outcome: 'deployed', run: 0 })), []);
});

test('a merged lane counts as shipped (its change went out inside the merged one)', () => {
  let b = ib2(['A', 'B']);
  b = rb2(b, { at: 1, type: 'end', outcome: 'deployed', run: 0 });
  b = rb2(b, { at: 2, type: 'end', outcome: 'merged', run: 1 });
  const s = batchSummary(b);
  assert.equal(s.shipped, 2);
  assert.equal(s.stopped, 0);
});

test('merging keeps both lanes blocked until it finishes, and a failed merge reopens the choice', () => {
  let b = atGate(atGate(rb2(ib2(['A', 'B']), found), 0), 1);
  b = rb2(b, { at: 2, type: 'conflict', status: 'merging', runs: [0, 1] });
  assert.equal(b.conflicts[0].status, 'merging');
  assert.deepEqual([...blockedLanes(b)].sort(), [0, 1]);
  const failed = rb2(b, { at: 3, type: 'conflict', status: 'merge-failed', runs: [0, 1], reason: 'tests failed' });
  assert.equal(failed.conflicts[0].status, 'open');
  assert.equal(failed.conflicts[0].note, 'tests failed');
  const ok = rb2(b, { at: 3, type: 'conflict', status: 'resolved', runs: [0, 1], keep: 'merged' });
  assert.equal(ok.conflicts[0].status, 'resolved');
  assert.equal(ok.conflicts[0].keep, 'merged');
  assert.equal(blockedLanes(ok).size, 0);
});

// ---------- conflicts with work that already shipped ----------

const foundShipped = { at: 5, type: 'conflict', status: 'found', runs: [0, 1], shipped: 0, files: ['src/a.js'], details: [{ run: 0, snippet: 'a' }, { run: 1, snippet: 'b' }] };

test('a conflict with shipped work blocks only the lane still waiting', () => {
  let b = rb2(ib2(['A', 'B']), { at: 1, type: 'end', outcome: 'deployed', run: 0 });
  b = atGate(b, 1);
  b = rb2(b, foundShipped);
  assert.equal(b.conflicts[0].shipped, 0);
  assert.deepEqual([...blockedLanes(b)], [1]);
  const resolved = rb2(b, { at: 6, type: 'conflict', status: 'resolved', runs: [0, 1], keep: 'rebased' });
  assert.equal(blockedLanes(resolved).size, 0);
});

test('a shipped conflict stops blocking when the waiting lane is rejected', () => {
  let b = atGate(rb2(ib2(['A', 'B']), { at: 1, type: 'end', outcome: 'deployed', run: 0 }), 1);
  b = rb2(rb2(b, foundShipped), { at: 7, type: 'end', outcome: 'rejected', run: 1 });
  assert.equal(blockedLanes(b).size, 0);
});

// ---------- early overlap warnings ----------

const warn = { at: 3, type: 'conflict', status: 'warning', runs: [0, 1], reason: 'Both plans change how shipping is calculated.' };

test('an overlap warning is kept on the batch, once per pair, and blocks nothing', () => {
  let b = rb2(ib2(['A', 'B']), warn);
  b = rb2(b, warn);
  assert.equal(b.warnings.length, 1);
  assert.deepEqual(b.warnings[0].runs, [0, 1]);
  assert.match(b.warnings[0].reason, /shipping/);
  assert.equal(b.conflicts.length, 0);
  assert.equal(blockedLanes(atGate(atGate(b, 0), 1)).size, 0, 'a warning never blocks approval');
});

test('overlap warnings with bad lane numbers are ignored', () => {
  assert.equal(rb2(ib2(['A']), { ...warn, runs: [0, 4] }).warnings.length, 0);
  assert.equal(rb2(ib2(['A', 'B']), { type: 'conflict', status: 'warning' }).warnings.length, 0);
});

test('a stopped lane counts as stopped in the summary and is not unfinished', () => {
  let b = ib2(['A', 'B']);
  b = rb2(b, { at: 1, type: 'end', outcome: 'stopped', run: 1 });
  b = rb2(b, { at: 2, type: 'end', outcome: 'deployed', run: 0 });
  assert.equal(batchSummary(b).stopped, 1);
  assert.equal(batchSummary(b).shipped, 1);
  assert.equal(unfinishedLanes(b).length, 0);
});

test('a gate that needs more than one approval shows how many it has', () => {
  let b = ib2(['A']);
  b = rb2(b, { at: 1, type: 'gate', stage: 'deployer', status: 'waiting', approvals: { have: 0, need: 2 }, run: 0 });
  assert.deepEqual(b.lanes[0].state.approvals, { have: 0, need: 2 });
  b = rb2(b, { at: 2, type: 'gate', stage: 'deployer', status: 'waiting', approvals: { have: 1, need: 2 }, run: 0 });
  assert.deepEqual(b.lanes[0].state.approvals, { have: 1, need: 2 });
  b = rb2(b, { at: 3, type: 'gate', stage: 'deployer', status: 'approved', run: 0 });
  assert.equal(b.lanes[0].state.approvals, null);
  assert.equal(rb2(ib2(['A']), { at: 1, type: 'gate', stage: 'deployer', status: 'waiting', run: 0 }).lanes[0].state.approvals, null);
});

import { requestText } from '../state.js';

test('requestText returns the request a recording starts with', () => {
  const events = [
    { at: 0, type: 'stage', stage: 'requirement', status: 'running' },
    { at: 1, type: 'log', stage: 'planner', text: 'not this' },
    { at: 2, type: 'log', stage: 'requirement', text: 'Add a discount code' },
  ];
  assert.equal(requestText(events), 'Add a discount code');
  assert.equal(requestText([]), '');
  assert.equal(requestText(undefined), '');
  assert.equal(requestText([{ type: 'log', stage: 'requirement', text: 5 }]), '');
});
