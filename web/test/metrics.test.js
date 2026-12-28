import test from 'node:test';
import assert from 'node:assert/strict';
import { initialBatch, reduceBatch, reduce, initialState } from '../state.js';
import { costUsd, deliveryMetrics, approvalWaitMs, PRICES, itemCosts, manualComparison, formatUsd } from '../metrics.js';
import { auditEntries } from '../audit.js';

test('usage events add up per lane', () => {
  let s = initialState();
  s = reduce(s, { at: 1, type: 'usage', stage: 'planner', inputTokens: 100, outputTokens: 20 });
  s = reduce(s, { at: 2, type: 'usage', stage: 'coder', inputTokens: 50, outputTokens: 5 });
  assert.deepEqual(s.usage, { inputTokens: 150, outputTokens: 25, calls: 2 });
  assert.equal(reduce(initialState(), { at: 0, type: 'usage', inputTokens: 'x', outputTokens: 1 }).usage, undefined, 'bad numbers are ignored');
});

test('costUsd multiplies tokens by the per-million rates', () => {
  assert.equal(costUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, { input: 3, output: 15 }), 18);
  assert.equal(costUsd({ inputTokens: 0, outputTokens: 0 }), 0);
  assert.ok(PRICES.input > 0 && PRICES.output > 0);
});

test('approvalWaitMs is the time between a gate waiting and its decision', () => {
  const ev = [{ at: 0, type: 'stage' }, { at: 1000, type: 'gate', status: 'waiting' }, { at: 4000, type: 'gate', status: 'approved' }];
  assert.equal(approvalWaitMs(ev), 3000);
  assert.equal(approvalWaitMs([{ at: 1, type: 'gate', status: 'waiting' }]), 0, 'still waiting counts as nothing yet');
});

const lane = (run, events) => events.map((e) => ({ ...e, run }));
const build = (...groups) => groups.flat().reduce(reduceBatch, initialBatch(['A', 'B', 'C']));

test('deliveryMetrics: lead time, failure rate, correction rate, wait and cost', () => {
  const b = build(
    lane(0, [
      { at: 0, type: 'usage', stage: 'planner', inputTokens: 1000, outputTokens: 100 },
      { at: 1000, type: 'gate', status: 'waiting' }, { at: 3000, type: 'gate', status: 'approved' },
      { at: 5000, type: 'metrics', cycleSeconds: 3, checksPassed: 1, checksTotal: 1, fixes: 1 },
      { at: 5000, type: 'end', outcome: 'deployed' }]),
    lane(1, [{ at: 0, type: 'end', outcome: 'failed' }]),
  );
  const m = deliveryMetrics(b);
  assert.equal(m.ended, 2);
  assert.equal(m.leadSeconds, 3, 'active time of the shipped item, minus the time waiting for you');
  assert.equal(m.failureRate, 0.5);
  assert.equal(m.correctionRate, 0.5);
  assert.equal(m.approvalWaitSeconds, 2);
  assert.equal(m.tokens, 1100);
  assert.ok(m.costUsd > 0);
});

test('deliveryMetrics returns nulls before anything has ended', () => {
  const m = deliveryMetrics(initialBatch(['A']));
  assert.equal(m.ended, 0);
  for (const k of ['leadSeconds', 'failureRate', 'correctionRate', 'approvalWaitSeconds']) assert.equal(m[k], null, k);
  assert.equal(m.costUsd, null, 'no usage means no cost figure');
});

test('itemCosts gives tokens, cost, active time and outcome for every item', () => {
  const b = build(
    lane(0, [
      { at: 0, type: 'usage', stage: 'planner', inputTokens: 1000, outputTokens: 100 },
      { at: 1000, type: 'gate', status: 'waiting' }, { at: 3000, type: 'gate', status: 'approved' },
      { at: 5000, type: 'end', outcome: 'deployed' }]),
    lane(1, [{ at: 0, type: 'stage', stage: 'planner' }]),
  );
  const [a, bb, c] = itemCosts(b);
  assert.deepEqual({ title: a.title, tokens: a.tokens, seconds: a.seconds, outcome: a.outcome }, { title: 'A', tokens: 1100, seconds: 3, outcome: 'deployed' });
  assert.ok(a.costUsd > 0);
  assert.equal(bb.outcome, null, 'still running');
  assert.equal(c.costUsd, null, 'an item with no model calls has no cost');
  assert.equal(c.seconds, 0);
});

