import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_NAMES, OPTIONAL_AGENTS, MODELS, DEFAULT_MODEL, DEFAULT_SETTINGS, validateSettings, changedFields, toConfig, MAX_INSTRUCTIONS } from '../settings.js';
import { DEFAULT_POLICY } from '../policy.js';

const errs = (input) => validateSettings(input).errors;
const paths = (input) => errs(input).map((e) => e.path);

test('defaults: today\'s rules, every agent on the default model with no extra instructions', () => {
  assert.deepEqual(DEFAULT_SETTINGS.policy, DEFAULT_POLICY);
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS.agents), AGENT_NAMES);
  for (const a of AGENT_NAMES) {
    assert.deepEqual(DEFAULT_SETTINGS.agents[a], { model: DEFAULT_MODEL, instructions: '', maxTokens: 4096, temperature: null, ...(OPTIONAL_AGENTS.includes(a) ? { enabled: a !== 'clarifier' } : {}) });
  }
  assert.deepEqual(OPTIONAL_AGENTS, ['comparer', 'reviewer', 'clarifier']);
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

import { describeAgents, teamNote, modelLabel, setActiveProvider, providerModel } from '../settings.js';

test('modelLabel gives a friendly name and falls back to the id', () => {
  assert.equal(modelLabel('claude-haiku-5-5'), 'Claude Haiku 5.5');
  assert.equal(modelLabel('mystery'), 'mystery');
});

test('describeAgents says plainly what differs from the defaults', () => {
  assert.deepEqual(describeAgents(DEFAULT_SETTINGS.agents), ['Every agent uses Claude Sonnet 5.5 with no extra instructions.']);
  const { settings } = validateSettings({ agents: { coder: { model: 'claude-haiku-5-5', instructions: 'Use two-space indents.' }, reviewer: { enabled: false }, comparer: { enabled: false } } });
  const lines = describeAgents(settings.agents);
  assert.ok(lines.some((l) => /coder.*Claude Haiku 5\.5/i.test(l)));
  assert.ok(lines.some((l) => /coder.*extra instructions \(22 characters\)/i.test(l)));
  assert.ok(lines.some((l) => /security reviewer is switched off/i.test(l)));
  assert.ok(lines.some((l) => /comparer is switched off.*early overlap warning/i.test(l)));
  assert.ok(!lines.some((l) => /planner/i.test(l)), 'agents on the defaults are not listed');
});

test('teamNote shows the model and extra instructions on the agents that have a model', () => {
  const { settings } = validateSettings({ agents: { planner: { model: 'claude-haiku-5-5', instructions: 'Short plans.' }, reviewer: { enabled: false } } });
  assert.equal(teamNote('planner', settings.agents), 'Model: Claude Haiku 5.5. Extra instructions set.');
  assert.equal(teamNote('coder', settings.agents), 'Model: Claude Sonnet 5.5.');
  assert.equal(teamNote('security', settings.agents), 'Switched off in the settings.');
  assert.equal(teamNote('tester', settings.agents), '', 'the tester and deployer are not model agents');
  assert.equal(teamNote('requirement', settings.agents), '');
});

test('pull request settings: off by default, repo and base validated, enabled needs a repo', () => {
  assert.deepEqual(DEFAULT_SETTINGS.pullRequest, { enabled: false, repo: '', base: 'main' });
  const ok = validateSettings({ pullRequest: { enabled: true, repo: 'acme/sandbox', base: 'develop' } });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.settings.pullRequest, { enabled: true, repo: 'acme/sandbox', base: 'develop' });
  assert.deepEqual(paths({ pullRequest: { enabled: true } }), ['pullRequest.repo']);
  assert.match(errs({ pullRequest: { enabled: true } })[0].message, /pullRequest\.repo.*owner\/name/);
  assert.deepEqual(paths({ pullRequest: { repo: 'not a repo' } }), ['pullRequest.repo']);
  assert.deepEqual(paths({ pullRequest: { repo: '../../x' } }), ['pullRequest.repo']);
  assert.deepEqual(paths({ pullRequest: { repo: 'https://github.com/a/b' } }), ['pullRequest.repo']);
  assert.deepEqual(paths({ pullRequest: { base: 'main; rm -rf' } }), ['pullRequest.base']);
  assert.deepEqual(paths({ pullRequest: { base: '' } }), ['pullRequest.base']);
  assert.deepEqual(paths({ pullRequest: { enabled: 'yes' } }), ['pullRequest.enabled']);
  assert.deepEqual(paths({ pullRequest: { token: 'ghp_x' } }), ['pullRequest.token']);
  assert.match(errs({ pullRequest: { token: 'ghp_x' } })[0].message, /token.*FACTORY_GITHUB_TOKEN/i, 'a token is never accepted in settings');
  assert.deepEqual(paths({ pullRequest: 5 }), ['pullRequest']);
  assert.deepEqual(errs({ pullRequest: { enabled: false, repo: '' } }), []);
});

