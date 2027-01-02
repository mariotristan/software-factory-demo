import { mkdir, mkdtemp, rm, writeFile, symlink, cp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { assertWritable, scanProject, copyScan, parseCounts, sampleProject, DEFAULT_WRITABLE } from './project.js';

const DEFAULT_TMP_ROOT = new URL('../.tmp/', import.meta.url).pathname;
// Paths the agents may write: src/ and test/ unless the project says otherwise.
export const assertSafePath = (p, allow = DEFAULT_WRITABLE) => assertWritable(p, allow);

// Makes the installed packages available: a symbolic link (fast; the folder itself is never writable by the agents,
// but a test could still write through the link, so use "copy" for code you do not trust) or a full copy.
async function addDependencies(root, dir, project) {
  const from = path.join(root, project.depsDir);
  const to = path.join(dir, project.depsDir);
  await mkdir(path.dirname(to), { recursive: true });
  if (project.depsMode === 'copy') await cp(from, to, { recursive: true, verbatimSymlinks: true });
  else await symlink(from, to, 'dir');
}

// Only these variables reach the tests: PATH and HOME, plus the names the operator listed (never keys or tokens: loadProject refuses those).
export function testEnv(project, source = process.env) {
  const env = { PATH: source.PATH, HOME: source.HOME, PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of project.passEnv ?? []) if (source[name] !== undefined) env[name] = source[name];
  return env;
}

// Runs the tests once on the untouched copy, so a project that already fails is reported as such before any agent runs.
export async function checkBaseline(srcDir, project, { timeoutMs = 60_000 } = {}) {
  const sb = await createSandbox(srcDir, project);
  try {
    const r = await sb.runTests({ timeoutMs });
    return { ok: r.failed === 0, passed: r.passed, failed: r.failed, output: r.output };
  } finally { await sb.cleanup(); }
}

// `project` says how to run the tests and which paths may be written; without one it is the sample app.
export async function createSandbox(srcDir, project = sampleProject(srcDir)) {
  const tmpRoot = process.env.SANDBOX_TMP || DEFAULT_TMP_ROOT; // override lets tests isolate their sandboxes
  await mkdir(tmpRoot, { recursive: true });
  const dir = await mkdtemp(path.join(tmpRoot, 'run-'));
  try {
    const scan = await scanProject(srcDir, project.limits, project.depsDir ? [project.depsDir] : []);
    await copyScan(scan, dir);
    if (project.depsDir) await addDependencies(scan.root, dir, project); // no .git, node_modules, symlinks, ignored files or credentials
    if (project.moduleShim) await writeFile(path.join(dir, 'package.json'), '{"type":"module"}\n');
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }

  return {
    dir,
    async applyFiles(files) {
      const targets = files.map((f) => ({ rel: assertSafePath(f.path, project.writable), content: f.content }));
      for (const { rel, content } of targets) {
        const abs = path.join(dir, rel);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, content);
      }
    },
    // Runs the sandbox tests in their own process group, so a timeout or an abort kills `node --test`
    // and every test subprocess it started (a runaway test must not outlive its run).
    runTests({ signal, timeoutMs = 30_000 } = {}) {
      return new Promise((resolve) => {
        const finish = (output, code, stopped) => {
          const counts = parseCounts(output, code);
          if (stopped) counts.failed = Math.max(1, counts.failed); // a timeout or abort is never a pass, even after partial output
          else if (code !== 0 && counts.failed === 0) counts.failed = 1; // a failing exit code with no failures counted (crash)
          resolve({ ...counts, output });
        };
        if (signal?.aborted) return finish('Run cancelled\n', 1, true);
        // Minimal environment: model-written tests must never see the API key, and a parent
        // `node --test` leaks NODE_TEST_CONTEXT, which switches the child to a machine-readable reporter.
        // PYTHONDONTWRITEBYTECODE: a file rewritten within the same second as the last run would otherwise be shadowed by stale bytecode.
        const env = testEnv(project);
        // The sample app runs node's own test runner. A custom command is split into words and run directly, never through a shell.
        const [cmd, ...args] = project.argv ?? [process.execPath, '--test', '--test-reporter=tap', 'test/*.test.js'];
        const child = spawn(cmd, args, { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        let stopped = false;
        const collect = (d) => { if (output.length < 1_000_000) output += d; };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        const killGroup = () => {
          stopped = true;
          try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
        };
        const timer = setTimeout(killGroup, timeoutMs);
        signal?.addEventListener('abort', killGroup, { once: true });
        child.on('error', () => { clearTimeout(timer); finish(output, 1, true); });
        child.on('close', (code) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', killGroup);
          finish(output, code, stopped);
        });
      });
    },
    cleanup() {
      return rm(dir, { recursive: true, force: true });
    },
  };
}