test('manualComparison weighs shipped items against the manual estimate', () => {
  const b = build(
    lane(0, [{ at: 6000, type: 'end', outcome: 'deployed' }]),
    lane(1, [{ at: 6000, type: 'end', outcome: 'merged' }]),
    lane(2, [{ at: 6000, type: 'end', outcome: 'rejected' }]),
  );
  const m = manualComparison(b, 180);
  assert.equal(m.shipped, 2);
  assert.equal(m.manualMinutes, 360, 'only shipped items count as manual work avoided');
  assert.equal(m.factorySeconds, 6, 'items run in parallel, so the longest one');
  assert.equal(manualComparison(b, 0).manualMinutes, 0);
  assert.equal(manualComparison(b, -5).manualMinutes, 0, 'a bad estimate counts as zero');
  assert.equal(manualComparison(b, 'abc').manualMinutes, 0);
  assert.equal(manualComparison(initialBatch(['A']), 180).shipped, 0);
});

test('formatUsd keeps small amounts readable', () => {
  assert.equal(formatUsd(null), '—');
  assert.equal(formatUsd(0.0123), '$0.012');
  assert.equal(formatUsd(1.234), '$1.23');
});

import { costOf } from '../metrics.js';

test('usage events with a model are kept per model, and cost uses each model\'s own price', () => {
  let s = initialState();
  s = reduce(s, { at: 1, type: 'usage', stage: 'planner', model: 'claude-haiku-5-5', inputTokens: 1_000_000, outputTokens: 0 });
  s = reduce(s, { at: 2, type: 'usage', stage: 'coder', model: 'claude-opus-5-5', inputTokens: 1_000_000, outputTokens: 0 });
  s = reduce(s, { at: 3, type: 'usage', stage: 'coder', inputTokens: 1_000_000, outputTokens: 0 });
  assert.equal(s.usage.inputTokens, 3_000_000);
  assert.equal(s.usage.calls, 3);
  assert.deepEqual(s.usage.byModel, { 'claude-haiku-5-5': { inputTokens: 1_000_000, outputTokens: 0 }, 'claude-opus-5-5': { inputTokens: 1_000_000, outputTokens: 0 } });
  // haiku $1 + opus $5 + the unlabelled call at the default rate $3
  assert.equal(costOf(s.usage), 9);
});

test('usage without any model keeps its old shape and the default price', () => {
  const s = reduce(initialState(), { at: 1, type: 'usage', inputTokens: 1_000_000, outputTokens: 1_000_000 });
  assert.deepEqual(s.usage, { inputTokens: 1_000_000, outputTokens: 1_000_000, calls: 1 });
  assert.equal(costOf(s.usage), 18);
  assert.equal(costOf(undefined), 0);
});

test('an unknown model name is priced at the default rate rather than breaking the totals', () => {
  const s = reduce(initialState(), { at: 1, type: 'usage', model: 'mystery', inputTokens: 1_000_000, outputTokens: 0 });
  assert.equal(costOf(s.usage), 3);
});

test('deliveryMetrics and itemCosts use the per-model price', () => {
  const b = build(lane(0, [
    { at: 0, type: 'usage', stage: 'planner', model: 'claude-haiku-5-5', inputTokens: 1_000_000, outputTokens: 0 },
    { at: 5, type: 'end', outcome: 'deployed' }]));
  assert.equal(deliveryMetrics(b).costUsd, 1);
  assert.equal(itemCosts(b)[0].costUsd, 1);
});

import { hasUnknownPrice, costText } from '../metrics.js';

test('a model with no price is flagged, so the page can say "price unknown" instead of showing a made-up number', () => {
  assert.equal(hasUnknownPrice(undefined), false);
  assert.equal(hasUnknownPrice({ inputTokens: 5, outputTokens: 5, calls: 1 }), false, 'calls with no model use the default rates');
  const known = reduce(initialState(), { at: 1, type: 'usage', model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 1 });
  assert.equal(hasUnknownPrice(known.usage), false);
  const mixed = reduce(known, { at: 2, type: 'usage', model: 'some-other-model', inputTokens: 10, outputTokens: 1 });
  assert.equal(hasUnknownPrice(mixed.usage), true, 'one unpriced model makes the total unreliable');
});

