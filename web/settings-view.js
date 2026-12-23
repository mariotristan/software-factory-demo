// The Settings tab's logic with no DOM in it: which fields exist and where they sit, what differs from the
// defaults, and what a search matches. settings-ui.js draws it; the tests in web/test/settings-view.test.js cover it.
import { AGENT_NAMES, AGENT_LABELS, OPTIONAL_AGENTS, MODELS, MAX_INSTRUCTIONS, TOKEN_RANGE, modelLabel } from './settings.js';

// Every visible string of the Settings tab that the logic below produces, in one place for a later translation.
export const STRINGS = {
  noneCustomised: 'No settings differ from the defaults.',
  customised: (n) => `${n} setting${n === 1 ? '' : 's'} differ${n === 1 ? 's' : ''} from the defaults.`,
  customisedHeading: 'What you have customised',
  changedPill: 'Changed from default',
  resetOne: 'Reset',
  resetOneLabel: (label, section) => `Reset ${label} (${section}) to its default`,
  resetOneDone: (label) => `${label} is back at its default. Press Save to keep that.`,
  jumpTo: 'Show',
  jumpToLabel: (label, section) => `Show ${label} in ${section}`,
  defaultWas: (v) => `default ${v}`,
  searchLabel: 'Find a setting',
  searchHint: 'Searches names, help text and section titles.',
  clearSearch: 'Clear search',
  filterAll: (total) => `Showing all ${total} settings.`,
  filterResult: (shown, total) => (shown === 0 ? 'No settings match your search.' : `${shown} of ${total} setting${total === 1 ? '' : 's'} match${shown === 1 ? 'es' : ''} your search.`),
  on: 'On', off: 'Off', empty: 'empty', unset: 'unset',
  instructionsSet: (n) => `${n} characters`,
};

export const RULES = [
  { path: 'maxFixes', label: 'Fix attempts', kind: 'number', min: 0, max: 5, help: 'How many times the coding agent may fix its own work after the tests fail, 0 to 5. At 0 an item stops at the first failure.' },
  { path: 'securityBlocksOn', label: 'Security strictness', kind: 'select', options: [['high', 'Stop for serious (high) findings'], ['medium', 'Stop for medium and serious findings']], help: 'With serious only, a medium finding goes back to the coder once.' },
  { path: 'approvals', label: 'Approvals', kind: 'select', options: [['1', 'One person approves'], ['2', 'Two approvals'], ['auto', 'Automatic when nothing was found']], help: 'Automatic ships a clean item by itself. Anything with a finding still waits for a person.' },
  { path: 'maxParallel', label: 'Items at once', kind: 'number', min: 1, max: 4, help: 'How many items work at the same time, 1 to 4.' },
];

export const PULL_REQUEST = [
  { path: 'pullRequest.enabled', label: 'Pull requests', kind: 'check', checkLabel: 'Open a pull request after approval', help: 'Off means the deploy is the simulated one. On, the deployer opens a pull request and never merges it.' },
  { path: 'pullRequest.repo', label: 'Sandbox repository', kind: 'line', help: 'owner/name, for example acme/sandbox. Use a throwaway repository: a branch is created and files are committed to it.' },
  { path: 'pullRequest.base', label: 'Base branch', kind: 'line', help: 'The branch the pull request is opened against, for example main.' },
];

export const agentFields = (name) => [
  { path: `agents.${name}.model`, label: 'Model', kind: 'select', options: MODELS.map((m) => [m.id, m.label]), help: '' },
  { path: `agents.${name}.instructions`, label: 'Extra instructions', kind: 'text', help: `Added after the built-in prompt. Up to ${MAX_INSTRUCTIONS} characters.` },
  { path: `agents.${name}.maxTokens`, label: 'Longest reply (tokens)', kind: 'number', min: TOKEN_RANGE[0], max: TOKEN_RANGE[1], step: 128, help: `${TOKEN_RANGE[0]} to ${TOKEN_RANGE[1]}.` },
  ...(OPTIONAL_AGENTS.includes(name) ? [{ path: `agents.${name}.enabled`, label: 'Switch', kind: 'check', checkLabel: 'Run this agent', help: name === 'comparer' ? 'Off means no early overlap warning.' : name === 'clarifier' ? 'On means a vague request pauses for one or two questions before planning. Off by default.' : 'Off means the security review step is skipped.' }] : []),
];

