import test from 'node:test';
import assert from 'node:assert/strict';
import { INJECTIONS, injectionKeys, injectFailure } from '../inject.js';
import { validateSteps, stepActions } from '../presenter.js';

const lanes = [
  { title: 'Discount code', events: [{ at: 0, type: 'end', outcome: 'deployed' }] },
  { title: 'Order cancellation', events: [{ at: 0, type: 'end', outcome: 'deployed' }] },
];
const recs = { 'tester-gives-up.json': [{ at: 0, type: 'end', outcome: 'failed' }], 'security-stop.json': [{ at: 0, type: 'end', outcome: 'failed' }] };

test('the failure types are listed with a plain label each, and "none" is first', () => {
  assert.equal(injectionKeys()[0], 'none');
  assert.deepEqual(injectionKeys(), ['none', 'tests', 'security', 'reject']);
  for (const k of injectionKeys()) assert.ok(INJECTIONS[k].label.length > 5);
});

test('none changes nothing and returns the same lanes', () => {
  const out = injectFailure(lanes, 'none', recs);
  assert.deepEqual(out.lanes, lanes);
  assert.equal(out.rejectLane, null);
});

test('a recorded failure replaces the first item and says so in its title; the others are untouched', () => {
  for (const [key, file] of [['tests', 'tester-gives-up.json'], ['security', 'security-stop.json']]) {
    const out = injectFailure(lanes, key, recs);
    assert.deepEqual(out.lanes[0].events, recs[file]);
    assert.match(out.lanes[0].title, /\(injected failure\)$/);
    assert.ok(!out.lanes[0].title.startsWith('Discount code'), 'the title follows the swapped-in work, not the old item');
    assert.deepEqual(out.lanes[1], lanes[1]);
    assert.equal(out.rejectLane, null);
    assert.equal(lanes[0].events[0].outcome, 'deployed', 'the input is not changed');
  }
});

test('a rejected deploy keeps the recording and names the lane to reject at its gate', () => {
  const out = injectFailure(lanes, 'reject', recs);
  assert.equal(out.rejectLane, 0);
  assert.equal(out.lanes[0].events, lanes[0].events);
  assert.equal(out.lanes[0].title, 'Discount code (injected failure)', 'the item itself is unchanged, so it keeps its name');
});

test('an unknown key, or an empty list, is a no-op rather than an error', () => {
  assert.deepEqual(injectFailure(lanes, 'bogus', recs).lanes, lanes);
  assert.deepEqual(injectFailure([], 'tests', recs).lanes, []);
});

test('a tour step can arm a failure, and a typo is caught', () => {
  const step = { title: 'Break it', target: 'run', points: ['Watch.'], inject: 'tests' };
  assert.deepEqual(stepActions(step), { inject: 'tests' });
  const ctx = { ids: new Set(['run']), scenarios: new Set(['three']) };
  assert.deepEqual(validateSteps([step], ctx), []);
  assert.match(validateSteps([{ ...step, inject: 'explode' }], ctx)[0], /unknown failure "explode"/);
  assert.match(validateSteps([{ ...step, inject: 'none' }], ctx).join(' '), /^$/);
});
