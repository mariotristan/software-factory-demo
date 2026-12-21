import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const DEFAULT_TMP_ROOT = new URL('../.tmp/', import.meta.url).pathname;
const ALLOWED_PREFIXES = ['src/', 'test/'];

export function assertSafePath(p) {
  const bad = () => new Error(`Unsafe path: ${JSON.stringify(p)}`);
  if (typeof p !== 'string' || p === '' || p.includes('\\') || p.includes('\0')) throw bad();
  if (path.posix.isAbsolute(p) || p.split('/').includes('..')) throw bad();
  const norm = path.posix.normalize(p);
  if (!ALLOWED_PREFIXES.some((pre) => norm.startsWith(pre)) || norm.endsWith('/')) throw bad();
  return norm;
}

function parseCounts(output) {
  const num = (name) => Number(output.match(new RegExp(`^# ${name} (\\d+)`, 'm'))?.[1] ?? 0);
  return { passed: num('pass'), failed: num('fail') };
}

export async function createSandbox(srcDir) {
  const tmpRoot = process.env.SANDBOX_TMP || DEFAULT_TMP_ROOT; // override lets tests isolate their sandboxes
  await mkdir(tmpRoot, { recursive: true });
  const dir = await mkdtemp(path.join(tmpRoot, 'run-'));
  await cp(srcDir, dir, { recursive: true });
  await writeFile(path.join(dir, 'package.json'), '{"type":"module"}\n');

  return {
    dir,
    async applyFiles(files) {
      const targets = files.map((f) => ({ rel: assertSafePath(f.path), content: f.content }));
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
          const counts = parseCounts(output);
          if ((stopped || code !== 0) && counts.failed === 0 && counts.passed === 0) counts.failed = 1; // crash, timeout or abort
          resolve({ ...counts, output });
        };
        if (signal?.aborted) return finish('Run cancelled\n', 1, true);
        // Minimal environment: model-written tests must never see the API key, and a parent
        // `node --test` leaks NODE_TEST_CONTEXT, which switches the child to a machine-readable reporter.
        const env = { PATH: process.env.PATH, HOME: process.env.HOME };
        const child = spawn(process.execPath, ['--test', '--test-reporter=tap', 'test/*.test.js'], {
          cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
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
