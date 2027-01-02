import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GATE_KINDS, GATE_PARTS, DECISION_PARTS, gateKindOf, gateKey } from '../gates.js';
import { initialState, initialBatch, reduce, reduceBatch, blockedLanes } from '../state.js';
import { laneStatus } from '../status.js';
import { STAGE_IDS } from '../state.js';
import { cardOf, columnOf } from '../board.js';
import { auditEntries } from '../audit.js';
import { eventLabel } from '../scrubber.js';
import { narratorKey, narrationFor } from '../narrator.js';
import { announcementFor, notificationFor, cueFor } from '../alerts.js';
import { costOf } from '../metrics.js';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const en = read('../i18n/en.json');
const es = read('../i18n/es.json');

const budgetWait = { at: 2000, type: 'gate', kind: 'budget', stage: 'coder', status: 'waiting', budget: { scope: 'request', cap: 0.05, spent: 0.06, estimateLeft: 0.12 } };
const budgetOk = { at: 3000, type: 'gate', kind: 'budget', stage: 'coder', status: 'approved', decision: 'continue', budget: { scope: 'request', cap: 0.05 } };
const budgetRaised = { at: 3000, type: 'gate', kind: 'budget', stage: 'coder', status: 'approved', decision: 'raise', budget: { scope: 'request', cap: 0.2 } };
const budgetStop = { at: 3000, type: 'gate', kind: 'budget', stage: 'coder', status: 'rejected', decision: 'stop', budget: { scope: 'request', cap: 0.05 } };

test('a gate without a kind is an approval; an unknown kind is treated as one too', () => {
  assert.equal(gateKindOf({ type: 'gate', status: 'waiting' }), 'approval');
  assert.equal(gateKindOf({ kind: 'budget' }), 'budget');
  assert.equal(gateKindOf({ kind: 'nonsense' }), 'approval');
  assert.deepEqual(GATE_KINDS, ['approval', 'budget', 'policy']);
});

test('every gate kind has every text part in English and Spanish, with the same placeholders', () => {
  const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const kind of GATE_KINDS) {
    for (const part of [...GATE_PARTS, ...(kind === 'approval' ? [] : DECISION_PARTS)]) {
      const key = gateKey(kind, part);
      assert.ok(key in en, `${key} in en.json`);
      assert.ok(key in es, `${key} in es.json`);
      assert.deepEqual(holes(es[key]), holes(en[key]), key);
    }
  }
});

test('the reducer records the kind and the budget details of a waiting gate, and clears them after', () => {
  let s = reduce(initialState(), { at: 0, type: 'stage', stage: 'coder', status: 'running' });
  s = reduce(s, budgetWait);
  assert.equal(s.gate, 'waiting');
  assert.equal(s.gateKind, 'budget');
  assert.deepEqual(s.gateInfo, budgetWait.budget);
  assert.equal(s.stages.coder.status, 'waiting');
  s = reduce(s, budgetOk);
  assert.equal(s.gate, 'approved');
  assert.equal(s.gateInfo, null);
  const plain = reduce(initialState(), { at: 0, type: 'gate', stage: 'deployer', status: 'waiting' });
  assert.equal(plain.gateKind, 'approval');
});

test('the status badge, board card and column follow the gate kind', () => {
  const s = reduce(initialState(), budgetWait);
  assert.deepEqual(laneStatus(s, STAGE_IDS), { label: 'budget pause', tone: 'attention' });
  assert.equal(laneStatus(reduce(initialState(), { at: 0, type: 'gate', stage: 'deployer', status: 'waiting' }), STAGE_IDS).label, 'needs you');
  assert.equal(columnOf(s), 'approval');
  const card = cardOf({ title: 'A', state: s, events: [budgetWait] }, 0);
  assert.equal(card.gateKind, 'budget');
  assert.equal(card.needsYou, true);
  assert.equal(card.canDecide, true);
});

test('a budget gate never blocks, and is never blocked by, a code conflict', () => {
  let b = initialBatch(['A', 'B']);
  b = reduceBatch(b, { ...budgetWait, run: 0 });
  b = reduceBatch(b, { at: 1, type: 'gate', stage: 'deployer', status: 'waiting', run: 1 });
  b = reduceBatch(b, { type: 'conflict', status: 'found', runs: [0, 1], files: ['x'], details: [] });
  assert.deepEqual([...blockedLanes(b)], []);
});

test('Audit records that a budget gate happened, the spend, and what was decided', () => {
  const rows = (...evs) => auditEntries(evs.map((e) => ({ ...e, run: 0 })).reduce(reduceBatch, initialBatch(['A']))).map((r) => `${r.actor}: ${r.action}`).join('\n');
  const text = rows(budgetWait, budgetOk);
  assert.match(text, /Factory: budget pause: \$0\.060 spent of the \$0\.050 cap for this item/);
  assert.match(text, /about \$0\.12 more needed/);
  assert.match(text, /illustrative/);
  assert.match(text, /A person: continued past the budget/);
  assert.match(rows(budgetWait, budgetRaised), /A person: raised the cap to \$0\.20 and continued/);
  assert.match(rows(budgetWait, budgetStop), /A person: stopped the item at the budget/);
  // An ordinary approval still reads as before.
  assert.match(rows({ at: 0, type: 'gate', stage: 'deployer', status: 'waiting' }), /waiting for a person to approve/);
});

test('scrubber, narrator, alerts and sounds all name a budget pause, and approvals are unchanged', () => {
  assert.equal(eventLabel(budgetWait), 'Budget pause');
  assert.equal(eventLabel({ type: 'gate', status: 'waiting' }), 'Approval needed');
  assert.equal(narratorKey(budgetWait), 'gate-budget:waiting');
  assert.equal(narratorKey({ type: 'gate', status: 'waiting' }), 'gate:waiting');
  assert.match(narrationFor(budgetWait, { title: 'A', state: initialState() }), /^A: /);
  assert.match(announcementFor(budgetWait, 'A'), /A .*budget/i);
  assert.match(announcementFor({ type: 'gate', status: 'waiting' }, 'A'), /needs your approval/);
  assert.match(notificationFor(budgetWait, 'A').title, /budget/i);
  assert.equal(cueFor(budgetWait), 'attention');
});

test('local calls add nothing to the spend a gate reports', () => {
  const s = reduce(reduce(initialState(), { type: 'usage', inputTokens: 1000, outputTokens: 1000, local: true, model: 'm' }), { type: 'usage', inputTokens: 1000, outputTokens: 0, model: 'claude-sonnet-5-5' });
  assert.equal(costOf(s.usage), 0.003);
});
