import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRules, describeRules, CHECKS } from '../rules.js';
import { initialState, initialBatch, reduce, reduceBatch, STAGE_IDS } from '../state.js';
import { auditEntries, auditBundle } from '../audit.js';
import { eventLabel } from '../scrubber.js';
import { validateEvents } from '../validate.js';
import { narratorKey } from '../narrator.js';
import { announcementFor } from '../alerts.js';
import { laneStatus } from '../status.js';
import { cardOf } from '../board.js';
import { setLang } from '../i18n.js';

const good = { rules: [
  { id: 'no-network', check: 'noNetwork' },
  { id: 'tests', check: 'testsRequired', onViolation: 'block' },
  { id: 'paths', check: 'forbiddenPaths', paths: ['**/.env*', 'config/*.json'] },
  { id: 'text', check: 'forbiddenText', text: ['eval('], onViolation: 'block' },
  { id: 'small', check: 'maxChangedFiles', max: 5 },
] };

test('a good rules file is checked and gets its defaults', () => {
  const rules = validateRules(good);
  assert.equal(rules.length, 5);
  assert.equal(rules[0].onViolation, 'fix');
  assert.equal(rules[1].onViolation, 'block');
  assert.deepEqual(validateRules({ rules: [] }), []);
});

test('a bad rules file gets a clear error naming the rule', () => {
  const bad = (rule, re) => assert.throws(() => validateRules({ rules: [rule] }), re);
  bad({ id: 'x', check: 'noNetwrk' }, /Rule 1 \("x"\) uses an unknown check "noNetwrk"\. Known checks: noNetwork, testsRequired/);
  bad({ id: 'x', check: 'noNetwork', onViolation: 'ignore' }, /onViolation/);
  bad({ id: 'X y', check: 'noNetwork' }, /needs an "id"/);
  bad({ id: 'x', check: 'noNetwork', extra: 1 }, /unknown option "extra"/);
  bad({ id: 'x', check: 'forbiddenPaths' }, /"paths" must be a list/);
  bad({ id: 'x', check: 'forbiddenPaths', paths: ['../secret'] }, /relative paths/);
  bad({ id: 'x', check: 'forbiddenText', text: ['a'.repeat(500)] }, /up to 120 characters/);
  bad({ id: 'x', check: 'maxChangedFiles', max: 0 }, /"max" must be a whole number/);
  bad('nope', /Rule 1 must be an object/);
  assert.throws(() => validateRules({ rules: [{ id: 'a', check: 'noNetwork' }, { id: 'a', check: 'noNetwork' }] }), /repeats an id/);
  assert.throws(() => validateRules({ rules: [], other: 1 }), /"other" is not a known key/);
  assert.throws(() => validateRules([]), /JSON object/);
  assert.throws(() => validateRules({ rules: Array.from({ length: 31 }, (_, i) => ({ id: `r${i}`, check: 'noNetwork' })) }), /most allowed is 30/);
});

test('every check has a description in both languages', () => {
  for (const lang of ['en', 'es']) {
    setLang(lang);
    const lines = describeRules(validateRules(good));
    assert.equal(lines.length, CHECKS.length);
    assert.ok(lines.every((l) => !/rules\.(check|line|on)/.test(l)), l => l);
    assert.match(lines[2], /\.env/);
  }
  setLang('en');
});

const violation = { rule: 'no-network', check: 'noNetwork', onViolation: 'fix', file: 'src/a.js', line: 4, detail: 'the code reaches the network through fetch()' };

test('the reducer keeps the latest rules check, and old recordings have none', () => {
  let s = reduce(initialState(), { at: 1, type: 'policy', status: 'violated', rules: 2, violations: [violation] });
  assert.equal(s.policyCheck.status, 'violated');
  assert.equal(s.policyCheck.violations[0].file, 'src/a.js');
  s = reduce(s, { at: 2, type: 'policy', status: 'passed', rules: 2, violations: [] });
  assert.equal(s.policyCheck.status, 'passed');
  assert.equal(initialState().policyCheck, null);
  assert.equal(reduce(initialState(), { type: 'policy', status: 'weird' }).policyCheck, null);
});

test('a policy gate follows the shared gate code: status, board, narrator, alerts, scrubber', () => {
  const wait = { at: 5, type: 'gate', kind: 'policy', stage: 'tester', status: 'waiting', policy: { violations: [violation] } };
  const s = reduce(initialState(), wait);
  assert.equal(s.gateKind, 'policy');
  assert.equal(s.gateInfo.violations.length, 1);
  assert.equal(laneStatus(s, STAGE_IDS).label, 'policy pause');
  assert.equal(cardOf({ title: 'A', state: s, events: [wait] }, 0).needsYou, true);
  assert.equal(narratorKey(wait), 'gate-policy:waiting');
  assert.match(announcementFor(wait, 'A'), /policy rule/);
  assert.equal(eventLabel(wait), 'Policy pause');
  assert.equal(eventLabel({ type: 'policy', status: 'violated' }), 'Policy rules broken');
});

test('Audit lists which rule failed and where, and what the person decided', () => {
  const evs = [
    { at: 1, type: 'policy', status: 'violated', rules: 2, violations: [violation] },
    { at: 2, type: 'gate', kind: 'policy', stage: 'tester', status: 'waiting', policy: { violations: [violation] } },
    { at: 3, type: 'gate', kind: 'policy', stage: 'tester', status: 'approved', decision: 'override', policy: { violations: [violation] } },
    { at: 4, type: 'policy', status: 'passed', rules: 2, violations: [] },
  ].map((e) => ({ ...e, run: 0 }));
  const text = auditEntries(evs.reduce(reduceBatch, initialBatch(['A']))).map((r) => `${r.actor}: ${r.action}`).join('\n');
  assert.match(text, /Factory: policy rules broken: Rule no-network: the code reaches the network through fetch\(\) \(src\/a\.js, line 4\)/);
  assert.match(text, /Factory: policy pause:/);
  assert.match(text, /A person: overrode the policy rule and continued/);
  assert.match(text, /policy rules passed \(2\)/);
});

test('the audit bundle lists the rules in force', () => {
  const b = auditBundle(initialBatch(['A']), undefined, new Date(0), validateRules(good));
  assert.ok(b.rules.some((r) => r.startsWith('Rule no-network:')));
  assert.equal(auditBundle(initialBatch(['A']), undefined, new Date(0)).rules.some((r) => r.startsWith('Rule ')), false);
});

test('the policy event is a valid recording event', () => {
  assert.deepEqual(validateEvents([{ at: 0, type: 'policy', status: 'passed', rules: 1, violations: [] }]), []);
});
