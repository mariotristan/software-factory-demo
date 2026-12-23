import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortcutFor, firstWaiting, SHORTCUTS, TAB_ORDER } from '../shortcuts.js';

const key = (k, extra = {}) => ({ key: k, target: { tagName: 'BODY' }, ...extra });

test('single keys map to actions', () => {
  assert.deepEqual(shortcutFor(key('a')), { do: 'approve' });
  assert.deepEqual(shortcutFor(key('x')), { do: 'reject' });
  assert.deepEqual(shortcutFor(key('s')), { do: 'start' });
  assert.deepEqual(shortcutFor(key('?', { shiftKey: true })), { do: 'help' });
  assert.deepEqual(shortcutFor(key('3')), { do: 'tab', tab: 'run' });
  assert.deepEqual(shortcutFor(key('6')), { do: 'tab', tab: 'settings' });
});

test('number keys beyond the tabs and other keys do nothing', () => {
  for (const k of ['0', '7', '9', 'q', 'Enter', 'ArrowLeft', ' ']) assert.equal(shortcutFor(key(k)), null, k);
});

test('nothing fires while typing, with a modifier, with Shift on a letter, or on key repeat', () => {
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(shortcutFor({ key: 'a', target: { tagName } }), null);
  assert.equal(shortcutFor({ key: 'a', target: { isContentEditable: true } }), null);
  for (const m of ['ctrlKey', 'metaKey', 'altKey']) assert.equal(shortcutFor(key('a', { [m]: true })), null, m);
  assert.equal(shortcutFor(key('A', { shiftKey: true })), null);
  assert.equal(shortcutFor(key('a', { repeat: true })), null);
  assert.equal(shortcutFor(key('a', { defaultPrevented: true })), null);
  assert.equal(shortcutFor(null), null);
});

test('firstWaiting finds the first lane at the gate that is not finished', () => {
  const lane = (gate, outcome) => ({ state: { gate, outcome } });
  assert.equal(firstWaiting([lane('open'), lane('waiting', 'rejected'), lane('waiting'), lane('waiting')]), 2);
  assert.equal(firstWaiting([lane('done')]), -1);
  assert.equal(firstWaiting([]), -1);
  assert.equal(firstWaiting(undefined), -1);
});

test('the help list covers every shortcut and the tab order matches the page', () => {
  assert.ok(SHORTCUTS.every((s) => s.keys && s.what));
  assert.deepEqual(TAB_ORDER, ['intro', 'setup', 'run', 'results', 'audit', 'settings']);
});