test('deliveryMetrics and itemCosts say when a price is unknown', () => {
  const unknown = build(lane(0, [
    { at: 0, type: 'usage', stage: 'planner', model: 'some-other-model', inputTokens: 1000, outputTokens: 100 },
    { at: 5, type: 'end', outcome: 'deployed' }]));
  assert.equal(deliveryMetrics(unknown).priceUnknown, true);
  assert.equal(itemCosts(unknown)[0].priceUnknown, true);
  const known = build(lane(0, [
    { at: 0, type: 'usage', stage: 'planner', model: 'claude-haiku-5-5', inputTokens: 1000, outputTokens: 100 },
    { at: 5, type: 'end', outcome: 'deployed' }]));
  assert.equal(deliveryMetrics(known).priceUnknown, false);
  assert.equal(itemCosts(known)[0].priceUnknown, false);
});

test('costText shows the amount, a dash for no usage, or "price unknown"', () => {
  assert.equal(costText(1.234, false), '$1.23');
  assert.equal(costText(null, false), '—');
  assert.equal(costText(1.234, true), 'price unknown');
  assert.equal(costText(null, true), 'price unknown');
});

// Local models (#55): no per-token price, so never a made-up dollar amount.
const usageRun = (calls) => calls.reduce((s, c) => reduce(s, { at: 1, type: 'usage', stage: 'coder', inputTokens: 1_000_000, outputTokens: 0, ...c }), initialState());

test('an all-local run has no cost and says local', () => {
  const s = usageRun([{ provider: 'ollama', local: true, model: 'qwen' }, { provider: 'ollama', local: true, model: 'qwen' }]);
  assert.equal(s.usage.inputTokens, 2_000_000);
  assert.equal(costOf(s.usage), null);
  const batch = { lanes: [{ title: 'A', state: s, events: [] }] };
  const dm = deliveryMetrics(batch);
  assert.equal(dm.costUsd, null);
  assert.equal(dm.local, 'only');
  assert.equal(itemCosts(batch)[0].local, 'only');
  assert.equal(costText(null, false, 'only'), 'local, no per-token cost');
  assert.ok(!/\$/.test(costText(null, false, 'only')));
});

test('an all-hosted run is priced as before', () => {
  const s = usageRun([{ provider: 'anthropic' }, { provider: 'anthropic' }]);
  assert.equal(costOf(s.usage), 6);
  const dm = deliveryMetrics({ lanes: [{ title: 'A', state: s, events: [] }] });
  assert.equal(dm.costUsd, 6);
  assert.equal(dm.local, null);
});

test('a mixed run adds up only the hosted calls', () => {
  const s = usageRun([{ provider: 'anthropic' }, { provider: 'ollama', local: true, model: 'qwen' }]);
  assert.equal(s.usage.calls, 2);
  assert.equal(costOf(s.usage), 3, 'only the hosted million tokens are priced');
  const batch = { lanes: [{ title: 'A', state: s, events: [] }, { title: 'B', state: usageRun([{ provider: 'ollama', local: true }]), events: [] }] };
  const dm = deliveryMetrics(batch);
  assert.equal(dm.costUsd, 3);
  assert.equal(dm.local, 'some');
  assert.equal(itemCosts(batch)[1].local, 'only');
  assert.match(costText(3, false, 'some'), /\$3\.00 hosted, plus local calls/);
});

test('the audit trail says local instead of $0.00', () => {
  const ev = [{ at: 5, type: 'usage', stage: 'coder', provider: 'ollama', local: true, inputTokens: 10, outputTokens: 5 }];
  const rows = auditEntries({ lanes: [{ title: 'A', events: ev }] });
  assert.equal(rows.length, 1);
  assert.match(rows[0].action, /15 tokens, local, no per-token cost/);
  assert.ok(!rows[0].action.includes('$'));
});
