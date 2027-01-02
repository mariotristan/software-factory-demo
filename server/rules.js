import { readFileSync } from 'node:fs';
import { validateRules, CHECKS } from '../web/rules.js';

export { validateRules, CHECKS };

// Reads the optional rules file. A missing file means no rules; a broken one stops the server at startup, and the
// message names the rule and never repeats more of the file than a short name.
export function loadRules(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  if (text.length > 100_000) throw new Error('factory.rules.json is too large (the most allowed is 100 KB).');
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('factory.rules.json is not valid JSON.'); }
  try { return validateRules(json); } catch (err) { throw new Error(`factory.rules.json: ${err.message}`); }
}

// ---------- the checks ----------
// Every check is deterministic and bounded: file text is cut at MAX_CHARS and MAX_LINES, a line at MAX_LINE, and no
// pattern from the rules file is ever compiled into a regular expression.
const MAX_CHARS = 200_000;
const MAX_LINES = 5000;
const MAX_LINE = 500;
const MAX_PATH = 300;
const MAX_VIOLATIONS = 100; // a list longer than this is cut: the first ones are enough to fix or to decide

const CODE = /\.(?:[cm]?[jt]sx?)$/;
export const isTestPath = (p) => /(?:^|\/)(?:tests?|__tests__)\//.test(p) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(p);

const linesOf = (text) => String(text ?? '').slice(0, MAX_CHARS).split('\n', MAX_LINES).map((l) => l.slice(0, MAX_LINE));

// Lines of the new text that the old text did not have, with their 1-based line numbers.
function addedLines(content, oldText) {
  const old = oldText == null ? null : new Set(linesOf(oldText));
  return linesOf(content).flatMap((text, i) => (old && old.has(text) ? [] : [{ line: i + 1, text }]));
}

// Matches one path segment against a pattern with * and ? (no regular expression, no recursion).
function segmentMatch(p, s) {
  let pi = 0; let si = 0; let star = -1; let mark = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === s[si])) { pi++; si++; } else if (pi < p.length && p[pi] === '*') { star = pi++; mark = si; } else if (star >= 0) { pi = star + 1; si = ++mark; } else return false;
  }
  while (p[pi] === '*') pi++;
  return pi === p.length;
}

// A glob matches a whole path: "*" and "?" stay inside one folder name, "**" spans folders. A pattern with no "/" matches
// a name at any depth, as in a .gitignore.
export function globMatch(glob, file) {
  if (glob.length > 200 || file.length > MAX_PATH) return false;
  const pat = (glob.includes('/') ? glob : `**/${glob}`).split('/').filter((x) => x !== '' && x !== '.');
  const segs = file.split('/');
  const memo = new Map();
  const go = (i, j) => {
    const key = i * 1000 + j;
    if (memo.has(key)) return memo.get(key);
    let r;
    if (i === pat.length) r = j === segs.length;
    else if (pat[i] === '**') r = go(i + 1, j) || (j < segs.length && go(i, j + 1));
    else r = j < segs.length && segmentMatch(pat[i], segs[j]) && go(i + 1, j + 1);
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

// Calls that reach the network. Fixed patterns written here, never from the rules file.
const NETWORK = [
  [/\bfetch\s*\(/, 'fetch()'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bnew\s+WebSocket\b/, 'WebSocket'],
  [/(?:from\s+|require\s*\(\s*|import\s*\(\s*)['"](?:node:)?(?:https?|http2|net|tls|dgram)['"]/, 'a network module'],
  [/['"](?:axios|node-fetch|got|undici|superagent)['"]/, 'an HTTP client library'],
];
const FUNCTION_DECL = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/,
  /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]{0,200}\)|[A-Za-z_$][\w$]*)\s*=>/,
];
const functionName = (text) => { for (const re of FUNCTION_DECL) { const m = re.exec(text); if (m) return m[1]; } return null; };

// Runs every rule over the files an item changed. `written` maps path -> new text; `originals` maps path -> the text the
// item started from (null for a new file). Returns a list of violations:
//   { rule, check, onViolation, file?, line?, detail }
// in rule order, then path order, so the same change always gives the same list.
export function checkRules(rules, { written, originals }) {
  const files = [...written].map(([path, content]) => ({ path, content, old: originals?.get(path) ?? null })).filter((f) => f.old !== f.content).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const out = [];
  for (const rule of rules ?? []) {
    const add = (v) => { if (out.length < MAX_VIOLATIONS) out.push({ rule: rule.id, check: rule.check, onViolation: rule.onViolation, ...v }); };
    switch (rule.check) {
      case 'noNetwork':
        for (const f of files.filter((x) => CODE.test(x.path))) {
          for (const { line, text } of addedLines(f.content, f.old)) {
            const hit = NETWORK.find(([re]) => re.test(text));
            if (hit) add({ file: f.path, line, detail: `the code reaches the network through ${hit[1]}` });
          }
        }
        break;
      case 'testsRequired': {
        const sources = files.filter((f) => CODE.test(f.path) && !isTestPath(f.path));
        const tests = files.filter((f) => isTestPath(f.path));
        const testText = tests.map((f) => f.content.slice(0, MAX_CHARS)).join('\n');
        for (const f of sources) {
          const before = new Set(linesOf(f.old).map(functionName).filter(Boolean));
          const fresh = addedLines(f.content, f.old).map((l) => ({ ...l, name: functionName(l.text) })).filter((l) => l.name && !before.has(l.name));
          for (const l of fresh) if (!testText.includes(l.name)) add({ file: f.path, line: l.line, detail: `the new function ${l.name} has no test that mentions it` });
          if (!fresh.length && !tests.length) add({ file: f.path, detail: 'the code changed but no test file changed' });
        }
        break;
      }
      case 'forbiddenPaths':
        for (const f of files) {
          const glob = rule.paths.find((g) => globMatch(g, f.path));
          if (glob) add({ file: f.path, detail: `this path is not allowed (matches ${glob})` });
        }
        break;
      case 'forbiddenText':
        for (const f of files) {
          for (const { line, text } of addedLines(f.content, f.old)) {
            const hit = rule.text.find((s) => text.includes(s));
            if (hit) add({ file: f.path, line, detail: `the text "${hit}" is not allowed` });
          }
        }
        break;
      case 'maxChangedFiles':
        if (files.length > rule.max) add({ detail: `${files.length} files changed, and the most allowed is ${rule.max}` });
        break;
      default: break;
    }
  }
  return out;
}
