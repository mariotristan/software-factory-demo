import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, initialBatch, reduceBatch } from '../state.js';
import { auditEntries } from '../audit.js';
import { announcementFor, cueFor, notificationFor } from '../alerts.js';

const asking = { at: 400, type: 'clarify', status: 'asking', questions: ['Percent or fixed?', 'Any expiry?'] };

test('the state remembers the questions while they wait, and the answers after', () => {
  let s = reduce(initialState(), asking);
  assert.deepEqual(s.clarify, { status: 'asking', questions: ['Percent or fixed?', 'Any expiry?'], answers: [] });
  s = reduce(s, { at: 900, type: 'clarify', status: 'answered', answers: [{ question: 'Percent or fixed?', answer: 'Percent' }] });
  assert.equal(s.clarify.status, 'answered');
  assert.deepEqual(s.clarify.answers, [{ question: 'Percent or fixed?', answer: 'Percent' }]);
  assert.deepEqual(s.clarify.questions, ['Percent or fixed?', 'Any expiry?']);
  assert.equal(reduce(reduce(initialState(), asking), { at: 1, type: 'clarify', status: 'skipped' }).clarify.status, 'skipped');
});

test('malformed clarify events change nothing', () => {
  const s = initialState();
  assert.equal(reduce(s, { type: 'clarify', status: 'asking', questions: 'nope' }), s);
  assert.equal(reduce(s, { type: 'clarify', status: 'bogus' }), s);
  assert.equal(reduce(s, { type: 'clarify', status: 'asking', questions: [] }), s);
});

test('clarify events land on the right lane of a batch', () => {
  let b = initialBatch(['A', 'B']);
  b = reduceBatch(b, { ...asking, run: 1 });
  assert.equal(b.lanes[1].state.clarify.status, 'asking');
  assert.equal(b.lanes[0].state.clarify, undefined);
});

test('the audit trail says who asked and who answered', () => {
  let b = initialBatch(['Discount']);
  for (const e of [asking, { at: 900, type: 'clarify', status: 'answered', answers: [{ question: 'Percent or fixed?', answer: 'Percent' }, { question: 'Any expiry?', answer: 'No' }] }]) b = reduceBatch(b, { ...e, run: 0 });
  const rows = auditEntries(b);
  assert.ok(rows.some((r) => r.actor === 'Clarifier agent' && /asked 2 questions/.test(r.action) && /Percent or fixed\?/.test(r.action)));
  assert.ok(rows.some((r) => r.actor === 'A person' && /Percent or fixed\?.*Percent/.test(r.action)));
  let skipped = initialBatch(['X']);
  skipped = reduceBatch(skipped, { ...asking, run: 0 });
  skipped = reduceBatch(skipped, { at: 5, type: 'clarify', status: 'skipped', run: 0 });
  assert.ok(auditEntries(skipped).some((r) => r.actor === 'A person' && /skipped/.test(r.action)));
});

test('alerts: a question needs attention, is announced and can notify', () => {
  assert.equal(announcementFor(asking, 'Discount'), 'Discount has a question for you.');
  assert.equal(cueFor(asking), 'attention');
  assert.match(notificationFor(asking, 'Discount').title, /question/i);
  assert.equal(announcementFor({ type: 'clarify', status: 'answered' }, 'Discount'), null);
  assert.equal(cueFor({ type: 'clarify', status: 'answered' }), null);
});
