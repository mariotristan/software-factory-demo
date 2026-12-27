import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, validateSettings, changedFields, AGENT_NAMES } from '../settings.js';
import { agentFields, allFields, sections, getValue, setValue, differs, differingPaths, customisedSummary, summaryText, matchingPaths, visibleSections, filterMessage, formatValue, STRINGS } from '../settings-view.js';

const clone = (v) => JSON.parse(JSON.stringify(v));
const FIELDS = allFields();
const draftWith = (cfg) => validateSettings(cfg).settings;

test('every editable setting is a field, once, with a label and a section', () => {
  const paths = FIELDS.map((f) => f.path);
  assert.equal(new Set(paths).size, paths.length);
  for (const f of FIELDS) { assert.ok(f.label && f.section, f.path); assert.notEqual(getValue(DEFAULT_SETTINGS, f.path), undefined, f.path); }
  for (const k of ['maxFixes', 'securityBlocksOn', 'approvals', 'maxParallel', 'pullRequest.enabled', 'pullRequest.repo', 'pullRequest.base']) assert.ok(paths.includes(k), k);
  for (const n of AGENT_NAMES) for (const k of ['model', 'instructions', 'maxTokens']) assert.ok(paths.includes(`agents.${n}.${k}`));
  assert.equal(sections().length, 2 + AGENT_NAMES.length);
});

test('differing paths agree with changedFields (apart from temperature, which has no control)', () => {
  const d = draftWith({ maxFixes: 0, pullRequest: { enabled: true, repo: 'a/b' }, agents: { coder: { model: 'claude-haiku-5-5' }, clarifier: { enabled: true } } });
  assert.deepEqual(differingPaths(FIELDS, d, DEFAULT_SETTINGS).sort(), changedFields(d).sort());
  assert.deepEqual(differingPaths(FIELDS, clone(DEFAULT_SETTINGS), DEFAULT_SETTINGS), []);
});

test('differs: a cleared number box (NaN) counts as changed; getValue and setValue round-trip', () => {
  const d = clone(DEFAULT_SETTINGS);
  setValue(d, 'maxFixes', NaN);
  assert.equal(differs(d, DEFAULT_SETTINGS, 'maxFixes'), true);
  setValue(d, 'agents.coder.model', 'x');
  setValue(d, 'pullRequest.base', 'dev');
  assert.equal(getValue(d, 'agents.coder.model'), 'x');
  assert.equal(getValue(d, 'pullRequest.base'), 'dev');
  setValue(d, 'maxFixes', getValue(DEFAULT_SETTINGS, 'maxFixes'));
  assert.equal(differs(d, DEFAULT_SETTINGS, 'maxFixes'), false);
});

test('differences are measured against the defaults given, not the built-in ones', () => {
  const d = draftWith({ maxFixes: 1 });
  const other = clone(DEFAULT_SETTINGS); other.policy.maxFixes = 1;
  assert.equal(differs(d, other, 'maxFixes'), false);
});

test('customisedSummary names the setting, its section, the value and the default', () => {
  const d = draftWith({ approvals: 'auto', agents: { coder: { instructions: 'Hello' }, reviewer: { enabled: false } } });
  const items = customisedSummary(FIELDS, d, DEFAULT_SETTINGS);
  assert.deepEqual(items.map((i) => i.path), ['approvals', 'agents.coder.instructions', 'agents.reviewer.enabled']);
  assert.deepEqual(items[0], { path: 'approvals', label: 'Approvals', section: 'Factory rules', value: 'Automatic when nothing was found', defaultValue: 'One person approves' });
  assert.equal(items[1].value, '5 characters');
  assert.equal(items[2].value, 'Off');
  assert.deepEqual(customisedSummary(FIELDS, clone(DEFAULT_SETTINGS), DEFAULT_SETTINGS), []);
});

test('summaryText keeps its wording for none, one and many', () => {
  assert.equal(summaryText(0), 'No settings differ from the defaults.');
  assert.equal(summaryText(1), '1 setting differs from the defaults.');
  assert.equal(summaryText(3), '3 settings differ from the defaults.');
});

