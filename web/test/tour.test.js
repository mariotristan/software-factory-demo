import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TOUR, TOUR_KEY, validateTour, move, shouldAutoShow, isSeen, markSeen, canStore } from '../tour.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };

test('the tour covers request, pipeline, approval gate and results', () => {
  assert.equal(TOUR.steps.length, 4);
  assert.deepEqual(validateTour(TOUR.steps), []);
});

test('every step target exists in index.html', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  assert.deepEqual(validateTour(TOUR.steps, { ids }), []);
});

test('validateTour reports bad steps', () => {
  assert.equal(validateTour([]).length, 1);
  assert.match(validateTour([{ title: 'a' }])[0], /title and text/);
  assert.match(validateTour([{ title: 'a', text: 'b', target: 'nope' }], { ids: new Set() })[0], /nope/);
});

test('move stays inside the list', () => {
  assert.equal(move(TOUR.steps, 0, -1), 0);
  assert.equal(move(TOUR.steps, 0, 1), 1);
  assert.equal(move(TOUR.steps, 3, 1), 3);
});

test('shows on a first visit only', () => {
  assert.equal(shouldAutoShow({ seen: false }), true);
  assert.equal(shouldAutoShow({ seen: true }), false);
});

test('stays out of presenter, hands-free and opted-out pages, and when it cannot remember', () => {
  assert.equal(shouldAutoShow({ seen: false, search: '?present=1' }), false);
  assert.equal(shouldAutoShow({ seen: false, search: '?auto=1' }), false);
  assert.equal(shouldAutoShow({ seen: false, search: '?tour=0' }), false);
  assert.equal(shouldAutoShow({ seen: false, storageOk: false }), false);
});

test('markSeen remembers, and blocked storage does not throw', () => {
  const s = mem();
  assert.equal(isSeen(s), false);
  assert.equal(markSeen(s), true);
  assert.equal(s.getItem(TOUR_KEY), 'done');
  assert.equal(isSeen(s), true);
  const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  assert.equal(markSeen(bad), false);
  assert.equal(isSeen(bad), false);
  assert.equal(canStore(bad), false);
  assert.equal(canStore(s), true);
});
