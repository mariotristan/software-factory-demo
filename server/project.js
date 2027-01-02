// The project the agents work on. The sample orders API by default; an operator can point the server at their own
// directory with a test command. Everything here is decided by the person who starts the server (flags or
// factory.project.json), never by the browser. Live mode runs model-written code: see the README caveat.
import { readdir, lstat, readFile, copyFile, mkdir, realpath, stat } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { findSecrets } from '../web/export.js';

export class ProjectError extends Error {}

export const DEFAULT_TEST_COMMAND = 'node --test --test-reporter=tap test/*.test.js';
export const DEFAULT_WRITABLE = ['src/', 'test/'];
export const LIMITS = {
  maxFiles: 2000, // files copied into a sandbox
  maxBytes: 20 * 1024 * 1024, // all copied files together
  maxTreeLines: 200, // file list shown to the model
  maxContextChars: 24_000, // file contents shown to the model, in total
  maxFileChars: 6_000, // ... and per file
};
const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn']);
const MANIFESTS = ['README.md', 'README', 'package.json', 'pyproject.toml', 'setup.py', 'requirements.txt', 'Cargo.toml', 'go.mod', 'pom.xml', 'Gemfile', 'Makefile'];
// Files that usually hold credentials: never copied into a sandbox and never shown to a model.
const SECRET_NAMES = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|jks|keystore)$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /^\.(npmrc|netrc|pypirc|git-credentials)$/i, /^credentials(\..*)?$/i, /^secrets?(\..*)?$/i];
const SECRET_DIRS = new Set(['.aws', '.ssh', '.gnupg', '.kube']);

export const isSecretPath = (rel) => {
  const parts = rel.split('/');
  return parts.slice(0, -1).some((d) => SECRET_DIRS.has(d)) || SECRET_NAMES.some((re) => re.test(parts.at(-1)));
};

// ---------- paths the agents may write ----------

function checkRelative(p, what) {
  const bad = () => new ProjectError(`${what} must be a relative path inside the project: ${JSON.stringify(p)}`);
  if (typeof p !== 'string' || p === '' || p.includes('\\') || p.includes('\0') || p.startsWith('/') || /^[a-z]:/i.test(p)) throw bad();
  if (p.split('/').includes('..') || p === '.' || p === './') throw bad();
  return path.posix.normalize(p);
}

// An allow-list entry is a folder (ends with "/") or one exact file. The whole project root is never allowed.
export function validateWritable(list) {
  if (!Array.isArray(list) || list.length === 0 || list.length > 20) throw new ProjectError('writable must be a list of 1 to 20 folders or files.');
  return list.map((entry) => {
    const norm = checkRelative(entry, 'A writable entry');
    const top = norm.split('/')[0];
    if (SKIP_DIRS.has(top)) throw new ProjectError(`A writable entry cannot be inside ${top}: ${JSON.stringify(entry)}`);
    return entry.endsWith('/') ? `${norm.replace(/\/+$/, '')}/` : norm;
  });
}

export function assertWritable(p, allow = DEFAULT_WRITABLE) {
  const bad = () => new Error(`Unsafe path: ${JSON.stringify(p)}`);
  if (typeof p !== 'string' || p === '' || p.includes('\\') || p.includes('\0')) throw bad();
  if (path.posix.isAbsolute(p) || p.split('/').includes('..')) throw bad();
  const norm = path.posix.normalize(p);
  if (norm.endsWith('/') || norm === '.' || SKIP_DIRS.has(norm.split('/')[0]) || isSecretPath(norm)) throw bad();
  if (!allow.some((a) => (a.endsWith('/') ? norm.startsWith(a) : norm === a))) throw bad();
  return norm;
}

// Test files, in any common layout: test/, tests/, __tests__/, spec/, test_x.py, x_test.go, x.test.js, x.spec.ts.
export const isTestPath = (p) => /(^|\/)(tests?|__tests__|specs?)\//i.test(p) || /(^|\/)(test_[^/]*|[^/]*[._](test|spec)\.[^/]+)$/i.test(p);

// ---------- dependencies and environment passed to the tests ----------

// Names of environment variables that may never be passed, whatever the operator lists: anything that looks like a key, token or password.
const SECRET_ENV = /(key|token|secret|passw|credential|auth|cookie|session|private|^aws_|^anthropic|^openai|^azure|^github|^gh_|^factory_)/i;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function validatePassEnv(list) {
  if (!Array.isArray(list) || list.length > 20) throw new ProjectError('passEnv must be a list of up to 20 environment variable names.');
  return list.map((name) => {
    if (typeof name !== 'string' || !ENV_NAME.test(name)) throw new ProjectError(`Not an environment variable name: ${JSON.stringify(name)}`);
    if (SECRET_ENV.test(name)) throw new ProjectError(`${name} looks like a key or token, so it is never passed to the tests. Only pass settings such as LANG or TZ.`);
    return name;
  });
}

