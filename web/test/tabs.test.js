import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTab, badgeText } from '../tabs.js';

const ids = ['setup', 'run'];

test('arrow keys move between tabs and wrap around', () => {
  assert.equal(nextTab(ids, 'setup', 'ArrowRight'), 'run');
  assert.equal(nextTab(ids, 'run', 'ArrowRight'), 'setup');
  assert.equal(nextTab(ids, 'setup', 'ArrowLeft'), 'run');
  assert.equal(nextTab(ids, 'run', 'ArrowLeft'), 'setup');
});

test('Home and End jump to the first and last tab; other keys do nothing', () => {
  assert.equal(nextTab(ids, 'run', 'Home'), 'setup');
  assert.equal(nextTab(ids, 'setup', 'End'), 'run');
  assert.equal(nextTab(ids, 'setup', 'a'), null);
  assert.equal(nextTab(ids, 'nope', 'ArrowRight'), null);
});

test('the Run tab badge says how many items wait for you', () => {
  assert.equal(badgeText(0), '');
  assert.equal(badgeText(1), '1 waiting');
  assert.equal(badgeText(3), '3 waiting');
  assert.equal(badgeText(-2), '');
  assert.equal(badgeText(undefined), '');
});
