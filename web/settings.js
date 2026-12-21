// The factory's settings: the rules (see policy.js) plus one block per agent. The server and the Settings tab
// both validate with this module, so they cannot disagree.
import { DEFAULT_POLICY } from './policy.js';

export const AGENT_NAMES = ['planner', 'coder', 'fixer', 'securityFixer', 'merger', 'comparer', 'reviewer', 'intake'];
export const OPTIONAL_AGENTS = ['comparer', 'reviewer']; // the rest are required for a run to work
export const AGENT_LABELS = {
  planner: 'Planner', coder: 'Coder', fixer: 'Fixer (after failing tests)', securityFixer: 'Security fixer', merger: 'Merger',
  comparer: 'Comparer (early overlap warning)', reviewer: 'Security reviewer', intake: 'Intake (ticket to request)',
};
// Illustrative prices in US dollars per million tokens. Replace them with the rates on your own contract.
export const MODELS = [
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', prices: { input: 3, output: 15 } },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', prices: { input: 1, output: 5 } },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', prices: { input: 5, output: 25 } },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', prices: { input: 15, output: 75 } },
];
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const MAX_INSTRUCTIONS = 2000;
export const TOKEN_RANGE = [256, 8192];

const defaultAgent = (name) => ({ model: DEFAULT_MODEL, instructions: '', maxTokens: 4096, temperature: null, ...(OPTIONAL_AGENTS.includes(name) ? { enabled: true } : {}) });
export const DEFAULT_SETTINGS = Object.freeze({
  policy: Object.freeze({ ...DEFAULT_POLICY }),
  agents: Object.freeze(Object.fromEntries(AGENT_NAMES.map((n) => [n, Object.freeze(defaultAgent(n))]))),
});

const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const AGENT_KEYS = ['model', 'instructions', 'maxTokens', 'temperature', 'enabled'];

// Takes a settings object: the rule keys at the top level (as in factory.config.json) and an optional `agents` block.
// Returns { settings, errors: [{ path, message }] }. `settings` always has every default filled in; when there are
// errors, the offending values are left at their defaults.
export function validateSettings(input) {
  const errors = [];
  const bad = (path, message) => errors.push({ path, message });
  const policy = { ...DEFAULT_POLICY };
  const agents = Object.fromEntries(AGENT_NAMES.map((n) => [n, defaultAgent(n)]));
  if (!isObject(input)) {
    bad('', 'The settings must be a JSON object.');
    return { settings: { policy, agents }, errors };
  }
  for (const key of Object.keys(input)) {
    if (key !== 'agents' && !(key in DEFAULT_POLICY)) bad(key, `"${key}" is not a known setting. Known settings: ${[...Object.keys(DEFAULT_POLICY), 'agents'].join(', ')}.`);
  }
  const take = (key, ok, message) => { if (key in input) { if (ok(input[key])) policy[key] = input[key]; else bad(key, message); } };
  take('maxFixes', (v) => intIn(v, 0, 5), 'maxFixes must be a whole number from 0 to 5.');
  take('securityBlocksOn', (v) => ['high', 'medium'].includes(v), 'securityBlocksOn must be "high" or "medium".');
  take('approvals', (v) => [1, 2, 'auto'].includes(v), 'approvals must be 1, 2 or "auto".');
  take('maxParallel', (v) => intIn(v, 1, 4), 'maxParallel must be a whole number from 1 to 4.');

  if (input.agents !== undefined) {
    if (!isObject(input.agents)) bad('agents', '"agents" must be an object with one entry per agent.');
    else {
      for (const [name, cfg] of Object.entries(input.agents)) {
        if (!AGENT_NAMES.includes(name)) { bad(`agents.${name}`, `"${name}" is not a known agent. Known agents: ${AGENT_NAMES.join(', ')}.`); continue; }
        if (!isObject(cfg)) { bad(`agents.${name}`, `agents.${name} must be an object.`); continue; }
        const out = agents[name];
        const at = (k) => `agents.${name}.${k}`;
        for (const [k, v] of Object.entries(cfg)) {
          if (!AGENT_KEYS.includes(k)) bad(at(k), `${at(k)} is not a known setting. Known settings: ${AGENT_KEYS.join(', ')}.`);
          else if (k === 'model') {
            if (MODELS.some((m) => m.id === v)) out.model = v; else bad(at(k), `${at(k)} must be one of: ${MODELS.map((m) => m.id).join(', ')}.`);
          } else if (k === 'instructions') {
            if (typeof v === 'string' && v.length <= MAX_INSTRUCTIONS) out.instructions = v; else bad(at(k), `${at(k)} must be text of at most ${MAX_INSTRUCTIONS} characters.`);
          } else if (k === 'maxTokens') {
            if (intIn(v, ...TOKEN_RANGE)) out.maxTokens = v; else bad(at(k), `${at(k)} must be a whole number from ${TOKEN_RANGE[0]} to ${TOKEN_RANGE[1]}.`);
          } else if (k === 'temperature') {
            if (v === null || (typeof v === 'number' && v >= 0 && v <= 1)) out.temperature = v; else bad(at(k), `${at(k)} must be a number from 0 to 1, or null to leave it unset.`);
          } else if (k === 'enabled') {
            if (!OPTIONAL_AGENTS.includes(name)) bad(at(k), `${at(k)}: the ${name} agent cannot be switched off. Only ${OPTIONAL_AGENTS.join(' and ')} are optional.`);
            else if (typeof v !== 'boolean') bad(at(k), `${at(k)} must be true or false.`);
            else out.enabled = v;
          }
        }
      }
    }
  }
  return { settings: { policy, agents }, errors };
}

