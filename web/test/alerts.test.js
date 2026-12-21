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

import { announcementFor } from '../alerts.js';

test('announcementFor words the moments a screen reader user needs, and stays quiet otherwise', () => {
  assert.equal(announcementFor({ type: 'gate', status: 'waiting' }, 'Discount code'), 'Discount code needs your approval.');
  assert.equal(announcementFor({ type: 'end', outcome: 'deployed' }, 'Discount code'), 'Discount code shipped.');
  assert.equal(announcementFor({ type: 'end', outcome: 'merged' }, 'Flat shipping'), 'Flat shipping was merged into the other item.');
  assert.equal(announcementFor({ type: 'end', outcome: 'failed' }, 'Orders'), 'Orders stopped before deploy.');
  assert.equal(announcementFor({ type: 'end', outcome: 'rejected' }, 'Orders'), 'Orders was stopped by you.');
  assert.equal(announcementFor({ type: 'stage', stage: 'tester', status: 'failed' }, 'Orders'), 'Orders: the tests failed. The coding agent will fix it.');
  assert.equal(announcementFor({ type: 'stage', stage: 'security', status: 'failed' }, 'Orders'), 'Orders: security found a problem.');
  assert.equal(announcementFor({ type: 'conflict', status: 'found' }, ''), 'Two items conflict. Choose which to keep, or ask an agent to merge them.');
  assert.equal(announcementFor({ type: 'conflict', status: 'resolved', keep: 'merged' }, ''), 'The conflict was resolved by merging both items.');
  for (const quiet of [{ type: 'log' }, { type: 'stage', stage: 'coder', status: 'running' }, { type: 'usage' }, null, {}]) {
    assert.equal(announcementFor(quiet, 'x'), null);
  }
});

import { soundDefault } from '../alerts.js';

test('sounds start off for people who asked for reduced motion, unless they chose otherwise', () => {
  assert.equal(soundDefault({ saved: null, reducedMotion: false }), true);
  assert.equal(soundDefault({ saved: null, reducedMotion: true }), false);
  assert.equal(soundDefault({ saved: 'on', reducedMotion: true }), true);
  assert.equal(soundDefault({ saved: 'off', reducedMotion: false }), false);
});
