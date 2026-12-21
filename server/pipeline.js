import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createSandbox } from './sandbox.js';
import { plan, code, fix, review } from './agents.js';

export const MAX_FIXES = 2;

// Line-set diff: enough to show a client what changed without a full diff algorithm.
function diffFile(file, oldText) {
  const header = [`+++ ${file.path}`];
  const next = file.content.split('\n');
  if (oldText == null) return [...header, ...next.map((l) => `+${l}`)].join('\n');
  const prev = oldText.split('\n');
  const prevSet = new Set(prev);
  const nextSet = new Set(next);
  return [
    `--- ${file.path}`,
    ...header,
    ...prev.filter((l) => !nextSet.has(l)).map((l) => `-${l}`),
    ...next.filter((l) => !prevSet.has(l)).map((l) => `+${l}`),
  ].join('\n');
}

export async function runPipeline({ llm, requirement, srcDir, emit, waitForApproval, now = Date.now }) {
  const t0 = now();
  const send = (e) => emit({ at: now() - t0, ...e });
  const stage = (id, status) => send({ type: 'stage', stage: id, status });
  let current = 'requirement';
  let sandbox;

  const begin = (id) => { current = id; stage(id, 'running'); };

  try {
    begin('requirement');
    send({ type: 'log', stage: 'requirement', text: requirement });
    stage('requirement', 'done');

    begin('planner');
    const sourceText = await readFile(path.join(srcDir, 'src/orders.js'), 'utf8');
    const planText = await plan(llm, requirement, sourceText);
    send({ type: 'output', stage: 'planner', kind: 'plan', content: planText });
    stage('planner', 'done');

    begin('coder');
    const first = await code(llm, planText, sourceText);
    sandbox = await createSandbox(srcDir);
    const originals = new Map(); // path -> original text from the sample app (null if new)
    const written = new Map(); // path -> latest content written by the agent
    const apply = async (files) => {
      for (const f of files) {
        if (!originals.has(f.path)) originals.set(f.path, await readFile(path.join(srcDir, f.path), 'utf8').catch(() => null));
      }
      const before = files.map((f) => written.get(f.path) ?? originals.get(f.path));
      await sandbox.applyFiles(files);
      for (const f of files) written.set(f.path, f.content);
      return files.map((f, k) => diffFile(f, before[k])).join('\n\n');
    };
    const firstDiff = await apply(first.files);
    send({ type: 'log', stage: 'coder', text: `Changed ${first.files.length} file(s): ${first.files.map((f) => f.path).join(', ')}` });
    send({ type: 'output', stage: 'coder', kind: 'diff', content: firstDiff });
    stage('coder', 'done');

    let tests;
    let fixes = 0;
    for (;;) {
      begin('tester');
      send({ type: 'log', stage: 'tester', text: fixes ? `Running the tests again (after fix ${fixes})...` : 'Running the test suite...' });
      tests = await sandbox.runTests();
      send({ type: 'output', stage: 'tester', kind: 'tests', content: `${tests.passed} passed, ${tests.failed} failed` });
      if (tests.failed === 0) break;
      stage('tester', 'failed');
      if (fixes >= MAX_FIXES) {
        send({ type: 'end', outcome: 'failed' });
        return;
      }
      fixes++;
      begin('coder');
      send({ type: 'log', stage: 'coder', text: `Tests failed. Reading the failure and fixing it (attempt ${fixes} of ${MAX_FIXES}).` });
      const fixed = await fix(llm, planText, [...written].map(([p, content]) => ({ path: p, content })), tests.output);
      const fixDiff = await apply(fixed.files);
      send({ type: 'output', stage: 'coder', kind: 'diff', content: fixDiff });
      stage('coder', 'done');
    }
    stage('tester', 'done');

    const diffText = [...written].map(([p, content]) => diffFile({ path: p, content }, originals.get(p))).join('\n\n');
    begin('security');
    const { findings } = await review(llm, diffText);
    const text = findings.length ? findings.map((f) => `- ${f.severity}: ${f.note}`).join('\n') : 'No findings.';
    send({ type: 'output', stage: 'security', kind: 'findings', content: text });
    if (findings.some((f) => f.severity === 'high')) {
      stage('security', 'failed');
      send({ type: 'end', outcome: 'failed' });
      return;
    }
    stage('security', 'done');

    current = 'deployer';
    send({ type: 'gate', stage: 'deployer', status: 'waiting' });
    const approved = await waitForApproval({ changes: Object.fromEntries(written), originals: Object.fromEntries(originals) });
    send({ type: 'gate', stage: 'deployer', status: approved ? 'approved' : 'rejected' });
    if (!approved) {
      send({ type: 'end', outcome: 'rejected' });
      return;
    }
    stage('deployer', 'running');
    send({ type: 'log', stage: 'deployer', text: 'Deploying to staging...' });
    send({ type: 'output', stage: 'deployer', kind: 'deploy', content: 'Deployed to staging (simulated).' });
    stage('deployer', 'done');
    send({
      type: 'metrics',
      cycleSeconds: Math.round((now() - t0) / 1000),
      checksPassed: tests.passed + 1,
      checksTotal: tests.passed + tests.failed + 1,
      fixes,
    });
    send({ type: 'end', outcome: 'deployed' });
  } catch (err) {
    send({ type: 'error', message: err.message });
    stage(current, 'failed');
    send({ type: 'end', outcome: 'failed' });
  } finally {
    await sandbox?.cleanup();
  }
}
