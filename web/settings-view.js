// The Settings tab's logic with no DOM in it: which fields exist and where they sit, what differs from the
// defaults, and what a search matches. settings-ui.js draws it; the tests in web/test/settings-view.test.js cover it.
import { t } from './i18n.js';
import { AGENT_NAMES, AGENT_LABELS, OPTIONAL_AGENTS, MODELS, DEFAULT_MODEL, MAX_INSTRUCTIONS, TOKEN_RANGE, modelLabel, providerModel, installedModels } from './settings.js';

// Every visible string of the Settings tab that the logic below produces. The wording lives in i18n/*.json (sv.*);
// STRINGS reads it when asked, so it follows the language.
export const STRINGS = {
  get noneCustomised() { return t('sv.noneCustomised'); },
  customised: (n) => (n === 1 ? t('sv.customised.one') : t('sv.customised.other', { n })),
  get customisedHeading() { return t('sv.customisedHeading'); },
  get changedPill() { return t('sv.changedPill'); },
  get resetOne() { return t('sv.resetOne'); },
  resetOneLabel: (label, section) => t('sv.resetOneLabel', { label, section }),
  resetOneDone: (label) => t('sv.resetOneDone', { label }),
  get jumpTo() { return t('sv.jumpTo'); },
  jumpToLabel: (label, section) => t('sv.jumpToLabel', { label, section }),
  defaultWas: (value) => t('sv.defaultWas', { value }),
  get searchLabel() { return t('sv.searchLabel'); },
  get searchHint() { return t('sv.searchHint'); },
  get clearSearch() { return t('sv.clearSearch'); },
  filterAll: (total) => t('sv.filterAll', { total }),
  filterResult: (shown, total) => (shown === 0 ? t('sv.filterNone') : shown === 1 ? t('sv.filterResult.single', { total }) : t('sv.filterResult', { shown, total })),
  get on() { return t('sv.on'); },
  get off() { return t('sv.off'); },
  get empty() { return t('sv.empty'); },
  get unset() { return t('sv.unset'); },
  instructionsSet: (n) => t('sv.instructionsSet', { n }),
};

// A field whose label, help and option names are read from the messages each time (sv.<scope>.<name>.*).
const field = (base, scope, { options = null, checkLabel = false } = {}) => {
  const f = { ...base };
  Object.defineProperty(f, 'label', { enumerable: true, get: () => t(`${scope}.label`) });
  Object.defineProperty(f, 'help', { enumerable: true, get: () => t(`${scope}.help`) });
  if (checkLabel) Object.defineProperty(f, 'checkLabel', { enumerable: true, get: () => t(`${scope}.check`) });
  if (options) Object.defineProperty(f, 'options', { enumerable: true, get: () => options.map((v) => [v, t(`${scope}.${v}`)]) });
  return f;
};

export const RULES = [
  field({ path: 'maxFixes', kind: 'number', min: 0, max: 5 }, 'sv.rule.maxFixes'),
  field({ path: 'securityBlocksOn', kind: 'select' }, 'sv.rule.securityBlocksOn', { options: ['high', 'medium'] }),
  field({ path: 'approvals', kind: 'select' }, 'sv.rule.approvals', { options: ['1', '2', 'auto'] }),
  field({ path: 'maxParallel', kind: 'number', min: 1, max: 4 }, 'sv.rule.maxParallel'),
  field({ path: 'budgetPerRequest', kind: 'number', min: 0.01, max: 100000, step: 0.01, nullable: true }, 'sv.rule.budgetPerRequest'),
  field({ path: 'budgetPerRun', kind: 'number', min: 0.01, max: 100000, step: 0.01, nullable: true }, 'sv.rule.budgetPerRun'),
];

export const PULL_REQUEST = [
  field({ path: 'pullRequest.enabled', kind: 'check' }, 'sv.pr.enabled', { checkLabel: true }),
  field({ path: 'pullRequest.repo', kind: 'line' }, 'sv.pr.repo'),
  field({ path: 'pullRequest.base', kind: 'line' }, 'sv.pr.base'),
];

// With a provider other than Anthropic, the only choice is the provider's own model: the Claude names in MODELS would be
// refused by it. Choosing models per agent for other providers is not available yet.
const modelField = (name) => {
  const own = providerModel();
  const list = installedModels();
  return own
    ? { path: `agents.${name}.model`, label: t('sv.agent.model.label'), kind: 'select', options: [[DEFAULT_MODEL, own]], help: `${t('sv.agent.model.providerHelp', { model: own })}${list.length ? ` ${t('sv.agent.model.installed', { models: list.join(', ') })}` : ''}` }
    : { path: `agents.${name}.model`, label: t('sv.agent.model.label'), kind: 'select', options: MODELS.map((m) => [m.id, m.label]), help: '' };
};

export const agentFields = (name) => [
  modelField(name),
  { path: `agents.${name}.instructions`, label: t('sv.agent.instructions.label'), kind: 'text', help: t('sv.agent.instructions.help', { max: MAX_INSTRUCTIONS }) },
  { path: `agents.${name}.maxTokens`, label: t('sv.agent.maxTokens.label'), kind: 'number', min: TOKEN_RANGE[0], max: TOKEN_RANGE[1], step: 128, help: t('sv.agent.maxTokens.help', { min: TOKEN_RANGE[0], max: TOKEN_RANGE[1] }) },
  ...(OPTIONAL_AGENTS.includes(name) ? [{ path: `agents.${name}.enabled`, label: t('sv.agent.enabled.label'), kind: 'check', checkLabel: t('sv.agent.enabled.check'), help: t(`sv.agent.enabled.${name === 'comparer' || name === 'clarifier' ? name : 'reviewer'}`) }] : []),
];

// The sections in page order. Each has an id, a title (the fieldset legend) and its fields.
export function sections() {
  return [
    { id: 'rules', title: t('sv.section.rules'), fields: RULES },
    { id: 'pullRequest', title: t('sv.section.pullRequest'), fields: PULL_REQUEST },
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
  if (field.nullable && value === null) return STRINGS.unset;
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
