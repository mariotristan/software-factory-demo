// Gives an approved change back to the person's own project. A "ship target" is one entry in TARGETS:
//   patch   a git-format patch as text. Nothing is written to the project folder.
//   branch  a new branch (factory/...) in the project's git repository, made with git plumbing and a temporary index, so
//           the working tree, the current branch and the index are never touched. Nothing is pushed anywhere.
// Both use the same rules as the sandbox: only paths the project allows are written, files that look like they hold a
// credential are refused, and the patch is made against the files as they are in the project folder now.
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, lstat, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertWritable } from './project.js';
import { findSecrets } from '../web/export.js';

export class WriteBackError extends Error {}

const MAX_FILES = 200;
const MAX_CHARS = 1_000_000;
const IDENT = { GIT_AUTHOR_NAME: 'Software Factory', GIT_AUTHOR_EMAIL: 'factory@localhost', GIT_COMMITTER_NAME: 'Software Factory', GIT_COMMITTER_EMAIL: 'factory@localhost' };

function git(args, { cwd, env = {}, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, {
      cwd, maxBuffer: 20 * 1024 * 1024, encoding: 'utf8',
      // No user or system configuration, no prompts, no credentials: the repository is only ever read and written locally.
      env: { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...IDENT, ...env },
    }, (err, stdout, stderr) => (err ? reject(new WriteBackError(`git ${args[0]} failed: ${(stderr || err.message).trim().slice(0, 300)}`)) : resolve(stdout)));
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

// Checks every path and content, and reads the file as it is in the project folder now (null for a new file).
export async function prepareChanges(project, changes) {
  const entries = Object.entries(changes ?? {});
  if (!entries.length) throw new WriteBackError('This item changed no files.');
  if (entries.length > MAX_FILES) throw new WriteBackError(`Too many files to write back (more than ${MAX_FILES}).`);
  const root = await realpath(project.dir);
  const files = [];
  for (const [p, content] of entries) {
    let rel;
    try { rel = assertWritable(p, project.writable); } catch { throw new WriteBackError(`Not written back, the path is not allowed: ${JSON.stringify(p)}`); }
    if (typeof content !== 'string' || content.length > MAX_CHARS) throw new WriteBackError(`Not written back, the content of ${rel} is missing or too large.`);
    if (findSecrets(content).length) throw new WriteBackError(`Not written back: ${rel} looks like it contains a key or token.`);
    const abs = path.join(root, rel);
    let original = null;
    const st = await lstat(abs).catch(() => null);
    if (st) {
      if (!st.isFile()) throw new WriteBackError(`Not written back: ${rel} is not a regular file in the project.`);
      original = await readFile(abs, 'utf8');
    }
    if (original !== content) files.push({ path: rel, content, original });
  }
  if (!files.length) throw new WriteBackError('Nothing to write back: the project already has these files.');
  return files;
}

async function withTemp(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'factory-writeback-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

// A patch in git diff format, made in a throwaway repository: a/ and b/ paths relative to the project folder.
async function patchTarget({ files }) {
  return withTemp(async (tmp) => {
    const repo = path.join(tmp, 'r');
    await mkdir(repo);
    const put = async (rel, text) => { const abs = path.join(repo, rel); await mkdir(path.dirname(abs), { recursive: true }); await writeFile(abs, text); };
    const opts = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];
    await git(['init', '-q'], { cwd: repo });
    for (const f of files) if (f.original !== null) await put(f.path, f.original);
    await git([...opts, 'add', '-A'], { cwd: repo });
    await git([...opts, 'commit', '-q', '--allow-empty', '-m', 'before'], { cwd: repo });
    for (const f of files) await put(f.path, f.content);
    await git([...opts, 'add', '-A'], { cwd: repo });
    const patch = await git([...opts, 'diff', '--cached', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'], { cwd: repo });
    return { target: 'patch', filename: 'factory-change.patch', patch, files: files.map((f) => f.path) };
  });
}

export const branchName = (title, now = Date.now()) => {
  const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '') || 'change';
  return `factory/${slug}-${Number(now).toString(36)}`;
};

async function branchTarget({ project, files, title, now }) {
  const cwd = await realpath(project.dir);
  await git(['rev-parse', '--show-toplevel'], { cwd }).catch(() => { throw new WriteBackError('The project folder is not a git repository, so a branch cannot be made. Use the patch instead.'); });
  const prefix = (await git(['rev-parse', '--show-prefix'], { cwd })).trim();
  const head = await git(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd }).then((s) => s.trim(), () => { throw new WriteBackError('The repository has no commit yet, so a branch cannot be made. Use the patch instead.'); });
  const name = branchName(title, now);
  await git(['check-ref-format', '--branch', name], { cwd });
  return withTemp(async (tmp) => {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') }; // a private index: the real one is never read or written
    await git(['read-tree', head], { cwd, env });
    for (const f of files) {
      const repoPath = `${prefix}${f.path}`;
      const sha = (await git(['hash-object', '-w', '--stdin'], { cwd, env, input: f.content })).trim();
      const mode = (await git(['ls-tree', head, '--', repoPath], { cwd, env })).split(/\s/)[0] || '100644';
      await git(['update-index', '--add', '--cacheinfo', `${mode},${sha},${repoPath}`], { cwd, env });
    }
    const tree = (await git(['write-tree'], { cwd, env })).trim();
    const message = `Factory: ${String(title).replace(/[\r\n]+/g, ' ').slice(0, 100)}\n\nApproved in the software factory demo. Review this branch, then merge it yourself or delete it.`;
    const commit = (await git(['commit-tree', tree, '-p', head, '-m', message], { cwd, env })).trim();
    await git(['update-ref', `refs/heads/${name}`, commit, ''], { cwd }); // the empty old value: fails if the branch exists
    return { target: 'branch', branch: name, commit, files: files.map((f) => f.path) };
  });
}

// `writes`: the target changes the project folder's repository, so the operator must switch it on and the person must confirm.
export const TARGETS = {
  patch: { writes: false, run: patchTarget },
  branch: { writes: true, run: branchTarget },
};

export function availableTargets(project) {
  return Object.entries(TARGETS).filter(([name, t]) => !t.writes || project.writeBack === name).map(([name]) => name);
}

export async function writeBack({ project, target, changes, title, confirmed = false, now = Date.now() }) {
  const t = Object.hasOwn(TARGETS, target) ? TARGETS[target] : null;
  if (!t) throw new WriteBackError(`Unknown target. Choose one of: ${Object.keys(TARGETS).join(', ')}.`);
  if (!availableTargets(project).includes(target)) throw new WriteBackError(`Writing a ${target} is not switched on. The person who starts the server turns it on with --write-back ${target}.`);
  if (t.writes && confirmed !== true) throw new WriteBackError(`Confirm first: this writes a new ${target} in your project folder.`);
  const files = await prepareChanges(project, changes);
  return t.run({ project, files, title, now });
}
