import test from 'node:test';
import assert from 'node:assert/strict';
import { cueFor, notificationFor, titleFor } from '../alerts.js';

test('cueFor maps events to sound cues', () => {
  assert.equal(cueFor({ type: 'stage', stage: 'coder', status: 'running' }), 'start');
  assert.equal(cueFor({ type: 'stage', stage: 'coder', status: 'done' }), 'done');
  assert.equal(cueFor({ type: 'stage', stage: 'tester', status: 'failed' }), 'fail');
  assert.equal(cueFor({ type: 'gate', status: 'waiting' }), 'attention');
  assert.equal(cueFor({ type: 'end', outcome: 'deployed' }), 'success');
  assert.equal(cueFor({ type: 'end', outcome: 'failed' }), 'stop');
  assert.equal(cueFor({ type: 'end', outcome: 'rejected' }), 'stop');
  assert.equal(cueFor({ type: 'error', message: 'x' }), 'fail');
});

test('cueFor is quiet for events that need no sound and never throws', () => {
  for (const e of [{ type: 'log', text: 'hi' }, { type: 'output' }, { type: 'metrics' }, { type: 'gate', status: 'approved' },
    { type: 'stage', status: 'idle' }, { type: 'nope' }, {}, null, undefined]) assert.equal(cueFor(e), null);
});

test('notificationFor only fires for approval and the end of a work item', () => {
  assert.deepEqual(notificationFor({ type: 'gate', status: 'waiting' }, 'Discount code'),
    { title: 'Your approval is needed', body: 'Discount code passed its checks and is waiting for you.' });
  assert.equal(notificationFor({ type: 'end', outcome: 'deployed' }, 'Discount code').title, 'Shipped');
  assert.match(notificationFor({ type: 'end', outcome: 'failed' }, 'Orders').body, /Orders/);
  assert.match(notificationFor({ type: 'end', outcome: 'rejected' }, 'Orders').title, /rejected/i);
  assert.equal(notificationFor({ type: 'stage', status: 'done' }, 'x'), null);
  assert.equal(notificationFor(null, 'x'), null);
});

test('titleFor shows how many items are waiting for you', () => {
  assert.equal(titleFor('Software factory demo', 0), 'Software factory demo');
  assert.equal(titleFor('Software factory demo', 2), '(2) Waiting for you · Software factory demo');
});

test('a conflict between two items gets the attention sound and a notification', () => {
  const found = { type: 'conflict', status: 'found', runs: [0, 1] };
  assert.equal(cueFor(found), 'attention');
  assert.equal(cueFor({ type: 'conflict', status: 'resolved', runs: [0, 1], keep: 0 }), null);
  assert.equal(notificationFor(found, 'x').title, 'Two changes conflict');
  assert.equal(notificationFor({ type: 'conflict', status: 'resolved' }, 'x'), null);
});
