import test from 'node:test';
import assert from 'node:assert/strict';
import { initialBatch, reduceBatch } from '../state.js';
import { auditEntries, auditCsv, auditBundle } from '../audit.js';

const lane = (run, events) => events.map((e) => ({ ...e, run }));
const build = (...groups) => groups.flat().reduce(reduceBatch, initialBatch(['A', 'B']));

const events = lane(0, [
  { at: 0, type: 'stage', stage: 'planner', status: 'running' },
  { at: 500, type: 'output', stage: 'coder', kind: 'diff', content: '+++ src/a.js\n+x\n\n+++ test/a.test.js\n+y' },
  { at: 900, type: 'output', stage: 'tester', kind: 'tests', content: '5 passed, 1 failed' },
  { at: 1000, type: 'stage', stage: 'tester', status: 'failed' },
  { at: 1500, type: 'output', stage: 'security', kind: 'findings', content: '- high: negative qty\n- low: wording' },
  { at: 2000, type: 'gate', stage: 'deployer', status: 'waiting', approvals: { have: 1, need: 2 } },
  { at: 3000, type: 'gate', stage: 'deployer', status: 'approved' },
  { at: 3500, type: 'end', outcome: 'deployed' },
]);

test('auditEntries turns events into who-did-what rows, in time order per item', () => {
  const rows = auditEntries(build(events));
  assert.ok(rows.every((r) => r.item === 'A' && typeof r.seconds === 'number' && r.actor && r.action));
  assert.deepEqual(rows.map((r) => r.seconds), [...rows.map((r) => r.seconds)].sort((a, b) => a - b));
  const text = rows.map((r) => `${r.actor}: ${r.action}`).join('\n');
  assert.match(text, /Planner agent: started/);
  assert.match(text, /Coder agent: changed src\/a\.js, test\/a\.test\.js/);
  assert.match(text, /Tester agent: 5 passed, 1 failed/);
  assert.match(text, /Tester agent: reported failures/);
  assert.match(text, /Security agent: reported 2 findings \(1 high\)/);
  assert.match(text, /Factory: waiting for a person to approve \(approval 2 of 2\)/);
  assert.match(text, /A person: approved/);
  assert.match(text, /Factory: item ended as deployed/);
});

test('a rejection, a stop and a merge are attributed to a person or the factory', () => {
  const b = build(
    lane(0, [{ at: 1, type: 'gate', stage: 'deployer', status: 'rejected' }, { at: 2, type: 'end', outcome: 'rejected' }]),
    lane(1, [{ at: 1, type: 'gate', stage: 'deployer', status: 'merged' }, { at: 2, type: 'end', outcome: 'stopped' }]),
  );
  const rows = auditEntries(b);
  assert.ok(rows.some((r) => r.item === 'A' && r.actor === 'A person' && /rejected/.test(r.action)));
  assert.ok(rows.some((r) => r.item === 'B' && /merged/.test(r.action)));
  assert.ok(rows.some((r) => r.item === 'B' && /stopped/.test(r.action)));
});

test('conflicts and early warnings appear as factory rows', () => {
  const b = build(lane(0, [{ at: 1, type: 'stage', stage: 'planner', status: 'running' }]),
    [{ at: 2, type: 'conflict', status: 'warning', runs: [0, 1], reason: 'Both plans change shipping.' }]);
  const rows = auditEntries(b);
  assert.ok(rows.some((r) => r.actor === 'Factory' && /Both plans change shipping/.test(r.action)));
});

test('an empty batch gives no rows', () => assert.deepEqual(auditEntries(initialBatch([])), []));

test('auditCsv quotes commas, quotes and newlines and starts with a header', () => {
  const csv = auditCsv([{ item: 'A, B', seconds: 1.5, actor: 'Factory', action: 'said "hi"\nbye' }]);
  const [head, ...rest] = csv.split('\n');
  assert.equal(head, 'item,seconds,actor,action');
  assert.equal(rest.join('\n'), '"A, B",1.5,Factory,"said ""hi""\nbye"');
});

test('auditBundle carries the rules in force and the rows', () => {
  const b = auditBundle(build(events), { maxFixes: 2 }, new Date('2026-01-02T03:04:05Z'));
  assert.equal(b.format, 'software-factory-audit');
  assert.equal(b.savedAt, '2026-01-02T03:04:05.000Z');
  assert.ok(Array.isArray(b.rules) && b.rules.length > 0);
  assert.ok(b.entries.length > 5);
});

test('the deployer\'s result, such as an opened pull request, is in the trail', () => {
  const b = build(lane(0, [{ at: 5, type: 'output', stage: 'deployer', kind: 'deploy', content: 'Opened pull request #7: https://github.com/acme/sandbox/pull/7. It is not merged.' }]));
  assert.ok(auditEntries(b).some((r) => r.actor === 'Deployer agent' && /Opened pull request #7/.test(r.action)));
});