test('formatValue handles each kind', () => {
  const by = (p) => FIELDS.find((f) => f.path === p);
  assert.equal(formatValue(by('pullRequest.repo'), ''), 'empty');
  assert.equal(formatValue(by('maxFixes'), NaN), 'empty');
  assert.equal(formatValue(by('maxFixes'), 3), '3');
  assert.equal(formatValue(by('approvals'), 2), 'Two approvals');
  assert.equal(formatValue(by('agents.coder.instructions'), ''), 'empty');
});

test('matchingPaths: empty search keeps everything; words are all required, in any order, any case', () => {
  assert.equal(matchingPaths(FIELDS, '').size, FIELDS.length);
  assert.equal(matchingPaths(FIELDS, '   ').size, FIELDS.length);
  assert.deepEqual([...matchingPaths(FIELDS, 'FIX attempts')], ['maxFixes']);
  assert.deepEqual([...matchingPaths(FIELDS, 'attempts fix')], ['maxFixes']);
  assert.equal(matchingPaths(FIELDS, 'zzzz').size, 0);
});

test('matchingPaths: a section title keeps the whole section; option text and help text match', () => {
  const pr = matchingPaths(FIELDS, 'pull requests');
  for (const p of ['pullRequest.enabled', 'pullRequest.repo', 'pullRequest.base']) assert.ok(pr.has(p));
  assert.ok(matchingPaths(FIELDS, 'planner').has('agents.planner.model'));
  assert.ok(!matchingPaths(FIELDS, 'planner').has('agents.coder.model'));
  assert.ok(matchingPaths(FIELDS, 'throwaway').has('pullRequest.repo'));
  assert.ok(matchingPaths(FIELDS, 'two approvals').has('approvals'));
});

test('visibleSections and filterMessage', () => {
  const secs = sections();
  assert.deepEqual(visibleSections(secs, matchingPaths(FIELDS, 'base branch')), ['pullRequest']);
  assert.deepEqual(visibleSections(secs, new Set()), []);
  assert.equal(filterMessage('', 5, 5), STRINGS.filterAll(5));
  assert.equal(filterMessage('x', 0, 40), 'No settings match your search.');
  assert.equal(filterMessage('x', 1, 40), '1 of 40 settings matches your search.');
  assert.equal(filterMessage('x', 7, 40), '7 of 40 settings match your search.');
});

import { setActiveProvider } from '../settings.js';
import { DEFAULT_MODEL } from '../settings.js';

test('agent model field: the Claude list normally, only the provider\'s own model for another provider', () => {
  const field = () => agentFields('coder').find((f) => f.path === 'agents.coder.model');
  assert.ok(field().options.length > 1 && field().options.some(([id]) => id === 'claude-opus-5-5'));
  try {
    setActiveProvider({ type: 'azure-openai', model: 'gpt-5.4-mini' });
    assert.deepEqual(field().options, [[DEFAULT_MODEL, 'gpt-5.4-mini']]);
    assert.match(field().help, /factory\.config\.json/);
    assert.match(field().help, /gpt-5\.4-mini/);
  } finally { setActiveProvider(undefined); }
  assert.equal(field().help, '');
});

test('agent model field: the installed models are listed when the provider can say, and only then', () => {
  const help = () => agentFields('coder').find((f) => f.path === 'agents.coder.model').help;
  try {
    setActiveProvider({ type: 'ollama', model: 'qwen2.5-coder:7b' }, ['qwen2.5-coder:7b', 'gemma3:4b']);
    assert.match(help(), /Installed in Ollama: qwen2\.5-coder:7b, gemma3:4b\./);
    setActiveProvider({ type: 'ollama', model: 'qwen2.5-coder:7b' }, []);
    assert.doesNotMatch(help(), /Installed/);
    setActiveProvider({ type: 'anthropic', model: 'claude-sonnet-5-5' }, ['ignored']);
    assert.equal(help(), '', 'Anthropic never shows a list');
  } finally { setActiveProvider(undefined); }
});
