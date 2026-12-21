import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createSandbox } from './sandbox.js';
import { plan, code, review } from './agents.js';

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
    const { files } = await code(llm, planText, sourceText);
    sandbox = await createSandbox(srcDir);
    const originals = await Promise.all(files.map((f) => readFile(path.join(srcDir, f.path), 'utf8').catch(() => null)));
    await sandbox.applyFiles(files);
    const diffText = files.map((f, i) => diffFile(f, originals[i])).join('\n\n');
    send({ type: 'log', stage: 'coder', text: `Changed ${files.length} file(s): ${files.map((f) => f.path).join(', ')}` });
    send({ type: 'output', stage: 'coder', kind: 'diff', content: diffText });
    stage('coder', 'done');

    begin('tester');
    send({ type: 'log', stage: 'tester', text: 'Running the test suite...' });
    const tests = await sandbox.runTests();
    send({ type: 'output', stage: 'tester', kind: 'tests', content: `${tests.passed} passed, ${tests.failed} failed` });
    if (tests.failed > 0) {
      stage('tester', 'failed');
      send({ type: 'end', outcome: 'failed' });
      return;
    }
    stage('tester', 'done');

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
    const approved = await waitForApproval();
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