// The dependency folder: one relative folder inside the project, such as node_modules or .venv.
export function validateDepsDir(p) {
  const norm = checkRelative(p, 'The dependency folder').replace(/\/+$/, '');
  if (isSecretPath(`${norm}/x`) || norm.split('/').some((seg) => seg === '.git')) throw new ProjectError(`The dependency folder cannot be ${JSON.stringify(p)}.`);
  return norm;
}

export const DEPS_MODES = ['link', 'copy'];
// What a person may do with an approved change: a patch to download always; a new branch only when the operator allows it.
export const WRITE_BACK = ['patch', 'branch'];

// ---------- the test command: split into words, never run through a shell ----------

export function parseCommand(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 500 || /[\0\r\n]/.test(text)) throw new ProjectError('The test command must be one line of 1 to 500 characters.');
  const argv = [];
  let cur = '';
  let quote = null;
  let any = false;
  for (const ch of text.trim()) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) { argv.push(cur); cur = ''; any = false; } continue; }
    cur += ch;
  }
  if (quote) throw new ProjectError('The test command has an unclosed quote.');
  if (cur || any) argv.push(cur);
  if (!argv.length) throw new ProjectError('The test command is empty.');
  return argv;
}

// What a test run reports, whatever the runner: TAP ("# pass 3"), pytest ("3 passed, 1 failed"), Python unittest
// ("Ran 4 tests" then "OK" or "FAILED (failures=1)"). Anything else falls back to the exit code.
export function parseCounts(output, code = 0) {
  const tap = (name) => output.match(new RegExp(`^# ${name} (\\d+)`, 'm'));
  if (tap('pass') || tap('fail')) return { passed: Number(tap('pass')?.[1] ?? 0), failed: Number(tap('fail')?.[1] ?? 0) };
  const count = (word) => Number(output.match(new RegExp(`(\\d+) ${word}\\b`))?.[1] ?? 0);
  if (/=+ .*\b(passed|failed|error)/.test(output) || /^\d+ (passed|failed)/m.test(output)) return { passed: count('passed'), failed: count('failed') + count('errors?') };
  const ran = output.match(/^Ran (\d+) tests?/m);
  if (ran) {
    const bad = Number(output.match(/failures=(\d+)/)?.[1] ?? 0) + Number(output.match(/errors=(\d+)/)?.[1] ?? 0);
    return { passed: Math.max(0, Number(ran[1]) - bad), failed: bad || (/^FAILED/m.test(output) ? 1 : 0) };
  }
  return code === 0 ? { passed: 1, failed: 0 } : { passed: 0, failed: 1 };
}

// ---------- .gitignore (the root file only: plain patterns, folders, anchors, ** and !) ----------

function patternToRegex(pat) {
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') {
      if (pat[i + 1] === '*') { re += pat[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += pat[i + 2] === '/' ? 2 : 1; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}

export function parseIgnore(text) {
  const rules = [];
  for (let line of String(text || '').split('\n')) {
    line = line.replace(/\r$/, '').replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); }
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.replace(/\/+$/, '');
    const anchored = line.includes('/');
    line = line.replace(/^\//, '');
    if (!line) continue;
    rules.push({ negate, dirOnly, re: new RegExp(`^${anchored ? '' : '(?:.*/)?'}${patternToRegex(line)}$`) });
  }
  return (rel, isDir) => {
    let ignored = false;
    for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(rel)) ignored = !r.negate;
    return ignored;
  };
}

// ---------- scanning ----------

// Lists the files a sandbox gets. Skips .git, node_modules, symlinks, ignored files and anything that looks like a
// credential, and refuses a project that is too big (so a mistyped folder like your home directory fails fast).
export async function scanProject(dir, limits = LIMITS, skip = []) {
  let root;
  try {
    root = await realpath(dir);
    if (!(await lstat(root)).isDirectory()) throw new Error('not a directory');
  } catch { throw new ProjectError(`The project folder does not exist or is not a folder: ${dir}`); }
  if (path.dirname(root) === root) throw new ProjectError('The project folder cannot be the root of the file system.');
  const ignored = parseIgnore(await readFile(path.join(root, '.gitignore'), 'utf8').catch(() => ''));
  const files = [];
  let totalBytes = 0;
  let skipped = 0;
  const fail = (what) => new ProjectError(`The project is too large (${what}). Point the server at a smaller folder, or add the big folders to .gitignore. Limits: ${limits.maxFiles} files and ${Math.round(limits.maxBytes / 1048576)} MB.`);
  async function walk(rel) {
    let entries;
    try { entries = await readdir(path.join(root, rel), { withFileTypes: true }); } catch { skipped++; return; } // unreadable folder: leave it out
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) { skipped++; continue; }
      if (skip.includes(r)) { skipped++; continue; } // the dependency folder is added separately
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || ignored(r, true) || isSecretPath(`${r}/x`)) { skipped++; continue; }
        await walk(r);
      } else if (e.isFile()) {
        if (ignored(r, false) || isSecretPath(r)) { skipped++; continue; }
        const size = await lstat(path.join(root, r)).then((st) => st.size, () => -1);
        if (size < 0) { skipped++; continue; }
        files.push({ path: r, size });
        totalBytes += size;
        if (files.length > limits.maxFiles) throw fail(`more than ${limits.maxFiles} files`);
        if (totalBytes > limits.maxBytes) throw fail(`more than ${Math.round(limits.maxBytes / 1048576)} MB`);
      }
    }
  }
  try { await walk(''); } catch (err) {
    if (err instanceof ProjectError) throw err;
    throw new ProjectError(`The project folder could not be read: ${err.message}`);
  }
  return { root, files, totalBytes, skipped };
}

