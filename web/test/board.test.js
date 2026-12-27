import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { COLUMNS, columnOf, cardOf, boardOf, durationText, moves } from '../board.js';
import { boardHtml } from '../board-ui.js';
import { stateAt } from '../scrubber.js';
import { laneStatus } from '../status.js';
import { STAGE_IDS, initialState, reduce } from '../state.js';

const dir = new URL('../recordings/', import.meta.url);
const recordings = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, data: JSON.parse(readFileSync(new URL(f, dir), 'utf8')) }))
  .filter(({ data }) => Array.isArray(data) && data.length && data.every((e) => typeof e?.type === 'string'));

const run = (...events) => events.reduce(reduce, initialState());
const stage = (id, status) => ({ type: 'stage', stage: id, status, at: 0 });

test('there are recordings to check, and the columns are the stages plus Approval, Shipped and Stopped', () => {
  assert.ok(recordings.length >= 5);
  assert.deepEqual(COLUMNS, ['request', 'planner', 'coder', 'tester', 'security', 'approval', 'shipped', 'stopped']);
});

test('column rule: not started is Request, a running stage is its own column, the gate is Approval', () => {
  assert.equal(columnOf(initialState()), 'request');
  assert.equal(columnOf(run(stage('requirement', 'running'))), 'request');
  assert.equal(columnOf(run(stage('requirement', 'done'), stage('planner', 'running'))), 'planner');
  assert.equal(columnOf(run(stage('planner', 'done'), stage('coder', 'running'))), 'coder');
  assert.equal(columnOf(run(stage('tester', 'running'))), 'tester');
  assert.equal(columnOf(run(stage('security', 'running'))), 'security');
  assert.equal(columnOf(run({ type: 'gate', status: 'waiting', at: 0 })), 'approval');
});

test('column rule: between stages a card stays where it last was; a finished item is Shipped or Stopped', () => {
  assert.equal(columnOf(run(stage('planner', 'done'))), 'planner');
  assert.equal(columnOf(run(stage('coder', 'done'), stage('tester', 'done'))), 'tester');
  assert.equal(columnOf(run({ type: 'end', outcome: 'deployed', at: 0 })), 'shipped');
  assert.equal(columnOf(run({ type: 'end', outcome: 'merged', at: 0 })), 'shipped');
  for (const outcome of ['failed', 'rejected', 'stopped']) assert.equal(columnOf(run({ type: 'end', outcome, at: 0 })), 'stopped', outcome);
});

test('column rule: when the coder is fixing after a failed test run, the later stage that started wins', () => {
  const s = run(stage('coder', 'done'), stage('tester', 'running'), stage('tester', 'failed'), stage('coder', 'running'));
  assert.equal(columnOf(s), 'coder');
});

for (const { f, data } of recordings) {
  test(`${f}: at every point the card shows the same state as the lane, in exactly one column`, () => {
    for (let n = 0; n <= data.length; n += 1) {
      const state = stateAt(data, n);
      const lane = { title: 'Item', state, events: data.slice(0, n) };
      const card = cardOf(lane, 0);
      assert.ok(COLUMNS.includes(card.column), `prefix ${n}: ${card.column}`);
      assert.deepEqual(card.status, laneStatus(state, STAGE_IDS), `prefix ${n}: same label and tone as the lane`);
      assert.equal(card.needsYou, card.status.tone === 'attention', `prefix ${n}`);
      if (card.canDecide) assert.equal(card.column, 'approval', `prefix ${n}: Approve and Reject only in Approval`);
      assert.ok(card.ms >= 0 && Number.isFinite(card.ms), `prefix ${n}`);
      const board = boardOf([lane]);
      assert.equal(board.reduce((sum, c) => sum + c.cards.length, 0), 1, `prefix ${n}: one card, in one column`);
      assert.equal(board.find((c) => c.cards.length).id, card.column, `prefix ${n}`);
    }
  });

  test(`${f}: the last state puts the card in Shipped or Stopped to match the outcome`, () => {
    const state = stateAt(data, data.length);
    if (!state.outcome) return; // a recording may end at the gate
    const expected = state.outcome === 'deployed' || state.outcome === 'merged' ? 'shipped' : 'stopped';
    assert.equal(cardOf({ title: 'x', state, events: data }, 0).column, expected);
  });
}

test('a batch keeps lane order inside each column and every item appears once', () => {
  const views = [0, 1, 2].map((i) => ({ title: `Item ${i}`, state: run(stage('coder', 'running')), events: [] }));
  const board = boardOf(views);
  assert.deepEqual(board.find((c) => c.id === 'coder').cards.map((c) => c.index), [0, 1, 2]);
  assert.equal(board.reduce((sum, c) => sum + c.cards.length, 0), 3);
});

test('time in the column counts from the event that moved the card there', () => {
  const events = [
    { type: 'stage', stage: 'requirement', status: 'running', at: 1000 },
    { type: 'stage', stage: 'planner', status: 'running', at: 4000 },
    { type: 'log', stage: 'planner', text: 'x', at: 9000 },
  ];
  const state = events.reduce(reduce, initialState());
  const card = cardOf({ title: 't', state, events }, 0);
  assert.equal(card.column, 'planner');
  assert.equal(card.ms, 5000);
});

test('durationText', () => {
  assert.equal(durationText(0), '0s');
  assert.equal(durationText(12_400), '12s');
  assert.equal(durationText(65_000), '1m 05s');
});

test('moves lists cards whose column changed, and ignores lanes not seen before', () => {
  const a = boardOf([{ title: 'A', state: run(stage('planner', 'running')), events: [] }]);
  const prev = new Map([[0, 'planner']]);
  assert.deepEqual(moves(prev, a), []);
  const b = boardOf([{ title: 'A', state: run(stage('coder', 'running')), events: [] }, { title: 'B', state: initialState(), events: [] }]);
  assert.deepEqual(moves(prev, b), [{ index: 0, title: 'A', column: 'coder' }]);
});

test('the board HTML escapes item titles, labels each column, and marks empty columns so they can be slim', () => {
  const views = [{ title: '<img src=x onerror=alert(1)>', state: run({ type: 'gate', status: 'waiting', at: 0 }), events: [] }];
  const html = boardHtml(boardOf(views));
  assert.ok(!html.includes('<img'), 'title is escaped');
  assert.ok(html.includes('&lt;img'));
  assert.equal((html.match(/class="board-col is-empty"/g) || []).length, 7, 'every column but Approval is empty');
  assert.match(html, /<ul class="board-list" aria-label="[^"]+"/);
});

test('a card says when the price of a model it used is unknown, and the board shows the words instead of a number', () => {
  const view = (model) => ({ title: 'Item', state: run(stage('planner', 'running'), { type: 'usage', at: 1, stage: 'planner', model, inputTokens: 1000, outputTokens: 100 }), events: [] });
  assert.equal(cardOf(view('claude-haiku-5-5'), 0).priceUnknown, false);
  const card = cardOf(view('some-other-model'), 0);
  assert.equal(card.priceUnknown, true);
  const html = boardHtml(boardOf([view('some-other-model')]), new Set());
  assert.match(html, /price unknown/);
  assert.doesNotMatch(html, /\$0\.0/);
});
