import { t } from './i18n.js';

// Policy as code: the rules file (factory.rules.json). The format, its checks and the plain-language description live
// here, with no DOM and no file access, so the server (which enforces the rules) and the page (which shows them)
// read the same definition. The checks themselves run in server/rules.js.
//
// A rules file is a JSON object with one key, "rules": a list of rules. A rule is
//   { "id": "no-network", "check": "noNetwork", "onViolation": "fix" | "block", ...the options of its check }
// `onViolation` "fix" sends the work back to the coder (within maxFixes); "block" stops at a policy gate where only a
// person can let it through. Rules are deterministic: the same files always give the same answer, and a model never
// decides. The rules file is untrusted input, so it has no regular expressions and no code: patterns are plain text
// and paths are simple globs, and every size is bounded.

export const CHECKS = ['noNetwork', 'testsRequired', 'forbiddenPaths', 'forbiddenText', 'maxChangedFiles'];
export const ON_VIOLATION = ['fix', 'block'];
export const DEFAULT_ON_VIOLATION = 'fix';
export const LIMITS = { rules: 30, items: 20, textLength: 120, globLength: 120, idLength: 40, descriptionLength: 160, maxChangedFiles: 200 };

const ID = /^[a-z0-9][a-z0-9-]*$/;
const OPTIONS = { noNetwork: [], testsRequired: [], forbiddenPaths: ['paths'], forbiddenText: ['text'], maxChangedFiles: ['max'] };
const COMMON = ['id', 'check', 'onViolation', 'description'];

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Checks a parsed rules file and returns the rules with defaults filled in. Throws a message that names the rule.
export function validateRules(file) {
  if (!plain(file)) throw new Error('The rules file must be a JSON object with a "rules" list.');
  for (const key of Object.keys(file)) if (key !== 'rules') throw new Error(`"${key}" is not a known key of the rules file. The only key is "rules".`);
  if (!Array.isArray(file.rules)) throw new Error('The rules file must have a "rules" list.');
  if (file.rules.length > LIMITS.rules) throw new Error(`The rules file has ${file.rules.length} rules. The most allowed is ${LIMITS.rules}.`);
  const seen = new Set();
  return file.rules.map((raw, index) => {
    const where = `Rule ${index + 1}`;
    if (!plain(raw)) throw new Error(`${where} must be an object.`);
    const name = typeof raw.id === 'string' && ID.test(raw.id) ? `${where} ("${raw.id}")` : where;
    if (typeof raw.id !== 'string' || !ID.test(raw.id) || raw.id.length > LIMITS.idLength) throw new Error(`${where} needs an "id" of lowercase letters, digits and dashes, up to ${LIMITS.idLength} characters.`);
    if (seen.has(raw.id)) throw new Error(`${name} repeats an id. Every rule needs its own id.`);
    seen.add(raw.id);
    if (typeof raw.check !== 'string' || !CHECKS.includes(raw.check)) throw new Error(`${name} uses an unknown check ${JSON.stringify(typeof raw.check === 'string' ? raw.check.slice(0, 40) : raw.check ?? null)}. Known checks: ${CHECKS.join(', ')}.`);
    for (const key of Object.keys(raw)) if (!COMMON.includes(key) && !OPTIONS[raw.check].includes(key)) throw new Error(`${name} has an unknown option "${key.slice(0, 40)}" for the check ${raw.check}.${OPTIONS[raw.check].length ? ` Its options: ${OPTIONS[raw.check].join(', ')}.` : ' It has no options.'}`);
    const onViolation = raw.onViolation ?? DEFAULT_ON_VIOLATION;
    if (!ON_VIOLATION.includes(onViolation)) throw new Error(`${name} has "onViolation" set to something else than "fix" or "block".`);
    if (raw.description !== undefined && (typeof raw.description !== 'string' || raw.description.length > LIMITS.descriptionLength)) throw new Error(`${name}: "description" must be text of up to ${LIMITS.descriptionLength} characters.`);
    const rule = { id: raw.id, check: raw.check, onViolation };
    if (raw.description) rule.description = raw.description;
    if (raw.check === 'forbiddenPaths') rule.paths = list(raw.paths, 'paths', name, LIMITS.globLength, (g) => !/^\/|\\|\.\.|[\u0000-\u001f]/.test(g), 'relative paths or globs (* ? **) without "..", a leading "/" or backslashes');
    if (raw.check === 'forbiddenText') rule.text = list(raw.text, 'text', name, LIMITS.textLength, (s) => !/[\u0000-\u0008\u000b-\u001f]/.test(s), 'plain text without control characters');
    if (raw.check === 'maxChangedFiles') {
      if (!Number.isInteger(raw.max) || raw.max < 1 || raw.max > LIMITS.maxChangedFiles) throw new Error(`${name}: "max" must be a whole number from 1 to ${LIMITS.maxChangedFiles}.`);
      rule.max = raw.max;
    }
    return rule;
  });
}

function list(value, key, name, maxLength, ok, what) {
  if (!Array.isArray(value) || value.length === 0 || value.length > LIMITS.items) throw new Error(`${name}: "${key}" must be a list of 1 to ${LIMITS.items} entries.`);
  for (const v of value) if (typeof v !== 'string' || v.length === 0 || v.length > maxLength || !ok(v)) throw new Error(`${name}: every entry of "${key}" must be ${what}, up to ${maxLength} characters.`);
  return [...value];
}

// One plain sentence per rule, for the rules panel, Settings and the audit bundle.
export function describeRules(rules) {
  if (!Array.isArray(rules)) return [];
  return rules.filter((r) => r && CHECKS.includes(r.check)).map((r) => {
    const what = t(`rules.check.${r.check}`, { paths: (r.paths ?? []).join(', '), text: (r.text ?? []).map((s) => `"${s}"`).join(', '), max: r.max ?? '' });
    return t('rules.line', { id: r.id, what, action: t(`rules.on.${r.onViolation === 'block' ? 'block' : 'fix'}`) });
  });
}

// Where a violation happened, as short text: "src/a.js line 4", "src/a.js" or "".
export const whereOf = (v) => (v?.file ? (Number.isInteger(v.line) ? t('rules.where.line', { file: v.file, line: v.line }) : v.file) : '');

// One plain sentence for a violation: which rule, what went wrong and where.
export const violationSentence = (v) => {
  const where = whereOf(v);
  return t('rules.violation', { id: v?.rule ?? '', detail: String(v?.detail ?? ''), where: where ? ` (${where})` : '' });
};
