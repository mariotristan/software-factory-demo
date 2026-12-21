import test from 'node:test';
import assert from 'node:assert/strict';
import { initialBatch, reduceBatch } from '../state.js';
import { PRESETS, simulate, compare } from '../whatif.js';

const stage = (at, s, status) => ({ at, type: 'stage', stage: s, status });
const findings = (at, content) => ({ at, type: 'output', stage: 'security', kind: 'findings', content });
const lane = (run, events) => events.map((e) => ({ ...e, run }));
const build = (...groups) => groups.flat().reduce(reduceBatch, initialBatch(['clean', 'self-fix', 'medium', 'high', 'low', 'gave-up', 'rejected']));

const clean = lane(0, [findings(1, 'No high severity findings.'), { at: 2, type: 'end', outcome: 'deployed' }]);
const selfFix = lane(1, [stage(1, 'tester', 'failed'), stage(2, 'tester', 'done'), findings(3, '- low: wording'), { at: 4, type: 'end', outcome: 'deployed' }]);
const medium = lane(2, [findings(1, '- medium: not validated'), findings(2, 'No high severity findings.'), { at: 4, type: 'end', outcome: 'deployed' }]);
const high = lane(3, [findings(1, '- high: negative qty'), stage(2, 'security', 'failed'), { at: 3, type: 'end', outcome: 'failed' }]);
const lowOnly = lane(4, [findings(1, '- low: wording'), { at: 2, type: 'end', outcome: 'deployed' }]);
const gaveUp = lane(5, [stage(1, 'tester', 'failed'), stage(2, 'tester', 'failed'), stage(3, 'tester', 'failed'), { at: 4, type: 'end', outcome: 'failed' }]);
const rejected = lane(6, [findings(1, 'No high severity findings.'), { at: 2, type: 'end', outcome: 'rejected' }]);
const all = build(clean, selfFix, medium, high, lowOnly, gaveUp, rejected);
const by = (r) => Object.fromEntries(r.items.map((i) => [i.title, i]));

test('under the default rules the recorded outcomes hold', () => {
  const r = by(simulate(all, PRESETS.balanced.policy));
  assert.equal(r.clean.result, 'shipped');
  assert.equal(r['self-fix'].result, 'shipped');
  assert.equal(r.medium.result, 'shipped', 'a medium finding goes back to the coder once');
  assert.equal(r.medium.fixes, 1);
  assert.equal(r.high.result, 'stopped');
  assert.equal(r['gave-up'].result, 'stopped');
  assert.equal(r.rejected.result, 'stopped');
  assert.match(r.rejected.why, /person/i);
});

test('strict rules stop an item that needed a fix or had a medium finding, and ask for two approvals', () => {
  const sim = simulate(all, PRESETS.strict.policy);
  const r = by(sim);
  assert.equal(r['self-fix'].result, 'stopped');
  assert.match(r['self-fix'].why, /fix/);
  assert.equal(r.medium.result, 'stopped');
  assert.match(r.medium.why, /medium/);
  assert.equal(r.clean.humanApprovals, 2);
  assert.equal(r.high.humanApprovals, 0, 'a stopped item never reaches a person');
  assert.equal(sim.totals.shipped, 2, 'clean and low-only');
});

test('fast rules let a clean item ship without a person, but anything with a finding still waits', () => {
  const r = by(simulate(all, PRESETS.fast.policy));
  assert.equal(r.clean.humanApprovals, 0);
  assert.equal(r['self-fix'].humanApprovals, 1, 'it had a finding');
  assert.equal(r.high.result, 'stopped', 'serious findings always stop an item');
  assert.equal(r['gave-up'].result, 'stopped', 'if the tests never went green, no rule ships it');
});

test('items that have not finished are left out of the comparison', () => {
  const b = build(lane(0, [stage(1, 'planner', 'running')]));
  const sim = simulate(b, PRESETS.balanced.policy);
  assert.equal(sim.items[0].result, 'unfinished');
  assert.equal(sim.totals.shipped, 0);
});

test('compare puts two rule sets side by side and says what differs', () => {
  const c = compare(all, PRESETS.strict.policy, PRESETS.fast.policy);
  assert.equal(c.rows.length, 7);
  assert.ok(c.rows.some((r) => r.differs));
  assert.equal(c.rows.find((r) => r.title === 'high').differs, false);
  assert.ok(c.a.totals.shipped < c.b.totals.shipped);
});

test('presets have names and valid rules', () => {
  for (const p of Object.values(PRESETS)) {
    assert.ok(p.label && p.policy.maxFixes >= 0 && ['high', 'medium'].includes(p.policy.securityBlocksOn) && [1, 2, 'auto'].includes(p.policy.approvals));
  }
});
