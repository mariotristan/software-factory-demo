import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_POLICY, validatePolicy, loadPolicy } from '../config.js';

test('the default policy is today\'s behavior', () => {
  assert.deepEqual(DEFAULT_POLICY, { maxFixes: 2, securityBlocksOn: 'high', approvals: 1, maxParallel: 4, budgetPerRequest: null, budgetPerRun: null });
  assert.deepEqual(validatePolicy({}), DEFAULT_POLICY);
  assert.notEqual(validatePolicy({}), DEFAULT_POLICY, 'a copy, so nobody can change the defaults');
});

test('valid settings override the defaults one by one', () => {
  assert.deepEqual(validatePolicy({ maxFixes: 0, securityBlocksOn: 'medium', approvals: 'auto', maxParallel: 1 }),
    { maxFixes: 0, securityBlocksOn: 'medium', approvals: 'auto', maxParallel: 1, budgetPerRequest: null, budgetPerRun: null });
  assert.deepEqual(validatePolicy({ budgetPerRequest: 0.5, budgetPerRun: 2 }), { ...DEFAULT_POLICY, budgetPerRequest: 0.5, budgetPerRun: 2 });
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
  assert.match(bad({ budgetPerRun: 0 }), /budgetPerRun must be an amount in US dollars/);
  assert.match(bad({ budgetPerRequest: 'five' }), /budgetPerRequest must be an amount/);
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

import { loadSettings, writeSettings } from '../config.js';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { DEFAULT_SETTINGS, validateSettings } from '../../web/settings.js';

test('validatePolicy leaves the agents block to loadSettings', () => {
  assert.deepEqual(validatePolicy({ agents: { coder: { model: 'claude-haiku-5-5' } } }), DEFAULT_POLICY);
});

test('loadSettings: defaults without a file; agents read from the file; a bad agent stops startup naming agent and key', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const write = (name, text) => { const f = path.join(dir, name); writeFileSync(f, text); return f; };
  assert.deepEqual(loadSettings(path.join(dir, 'none.json')), DEFAULT_SETTINGS);
  const s = loadSettings(write('ok.json', '{"maxFixes":1,"agents":{"coder":{"model":"claude-haiku-5-5","instructions":"Be brief."},"reviewer":{"enabled":false}}}'));
  assert.equal(s.policy.maxFixes, 1);
  assert.equal(s.agents.coder.model, 'claude-haiku-5-5');
  assert.equal(s.agents.reviewer.enabled, false);
  assert.throws(() => loadSettings(write('bad.json', '{"agents":{"coder":{"model":"gpt-x"}}}')), /agents\.coder\.model must be one of/);
  assert.throws(() => loadSettings(write('bad2.json', '{"agents":{"wizard":{}}}')), /"wizard" is not a known agent/);
  assert.throws(() => loadSettings(write('bad3.json', '{"agents":{"coder":{"enabled":false}}}')), /coder.*cannot be switched off/);
  assert.throws(() => loadSettings(write('broken.json', '{nope')), /not valid JSON/);
});

test('writeSettings writes only what differs, replaces the file in one step and leaves no temp file; the result loads back', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const file = path.join(dir, 'factory.config.json');
  const { settings } = validateSettings({ approvals: 2, agents: { planner: { maxTokens: 2048 } } });
  writeSettings(file, settings);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { approvals: 2, agents: { planner: { maxTokens: 2048 } } });
  assert.deepEqual(readdirSync(dir), ['factory.config.json']);
  assert.deepEqual(loadSettings(file), settings);
});

test('a failed write leaves the old file untouched', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const file = path.join(dir, 'factory.config.json');
  writeFileSync(file, '{"maxFixes":1}');
  const { settings } = validateSettings({ maxFixes: 3 });
  assert.throws(() => writeSettings(path.join(dir, 'missing-folder', 'x.json'), settings));
  assert.equal(readFileSync(file, 'utf8'), '{"maxFixes":1}');
  assert.ok(existsSync(file));
});

test('writeSettings refuses text that looks like a key or a home folder path', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const file = path.join(dir, 'factory.config.json');
  const { settings } = validateSettings({ agents: { coder: { instructions: 'use sk-ant-abcdefghijk as the key' } } });
  assert.throws(() => writeSettings(file, settings), /API key/);
  assert.equal(existsSync(file), false);
});

import { loadProviderConfig } from '../config.js';

test('loadProviderConfig: Anthropic without a file or a provider block; a bad block stops startup with a clear message', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const write = (name, text) => { const f = path.join(dir, name); writeFileSync(f, text); return f; };
  assert.deepEqual(loadProviderConfig(path.join(dir, 'none.json')), { type: 'anthropic' });
  assert.deepEqual(loadProviderConfig(write('none-block.json', '{"maxFixes":1}')), { type: 'anthropic' });
  assert.deepEqual(loadProviderConfig(write('named.json', '{"provider":{"type":"anthropic","apiKeyEnv":"MY_TEAM_KEY"}}')), { type: 'anthropic', apiKeyEnv: 'MY_TEAM_KEY' });
  assert.throws(() => loadProviderConfig(write('bad.json', '{"provider":{"type":"nope"}}')), /provider\.type must be one of: anthropic/);
  assert.throws(() => loadProviderConfig(write('key.json', '{"provider":{"type":"anthropic","apiKey":"sk-ant-abcdefghij"}}')), (e) => /environment variable/.test(e.message) && !e.message.includes('sk-ant'));
  assert.throws(() => loadProviderConfig(write('broken.json', '{nope')), /not valid JSON/);
});

test('the provider block does not disturb the rules and agents, and is checked by loadSettings only as far as it is a known key', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const file = path.join(dir, 'factory.config.json');
  writeFileSync(file, '{"maxFixes":1,"provider":{"type":"anthropic"}}');
  assert.equal(loadSettings(file).policy.maxFixes, 1);
  assert.equal(validatePolicy({ provider: { type: 'anthropic' } }).maxFixes, DEFAULT_POLICY.maxFixes);
});

test('saving the settings keeps the provider block that is already in the file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'factory-config-'));
  const file = path.join(dir, 'factory.config.json');
  writeFileSync(file, '{"maxFixes":1,"provider":{"type":"anthropic","apiKeyEnv":"MY_TEAM_KEY"}}');
  const { settings } = validateSettings({ approvals: 2 });
  writeSettings(file, settings);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { approvals: 2, provider: { type: 'anthropic', apiKeyEnv: 'MY_TEAM_KEY' } });
  assert.deepEqual(loadProviderConfig(file), { type: 'anthropic', apiKeyEnv: 'MY_TEAM_KEY' });
});