test('pull request settings take part in changedFields and toConfig', () => {
  const { settings } = validateSettings({ pullRequest: { enabled: true, repo: 'acme/sandbox' } });
  assert.deepEqual(changedFields(settings).sort(), ['pullRequest.enabled', 'pullRequest.repo']);
  assert.deepEqual(toConfig(settings), { pullRequest: { enabled: true, repo: 'acme/sandbox' } });
  assert.deepEqual(validateSettings(toConfig(settings)).settings, settings);
});

import { describePullRequest } from '../settings.js';

test('describePullRequest says where the pull requests go and that nothing is merged', () => {
  assert.equal(describePullRequest(DEFAULT_SETTINGS.pullRequest), null);
  const line = describePullRequest({ enabled: true, repo: 'acme/sandbox', base: 'develop' });
  assert.match(line, /opens a pull request on acme\/sandbox against develop/);
  assert.match(line, /never merged automatically/);
});

test('the clarifier is off by default, can be switched on, and is described only when it is on', () => {
  assert.equal(DEFAULT_SETTINGS.agents.clarifier.enabled, false);
  const on = validateSettings({ agents: { clarifier: { enabled: true } } });
  assert.deepEqual(on.errors, []);
  assert.equal(on.settings.agents.clarifier.enabled, true);
  assert.deepEqual(toConfig(on.settings), { agents: { clarifier: { enabled: true } } });
  assert.ok(describeAgents(on.settings.agents).some((l) => /clarifier/i.test(l) && /question/i.test(l)));
  assert.ok(!describeAgents(DEFAULT_SETTINGS.agents).some((l) => /clarifier/i.test(l)), 'off is the default, so nothing to say');
});

test('with a provider other than Anthropic, the default model reads as the provider\'s own model', () => {
  try {
    setActiveProvider({ type: 'azure-openai', model: 'gpt-5.4-mini' });
    assert.equal(providerModel(), 'gpt-5.4-mini');
    assert.equal(modelLabel(DEFAULT_MODEL), 'gpt-5.4-mini');
    assert.equal(modelLabel('claude-haiku-5-5'), 'Claude Haiku 5.5', 'a model named on purpose keeps its own label');
    assert.deepEqual(describeAgents(DEFAULT_SETTINGS.agents), ['Every agent uses gpt-5.4-mini with no extra instructions.']);
    assert.match(teamNote('coder', DEFAULT_SETTINGS.agents), /gpt-5\.4-mini/);
    setActiveProvider({ type: 'anthropic', model: 'claude-sonnet-5-5' });
    assert.equal(providerModel(), null, 'Anthropic keeps the Claude list and labels');
    assert.equal(modelLabel(DEFAULT_MODEL), 'Claude Sonnet 5.5');
    setActiveProvider({ type: 'azure-openai' });
    assert.equal(providerModel(), null, 'a status without a model changes nothing');
    setActiveProvider(undefined);
    assert.equal(modelLabel(DEFAULT_MODEL), 'Claude Sonnet 5.5');
  } finally { setActiveProvider(undefined); }
});

test('budget caps: empty (null) means no cap; a positive amount in dollars is accepted', () => {
  assert.equal(DEFAULT_POLICY.budgetPerRequest, null);
  assert.equal(DEFAULT_POLICY.budgetPerRun, null);
  const ok = validateSettings({ budgetPerRequest: 0.5, budgetPerRun: 2, });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.settings.policy.budgetPerRequest, 0.5);
  assert.equal(ok.settings.policy.budgetPerRun, 2);
  assert.deepEqual(errs({ budgetPerRequest: null, budgetPerRun: null }), []);
  assert.deepEqual(toConfig(ok.settings), { budgetPerRequest: 0.5, budgetPerRun: 2 });
  assert.deepEqual(changedFields(ok.settings), ['budgetPerRequest', 'budgetPerRun']);
});

test('budget caps: zero, negative, huge, text and NaN are refused with a message naming the setting', () => {
  for (const bad of [0, -1, 100001, '5', NaN, Infinity, true]) {
    assert.deepEqual(paths({ budgetPerRequest: bad }), ['budgetPerRequest'], String(bad));
    assert.deepEqual(paths({ budgetPerRun: bad }), ['budgetPerRun'], String(bad));
  }
  assert.match(errs({ budgetPerRun: 0 })[0].message, /budgetPerRun must be an amount in US dollars/);
});
