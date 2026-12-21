import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_NAMES, OPTIONAL_AGENTS, MODELS, DEFAULT_MODEL, DEFAULT_SETTINGS, validateSettings, changedFields, MAX_INSTRUCTIONS } from '../settings.js';
import { DEFAULT_POLICY } from '../policy.js';

const errs = (input) => validateSettings(input).errors;
const paths = (input) => errs(input).map((e) => e.path);

test('defaults: today\'s rules, every agent on the default model with no extra instructions', () => {
  assert.deepEqual(DEFAULT_SETTINGS.policy, DEFAULT_POLICY);
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS.agents), AGENT_NAMES);
  for (const a of AGENT_NAMES) {
    assert.deepEqual(DEFAULT_SETTINGS.agents[a], { model: DEFAULT_MODEL, instructions: '', maxTokens: 4096, temperature: null, ...(OPTIONAL_AGENTS.includes(a) ? { enabled: true } : {}) });
  }
  assert.deepEqual(OPTIONAL_AGENTS, ['comparer', 'reviewer']);
  assert.ok(MODELS.some((m) => m.id === DEFAULT_MODEL));
  assert.deepEqual(validateSettings({}), { settings: DEFAULT_SETTINGS, errors: [] });
});

test('valid settings merge over the defaults, agent by agent', () => {
  const { settings, errors } = validateSettings({ maxFixes: 1, agents: { coder: { model: 'claude-haiku-5-5', instructions: 'Use two-space indents.' }, reviewer: { enabled: false } } });
  assert.deepEqual(errors, []);
  assert.equal(settings.policy.maxFixes, 1);
  assert.equal(settings.agents.coder.model, 'claude-haiku-5-5');
  assert.equal(settings.agents.coder.instructions, 'Use two-space indents.');
  assert.equal(settings.agents.coder.maxTokens, 4096);
  assert.equal(settings.agents.reviewer.enabled, false);
  assert.equal(settings.agents.planner.model, DEFAULT_MODEL);
});

test('rule errors keep the wording the config file has always used', () => {
  assert.match(errs({ maxFixes: 9 })[0].message, /maxFixes must be a whole number from 0 to 5/);
  assert.equal(errs({ maxFixes: 9 })[0].path, 'maxFixes');
  assert.match(errs({ approvals: 3 })[0].message, /approvals must be 1, 2 or "auto"/);
  assert.match(errs({ colour: 'red' })[0].message, /"colour" is not a known setting/);
});

test('agent errors name the agent and the key', () => {
  assert.deepEqual(paths({ agents: { coder: { model: 'gpt-x' } } }), ['agents.coder.model']);
  assert.match(errs({ agents: { coder: { model: 'gpt-x' } } })[0].message, /agents\.coder\.model must be one of/);
  assert.deepEqual(paths({ agents: { wizard: {} } }), ['agents.wizard']);
  assert.match(errs({ agents: { wizard: {} } })[0].message, /"wizard" is not a known agent/);
  assert.deepEqual(paths({ agents: { coder: { colour: 1 } } }), ['agents.coder.colour']);
  assert.match(errs({ agents: { coder: { colour: 1 } } })[0].message, /agents\.coder\.colour is not a known setting/);
  assert.deepEqual(paths({ agents: { planner: { instructions: 5 } } }), ['agents.planner.instructions']);
  assert.deepEqual(paths({ agents: { planner: { instructions: 'x'.repeat(MAX_INSTRUCTIONS + 1) } } }), ['agents.planner.instructions']);
  assert.deepEqual(paths({ agents: { planner: { maxTokens: 10 } } }), ['agents.planner.maxTokens']);
  assert.deepEqual(paths({ agents: { planner: { maxTokens: 1.5 } } }), ['agents.planner.maxTokens']);
  assert.deepEqual(paths({ agents: { planner: { temperature: 2 } } }), ['agents.planner.temperature']);
  assert.deepEqual(paths({ agents: 5 }), ['agents']);
  assert.deepEqual(paths({ agents: { coder: 'x' } }), ['agents.coder']);
});

test('required agents cannot be switched off; optional ones can', () => {
  assert.deepEqual(paths({ agents: { coder: { enabled: false } } }), ['agents.coder.enabled']);
  assert.match(errs({ agents: { coder: { enabled: false } } })[0].message, /cannot be switched off/);
  assert.deepEqual(errs({ agents: { comparer: { enabled: false } } }), []);
  assert.deepEqual(paths({ agents: { reviewer: { enabled: 'no' } } }), ['agents.reviewer.enabled']);
});

test('every problem is reported, not only the first', () => {
  assert.equal(errs({ maxFixes: 9, agents: { coder: { model: 'x' }, planner: { maxTokens: 1 } } }).length, 3);
});

test('changedFields lists what differs from the defaults, by path', () => {
  assert.deepEqual(changedFields(DEFAULT_SETTINGS), []);
  const { settings } = validateSettings({ maxFixes: 0, agents: { coder: { model: 'claude-haiku-5-5' }, comparer: { enabled: false } } });
  assert.deepEqual(changedFields(settings).sort(), ['agents.coder.model', 'agents.comparer.enabled', 'maxFixes']);
});