export async function copyScan(scan, dest) {
  for (const f of scan.files) {
    const to = path.join(dest, f.path);
    await mkdir(path.dirname(to), { recursive: true });
    await copyFile(path.join(scan.root, f.path), to);
  }
}

// ---------- what the model sees ----------

const looksText = (buf) => !buf.subarray(0, 1024).includes(0);

// A file list plus the contents of a few key files, within a size budget. `baseline` holds files that earlier items in
// the same batch already changed or added: they are shown as they are now.
export async function buildContext(scan, { keyFiles = [], writable = DEFAULT_WRITABLE, baseline = {}, limits = LIMITS } = {}) {
  const sizes = new Map(scan.files.map((f) => [f.path, f.size]));
  for (const [p, content] of Object.entries(baseline)) sizes.set(p, Buffer.byteLength(content ?? ''));
  const paths = [...sizes.keys()].sort();
  const tree = paths.slice(0, limits.maxTreeLines).map((p) => `${p} (${sizes.get(p)} bytes)${p in baseline && !scan.files.some((f) => f.path === p) ? ' (new, from an item already approved)' : ''}`);
  if (paths.length > tree.length) tree.push(`... and ${paths.length - tree.length} more`);
  const inWritable = (p) => writable.some((w) => (w.endsWith('/') ? p.startsWith(w) : p === w));
  const order = [
    ...keyFiles,
    ...paths.filter((p) => MANIFESTS.includes(p)),
    ...paths.filter((p) => inWritable(p) && !keyFiles.includes(p)).sort((a, b) => sizes.get(a) - sizes.get(b)),
  ];
  let budget = limits.maxContextChars;
  const shown = [];
  const seen = new Set();
  for (const p of order) {
    if (seen.has(p) || !sizes.has(p) || budget <= 200 || isSecretPath(p)) continue;
    seen.add(p);
    let text = baseline[p];
    if (text === undefined) {
      const buf = await readFile(path.join(scan.root, p)).catch(() => null);
      if (!buf || !looksText(buf)) continue;
      text = buf.toString('utf8');
    }
    if (text === null || findSecrets(text).length) continue; // a file with a key in it is not sent to a model
    const clipped = text.length > limits.maxFileChars ? `${text.slice(0, limits.maxFileChars)}\n... (file continues)` : text;
    if (clipped.length > budget) continue;
    budget -= clipped.length;
    shown.push(`--- ${p}\n${clipped}`);
  }
  return `Files in the project (${paths.length}):\n${tree.join('\n')}\n\nKey files:\n${shown.join('\n\n')}`;
}

// ---------- the project object the pipeline works with ----------

// The sample orders API: the behavior this demo always had.
export function sampleProject(dir) {
  return {
    custom: false, dir, name: 'sample-app', testCommand: DEFAULT_TEST_COMMAND, argv: null, writable: DEFAULT_WRITABLE, keyFiles: ['src/orders.js'], moduleShim: true, depsDir: null, depsMode: 'link', passEnv: [], writeBack: 'patch',
    async context(baseline = {}) { return baseline['src/orders.js'] ?? readFile(path.join(dir, 'src/orders.js'), 'utf8'); },
    summary() { return { name: this.name, custom: false, testCommand: this.testCommand, writable: this.writable, writeBack: this.writeBack }; },
  };
}