// The sections in page order. Each has an id, a title (the fieldset legend) and its fields.
export function sections() {
  return [
    { id: 'rules', title: 'Factory rules', fields: RULES },
    { id: 'pullRequest', title: 'Pull requests', fields: PULL_REQUEST },
    ...AGENT_NAMES.map((n) => ({ id: `agents.${n}`, title: AGENT_LABELS[n], agent: true, fields: agentFields(n) })),
  ];
}

// Every field, flattened, each knowing its section title.
export const allFields = () => sections().flatMap((s) => s.fields.map((f) => ({ ...f, section: s.title, sectionId: s.id })));

export const getValue = (s, path) => (path.startsWith('agents.') ? path.split('.').slice(1).reduce((o, k) => o[k], s.agents)
  : path.startsWith('pullRequest.') ? s.pullRequest[path.split('.')[1]] : s.policy[path]);
export function setValue(s, path, v) {
  if (path.startsWith('pullRequest.')) { s.pullRequest[path.split('.')[1]] = v; return; }
  if (!path.startsWith('agents.')) { s.policy[path] = v; return; }
  const [, name, key] = path.split('.');
  s.agents[name][key] = v;
}

const same = (a, b) => a === b; // NaN (a cleared number box) counts as different from every default

// True when this field's value is not the default.
export const differs = (draft, defaults, path) => !same(getValue(draft, path), getValue(defaults, path));

// The paths of the given fields that differ from the defaults, in field order.
export const differingPaths = (fields, draft, defaults) => fields.filter((f) => differs(draft, defaults, f.path)).map((f) => f.path);

// A short, human form of a value for the summary list.
export function formatValue(field, value) {
  if (field.kind === 'check') return value ? STRINGS.on : STRINGS.off;
  if (field.kind === 'select') return field.options.find(([v]) => String(v) === String(value))?.[1] ?? String(value);
  if (field.kind === 'text') return value ? STRINGS.instructionsSet(String(value).length) : STRINGS.empty;
  if (typeof value === 'number' && Number.isNaN(value)) return STRINGS.empty;
  return value === '' || value == null ? STRINGS.empty : String(value);
}

// One entry per customised setting, for the summary at the top: what it is, where it lives, what it is now and what it was.
export function customisedSummary(fields, draft, defaults) {
  return fields.filter((f) => differs(draft, defaults, f.path)).map((f) => ({
    path: f.path, label: f.label, section: f.section,
    value: formatValue(f, getValue(draft, f.path)), defaultValue: formatValue(f, getValue(defaults, f.path)),
  }));
}

export const summaryText = (n) => (n === 0 ? STRINGS.noneCustomised : STRINGS.customised(n));

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

// Which fields a search keeps. Every word must appear in the field's name, help, section title, model names or
// current options. A section title that matches keeps the whole section. An empty search keeps everything.
export function matchingPaths(fields, query) {
  const words = norm(query ?? '').split(' ').filter(Boolean);
  if (!words.length) return new Set(fields.map((f) => f.path));
  const out = new Set();
  for (const f of fields) {
    const hay = norm([f.label, f.checkLabel, f.help, f.section, f.path, ...(f.options ?? []).map(([, l]) => l)].filter(Boolean).join(' '));
    if (words.every((w) => hay.includes(w))) out.add(f.path);
  }
  return out;
}

// A section stays visible when at least one of its fields matched.
export const visibleSections = (secs, matched) => secs.filter((s) => s.fields.some((f) => matched.has(f.path))).map((s) => s.id);

export const filterMessage = (query, shown, total) => (norm(query ?? '') ? STRINGS.filterResult(shown, total) : STRINGS.filterAll(total));

export { modelLabel };
