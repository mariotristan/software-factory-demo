import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';

const DEFAULT_TMP_ROOT = new URL('../.tmp/', import.meta.url).pathname;
const ALLOWED_PREFIXES = ['src/', 'test/'];

function assertSafe(p) {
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
      const targets = files.map((f) => ({ rel: assertSafe(f.path), content: f.content }));
      for (const { rel, content } of targets) {
        const abs = path.join(dir, rel);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, content);
      }
    },
    runTests() {
      return new Promise((resolve) => {
        // Minimal environment: model-written tests must never see the API key, and a parent
        // `node --test` leaks NODE_TEST_CONTEXT, which switches the child to a machine-readable reporter.
        const env = { PATH: process.env.PATH, HOME: process.env.HOME };
        execFile(process.execPath, ['--test', '--test-reporter=tap', 'test/*.test.js'], { cwd: dir, env, timeout: 30_000 }, (err, stdout, stderr) => {
          const output = `${stdout}${stderr}`;
          const counts = parseCounts(output);
          if (err && counts.failed === 0 && counts.passed === 0) counts.failed = 1; // crash or timeout
          resolve({ ...counts, output });
        });
      });
    },
    cleanup() {
      return rm(dir, { recursive: true, force: true });
    },
  };
}
