import test from 'node:test';
import assert from 'node:assert/strict';
import { findConflicts } from '../conflicts.js';

const lane = (run, changes) => ({ run, changes });

test('two lanes that change the same file differently conflict', () => {
  const out = findConflicts([
    lane(0, { 'src/orders.js': 'a', 'test/a.test.js': 'x' }),
    lane(1, { 'src/orders.js': 'b', 'test/b.test.js': 'y' }),
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].runs, [0, 1]);
  assert.deepEqual(out[0].files, ['src/orders.js']);
  assert.deepEqual(out[0].details.map((d) => d.run), [0, 1]);
  assert.match(out[0].details[0].snippet, /a/);
});

test('identical edits, disjoint files and single lanes are not conflicts', () => {
  assert.deepEqual(findConflicts([lane(0, { 'src/a.js': 'same' }), lane(1, { 'src/a.js': 'same' })]), []);
  assert.deepEqual(findConflicts([lane(0, { 'src/a.js': '1' }), lane(1, { 'src/b.js': '2' })]), []);
  assert.deepEqual(findConflicts([lane(0, { 'src/a.js': '1' })]), []);
  assert.deepEqual(findConflicts([]), []);
});

test('three lanes report each conflicting pair once, in order', () => {
  const out = findConflicts([lane(2, { 'src/a.js': 'c' }), lane(0, { 'src/a.js': 'a' }), lane(1, { 'src/a.js': 'b' })]);
  assert.deepEqual(out.map((c) => c.runs), [[0, 1], [0, 2], [1, 2]]);
});

test('snippets are shortened so events stay small', () => {
  const big = 'x'.repeat(5000);
  const [c] = findConflicts([lane(0, { 'src/a.js': big }), lane(1, { 'src/a.js': 'y' })]);
  assert.ok(c.details[0].snippet.length <= 700);
});

const base = ['a', 'b', 'c', 'd', 'e', 'f'].join('\n');
const edit = (lines, i, text) => lines.split('\n').map((l, k) => (k === i ? text : l)).join('\n');

test('edits to different parts of the same file do not conflict', () => {
  const originals = { 'src/x.js': base };
  assert.deepEqual(findConflicts([
    { run: 0, changes: { 'src/x.js': edit(base, 0, 'A!') }, originals },
    { run: 1, changes: { 'src/x.js': edit(base, 5, 'F!') }, originals },
  ]), []);
});

test('edits to the same lines of the same file do conflict, and the snippet shows the changed lines', () => {
  const originals = { 'src/x.js': base };
  const [c] = findConflicts([
    { run: 0, changes: { 'src/x.js': edit(base, 2, 'free shipping') }, originals },
    { run: 1, changes: { 'src/x.js': edit(base, 2, 'flat shipping') }, originals },
  ]);
  assert.deepEqual(c.runs, [0, 1]);
  assert.equal(c.details[0].snippet, 'free shipping');
  assert.equal(c.details[1].snippet, 'flat shipping');
});

test('two inserts at the same point conflict; inserts far apart do not', () => {
  const originals = { 'src/x.js': base };
  const ins = (at, text) => { const l = base.split('\n'); l.splice(at, 0, text); return l.join('\n'); };
  assert.equal(findConflicts([
    { run: 0, changes: { 'src/x.js': ins(3, 'one') }, originals },
    { run: 1, changes: { 'src/x.js': ins(3, 'two') }, originals },
  ]).length, 1);
  assert.equal(findConflicts([
    { run: 0, changes: { 'src/x.js': ins(0, 'one') }, originals },
    { run: 1, changes: { 'src/x.js': ins(6, 'two') }, originals },
  ]).length, 0);
});
