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

import { clampVolume, isMuteKey, groupNotifications, createNotifier } from '../alerts.js';

test('clampVolume keeps the volume between 0 and 1 and falls back to a gentle default', () => {
  assert.equal(clampVolume(0.4), 0.4);
  assert.equal(clampVolume(5), 1);
  assert.equal(clampVolume(-1), 0);
  assert.equal(clampVolume('abc'), 0.6);
  assert.equal(clampVolume(null), 0.6);
});

test('M mutes, but not while typing and not with a modifier', () => {
  const key = (k, extra = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, target: { tagName: 'BODY', isContentEditable: false }, ...extra });
  assert.equal(isMuteKey(key('m')), true);
  assert.equal(isMuteKey(key('M')), true);
  assert.equal(isMuteKey(key('x')), false);
  assert.equal(isMuteKey(key('m', { metaKey: true })), false);
  assert.equal(isMuteKey(key('m', { target: { tagName: 'TEXTAREA' } })), false);
  assert.equal(isMuteKey(key('m', { target: { tagName: 'SELECT' } })), false);
  assert.equal(isMuteKey(key('m', { target: { tagName: 'DIV', isContentEditable: true } })), false);
});

test('groupNotifications turns a burst into one sentence per kind', () => {
  const approval = (t) => ({ title: 'Your approval is needed', body: `${t} passed its checks and is waiting for you.`, kind: 'approval', item: t });
  const done = (t) => ({ title: 'Shipped', body: `${t} was approved and deployed.`, kind: 'end', item: t });
  assert.deepEqual(groupNotifications([approval('A')]), [approval('A')]);
  const grouped = groupNotifications([approval('A'), approval('B'), approval('C')]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].title, '3 items need your approval');
  assert.match(grouped[0].body, /A, B and C/);
  const mixed = groupNotifications([approval('A'), approval('B'), done('C')]);
  assert.equal(mixed.length, 2);
  assert.deepEqual(groupNotifications([]), []);
});

test('the notifier sends the first at once and groups the rest of the burst into one more', () => {
  const sent = [];
  const timers = [];
  let t = 0;
  const n = createNotifier({ send: (x) => sent.push(x), windowMs: 5000, now: () => t, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  const approval = (item) => ({ title: 'Your approval is needed', body: `${item} passed`, kind: 'approval', item });
  n.push(approval('A'));
  assert.equal(sent.length, 1);
  n.push(approval('B')); n.push(approval('C'));
  assert.equal(sent.length, 1, 'held back inside the window');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 5000);
  t = 5000; timers[0].fn();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].title, '2 items need your approval');
  t = 20000;
  n.push(approval('D'));
  assert.equal(sent.length, 3, 'a quiet period resets the window');
});

test('an overlap warning is announced as a heads-up, with no sound', () => {
  const w = { type: 'conflict', status: 'warning', runs: [0, 1], reason: 'x' };
  assert.equal(announcementFor(w, ''), 'Heads up: two items may change the same code.');
  assert.equal(cueFor(w), null);
});
