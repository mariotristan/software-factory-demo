import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describePolicy } from '../policy.js';

const base = { maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 };

test('the default policy reads as today\'s rules, in plain language', () => {
  const lines = describePolicy(base);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /2 times/);
  assert.match(lines[1], /serious/i);
  assert.match(lines[2], /one person/i);
  assert.match(lines[3], /4 items at the same time/);
});

test('other settings change the wording', () => {
  const l = describePolicy({ maxFixes: 0, securityBlocksOn: 'medium', approvals: 2, maxParallel: 1 });
  assert.match(l[0], /does not fix|no fix/i);
  assert.match(l[1], /medium/i);
  assert.match(l[2], /two/i);
  assert.match(l[3], /one item at a time/i);
  assert.match(describePolicy({ ...base, approvals: 'auto' })[2], /automatically.*no findings|no findings.*automatically/i);
  assert.match(describePolicy({ ...base, maxFixes: 1 })[0], /1 time\b/);
});

test('a missing or odd policy falls back to the defaults', () => {
  assert.deepEqual(describePolicy(undefined), describePolicy(base));
  assert.deepEqual(describePolicy({ maxFixes: 'x' }), describePolicy(base));
});