// Paths of every setting that differs from the defaults (rules by their key, agents as agents.<name>.<key>).
export function changedFields(settings) {
  const out = [];
  for (const k of Object.keys(DEFAULT_POLICY)) if (settings.policy[k] !== DEFAULT_POLICY[k]) out.push(k);
  for (const n of AGENT_NAMES) {
    for (const k of Object.keys(DEFAULT_SETTINGS.agents[n])) {
      if (settings.agents[n][k] !== DEFAULT_SETTINGS.agents[n][k]) out.push(`agents.${n}.${k}`);
    }
  }
  return out;
}

// The shape written to factory.config.json: only what differs from the defaults, so the file stays short.
export function toConfig(settings) {
  const cfg = {};
  for (const k of Object.keys(DEFAULT_POLICY)) if (settings.policy[k] !== DEFAULT_POLICY[k]) cfg[k] = settings.policy[k];
  const agents = {};
  for (const n of AGENT_NAMES) {
    const diff = Object.fromEntries(Object.keys(DEFAULT_SETTINGS.agents[n]).filter((k) => settings.agents[n][k] !== DEFAULT_SETTINGS.agents[n][k]).map((k) => [k, settings.agents[n][k]]));
    if (Object.keys(diff).length) agents[n] = diff;
  }
  if (Object.keys(agents).length) cfg.agents = agents;
  return cfg;
}

export const modelLabel = (id) => MODELS.find((m) => m.id === id)?.label ?? id;

// Plain sentences about the agents that are not on the defaults, for the rules panel.
export function describeAgents(agents) {
  const lines = [];
  for (const n of AGENT_NAMES) {
    const a = agents[n];
    const label = AGENT_LABELS[n].replace(/ \(.*\)$/, '');
    const the = `The ${label.toLowerCase()}`;
    if (a.enabled === false) {
      lines.push(n === 'comparer' ? `${the} is switched off, so there is no early overlap warning.` : `${the} is switched off, so that step is skipped.`);
      continue;
    }
    if (a.model !== DEFAULT_MODEL) lines.push(`${the} uses ${modelLabel(a.model)}.`);
    if (a.instructions.trim()) lines.push(`${the} follows extra instructions (${a.instructions.trim().length} characters).`);
  }
  return lines.length ? lines : [`Every agent uses ${modelLabel(DEFAULT_MODEL)} with no extra instructions.`];
}

// The stage cards in "Meet the team": the three stages run by a model show which one.
const STAGE_AGENT = { planner: 'planner', coder: 'coder', security: 'reviewer' };
export function teamNote(stage, agents) {
  const name = STAGE_AGENT[stage];
  if (!name || !agents?.[name]) return '';
  const a = agents[name];
  if (a.enabled === false) return 'Switched off in the settings.';
  return `Model: ${modelLabel(a.model)}.${a.instructions.trim() ? ' Extra instructions set.' : ''}`;
}