export async function loadProject({ dir, testCommand, writable = DEFAULT_WRITABLE, keyFiles = [], deps, depsMode = 'link', passEnv = [], writeBack = 'patch', limits = LIMITS }) {
  if (typeof dir !== 'string' || !dir) throw new ProjectError('The project folder is missing.');
  const argv = parseCommand(testCommand ?? '');
  const allow = validateWritable(writable);
  if (!Array.isArray(keyFiles) || keyFiles.length > 8) throw new ProjectError('keyFiles must be a list of up to 8 files.');
  const keys = keyFiles.map((k) => checkRelative(k, 'A key file'));
  if (!DEPS_MODES.includes(depsMode)) throw new ProjectError(`The dependency mode must be one of: ${DEPS_MODES.join(', ')}.`);
  if (!WRITE_BACK.includes(writeBack)) throw new ProjectError(`--write-back must be one of: ${WRITE_BACK.join(', ')}.`);
  const env = validatePassEnv(passEnv);
  const depsDir = deps ? validateDepsDir(deps) : null;
  if (depsDir && allow.some((w) => (w.endsWith('/') ? `${depsDir}/`.startsWith(w) || w.startsWith(`${depsDir}/`) : w === depsDir || w.startsWith(`${depsDir}/`)))) {
    throw new ProjectError(`The dependency folder ${depsDir} cannot also be writable.`);
  }
  const skip = depsDir ? [depsDir] : [];
  const scan = await scanProject(dir, limits, skip);
  if (depsDir) {
    const real = await realpath(path.join(scan.root, depsDir)).catch(() => null);
    const isDir = real && (await stat(real)).isDirectory();
    if (!isDir || !real.startsWith(scan.root + path.sep)) throw new ProjectError(`The dependency folder ${depsDir} does not exist inside the project. Install the dependencies first (for example npm install).`);
  }
  return {
    custom: true, dir: scan.root, name: path.basename(scan.root), testCommand: testCommand.trim(), argv, writable: allow, keyFiles: keys, moduleShim: false, limits,
    depsDir, depsMode, passEnv: env, writeBack,
    context: async (baseline = {}) => buildContext(await scanProject(scan.root, limits, skip), { keyFiles: keys, writable: allow, baseline, limits }),
    summary() { return { name: this.name, custom: true, testCommand: this.testCommand, writable: this.writable, writeBack, files: scan.files.length, ...(depsDir ? { deps: depsDir, depsMode } : {}), ...(env.length ? { passEnv: env } : {}) }; },
  };
}

// ---------- start-up options: flags, then an optional factory.project.json next to the server ----------

const FLAGS = { '--app': 'app', '--test-command': 'testCommand', '--writable': 'writable', '--key-files': 'keyFiles', '--deps': 'deps', '--deps-mode': 'depsMode', '--pass-env': 'passEnv', '--write-back': 'writeBack' };

export function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    let [flag, value] = argv[i].split(/=(.*)/s, 2);
    if (!(flag in FLAGS)) throw new ProjectError(`Unknown option ${flag}. Options: ${Object.keys(FLAGS).join(', ')}.`);
    if (value === undefined) value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new ProjectError(`${flag} needs a value.`);
    out[FLAGS[flag]] = ['writable', 'keyFiles', 'passEnv'].includes(FLAGS[flag]) ? value.split(',').map((s) => s.trim()).filter(Boolean) : value;
  }
  return out;
}

// Returns the options for loadProject, or null when no project was given (the sample app is used).
export function projectOptions({ argv = [], file, cwd = process.cwd() } = {}) {
  let given = {};
  if (file && existsSync(file)) {
    let cfg;
    try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new ProjectError(`${path.basename(file)} is not valid JSON.`); }
    if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) throw new ProjectError(`${path.basename(file)} must be a JSON object.`);
    for (const k of Object.keys(cfg)) if (!Object.values(FLAGS).includes(k)) throw new ProjectError(`"${k}" is not a known project setting. Known: ${Object.values(FLAGS).join(', ')}.`);
    given = { ...cfg, ...(typeof cfg.app === 'string' ? { app: path.resolve(path.dirname(file), cfg.app) } : {}) };
  }
  const flags = parseCliArgs(argv);
  if (flags.app) flags.app = path.resolve(cwd, flags.app);
  const merged = { ...given, ...flags };
  if (!merged.app) {
    if (merged.testCommand || merged.writable || merged.keyFiles || merged.deps || merged.depsMode || merged.passEnv || merged.writeBack) throw new ProjectError('--test-command, --writable, --key-files, --deps, --deps-mode, --pass-env and --write-back only apply together with --app <folder>.');
    return null;
  }
  if (!merged.testCommand) throw new ProjectError('--app needs --test-command too, for example --test-command "pytest -q". The factory does not guess how to run your tests.');
  return { dir: merged.app, testCommand: merged.testCommand, ...(merged.writable ? { writable: merged.writable } : {}), ...(merged.keyFiles ? { keyFiles: merged.keyFiles } : {}), ...(merged.deps ? { deps: merged.deps } : {}), ...(merged.depsMode ? { depsMode: merged.depsMode } : {}), ...(merged.passEnv ? { passEnv: merged.passEnv } : {}), ...(merged.writeBack ? { writeBack: merged.writeBack } : {}) };
}
