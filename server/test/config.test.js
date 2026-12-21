import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_POLICY, validatePolicy, loadPolicy } from '../config.js';

test('the default policy is today\'s behavior', () => {
  assert.deepEqual(DEFAULT_POLICY, { maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4 });
  assert.deepEqual(validatePolicy({}), DEFAULT_POLICY);
  assert.notEqual(validatePolicy({}), DEFAULT_POLICY, 'a copy, so nobody can change the defaults');
});

test('valid settings override the defaults one by one', () => {
  assert.deepEqual(validatePolicy({ maxFixes: 0, securityBlocksOn: 'medium', approvals: 'auto', maxParallel: 1 }),
    { maxFixes: 0, securityBlocksOn: 'medium', approvals: 'auto', maxParallel: 1 });
  assert.equal(validatePolicy({ approvals: 2 }).approvals, 2);
});

test('invalid settings fail with a message naming the setting and the allowed values', () => {
  const bad = (cfg) => { try { validatePolicy(cfg); } catch (e) { return e.message; } return ''; };
  assert.match(bad({ maxFixes: -1 }), /maxFixes.*0 to 5/);
  assert.match(bad({ maxFixes: 1.5 }), /maxFixes/);
  assert.match(bad({ securityBlocksOn: 'low' }), /securityBlocksOn.*"high" or "medium"/);
  assert.match(bad({ approvals: 3 }), /approvals.*1, 2 or "auto"/);
  assert.match(bad({ maxParallel: 0 }), /maxParallel.*1 to 4/);
  assert.match(bad({ maxParallel: 9 }), /maxParallel/);
  assert.match(bad({ colour: 'red' }), /colour.*not a known setting/);
  assert.match(bad([]), /must be a JSON object/);
  assert.match(bad(null), /must be a JSON object/);
});

test('loadPolicy: a missing file means the defaults; a broken or invalid file fails fast', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  assert.deepEqual(loadPolicy(path.join(dir, 'none.json')), DEFAULT_POLICY);
  const write = (name, text) => { const f = path.join(dir, name); writeFileSync(f, text); return f; };
  assert.equal(loadPolicy(write('ok.json', '{"maxFixes": 3}')).maxFixes, 3);
  assert.throws(() => loadPolicy(write('broken.json', '{nope')), /factory\.config\.json|not valid JSON/);
  assert.throws(() => loadPolicy(write('bad.json', '{"maxFixes": 99}')), /maxFixes/);
});
