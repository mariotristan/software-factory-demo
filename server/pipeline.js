import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createSandbox, assertSafePath } from './sandbox.js';
import { sampleProject } from './project.js';
import { plan, code, fix, fixSecurity, review, clarify } from './agents.js';
import { DEFAULT_POLICY } from '../web/policy.js';
import { DEFAULT_SETTINGS, DEFAULT_MODEL } from '../web/settings.js';
import { reduce, initialState } from '../web/state.js';
import { costOf } from '../web/metrics.js';
import { checkRules } from './rules.js';

class BudgetStop extends Error {} // the person chose Stop at a budget or policy gate

const describeViolation = (v) => `- ${v.rule}: ${v.detail}${v.file ? ` (${v.file}${v.line ? `:${v.line}` : ''})` : ''}`;

export const MAX_FIXES = 2;
export const MAX_SECURITY_FIXES = 1; // medium findings go back to the coder this many times; high ones stop the run

// Line-set diff: enough to show a client what changed without a full diff algorithm.
export function diffFile(file, oldText) {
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

export async function runPipeline({ llm: model, requirement, srcDir, project: projectIn, emit, waitForApproval, onPlan, hold, isStopped, askQuestions, policy = DEFAULT_POLICY, baseline = {}, agents = DEFAULT_SETTINGS.agents, deliver, now = Date.now, signal, budget, rules = [] }) {
  const t0 = now();
  const project = projectIn ?? sampleProject(srcDir); // the sample orders API unless the operator chose a project
  const send = (e) => { if (e.type === 'usage') meter(e); emit({ at: now() - t0, ...e }); };
  // Budget gate: `budget` is { limits: { perRequest, perRun }, run: { spent } }, shared by every item of a run, in US
  // dollars at the illustrative prices. Local calls have no price and add nothing. Without a cap nothing here acts.
  let laneUsage = initialState();
  let laneSpent = 0;
  const waived = new Set(); // scopes the person chose to continue past for this item
  const meter = (e) => {
    laneUsage = reduce(laneUsage, e);
    const spent = costOf(laneUsage.usage) ?? 0;
    if (budget?.run) budget.run.spent += spent - laneSpent;
    laneSpent = spent;
  };
  const stage = (id, status) => send({ type: 'stage', stage: id, status });
  let current = 'requirement';
  // Every model call reports its token usage, tagged with the stage that asked.
  // The agent settings name the default Claude model when nothing else is chosen. That means "the provider's own
  // model", so a provider with a different model (set in factory.config.json) is not sent a Claude name.
  const modelFor = (opts) => (opts?.model === DEFAULT_MODEL && model.defaultModel ? model.defaultModel : opts?.model ?? model.defaultModel ?? DEFAULT_MODEL);
  const guard = async () => {
    if (!budget) return;
    for (;;) {
      const trip = overCap();
      if (!trip) return;
      await budgetGate(trip);
    }
  };
  const llm = { replyFormat: model.capabilities?.replyFormat, // how the code-writing agents are asked to reply
    complete: async (system, user, opts) => { await guard(); return model.complete(system, user, { ...opts, ...(opts?.model === DEFAULT_MODEL && model.defaultModel ? { model: model.defaultModel } : {}), onUsage: (u) => send({ type: 'usage', stage: current, model: modelFor(opts), ...(model.id ? { provider: model.id } : {}), ...(model.capabilities?.local === true ? { local: true } : {}), ...u }) }); },
    // An agent whose reply did not parse is asked once more; say so in the log of the stage that asked.
    onRetry: ({ what, problem }) => send({ type: 'log', stage: current, text: `${what}'s reply could not be used (${problem.replace(/\.$/, '')}). Asking once more.` }) };
  let sandbox;

  // The model calls still to come after this one: the stages that call a model and have not started.
  const CALLING = ['planner', 'coder', 'security'];
  const callsAhead = () => {
    const i = CALLING.indexOf(current);
    const later = i < 0 ? CALLING : CALLING.slice(i + 1);
    return later.filter((s) => s !== 'security' || agents.reviewer?.enabled !== false).length;
  };
  // Which cap the next call would cross, if any. The next call is guessed at the average hosted call so far.
  function overCap() {
    const u = laneUsage.usage;
    const hosted = u ? u.calls - (u.local?.calls ?? 0) : 0;
    const next = hosted > 0 ? laneSpent / hosted : 0;
    const estimateLeft = next > 0 ? next * (1 + callsAhead()) : null;
    const lim = budget.limits ?? {};
    if (Number.isFinite(lim.perRequest) && !waived.has('request') && laneSpent + next > lim.perRequest) return { scope: 'request', cap: lim.perRequest, spent: laneSpent, estimateLeft };
    if (Number.isFinite(lim.perRun) && !waived.has('run') && budget.run.spent + next > lim.perRun) return { scope: 'run', cap: lim.perRun, spent: budget.run.spent, estimateLeft };
    return null;
  }
  // Pauses before a call that would go over a cap. Continue waives that cap for this item; raising it sets the new cap
  // for the whole run; stop ends the item as stopped by the person (BudgetStop is caught below).
  async function budgetGate(info) {
    const stageId = current;
    send({ type: 'stage', stage: stageId, status: 'waiting' });
    send({ type: 'gate', kind: 'budget', stage: stageId, status: 'waiting', budget: info });
    const answer = await waitForApproval({ kind: 'budget', budget: info });
    if (isStopped?.()) throw new Error('stopped');
    const approved = answer === true || answer?.approved === true;
    const raised = approved && Number.isFinite(answer?.cap) && answer.cap > info.cap ? answer.cap : null;
    if (raised !== null) budget.limits[info.scope === 'run' ? 'perRun' : 'perRequest'] = raised;
    else if (approved) waived.add(info.scope);
    send({ type: 'gate', kind: 'budget', stage: stageId, status: approved ? 'approved' : 'rejected', decision: approved ? (raised !== null ? 'raise' : 'continue') : 'stop', budget: { scope: info.scope, cap: raised ?? info.cap } });
    if (!approved) throw new BudgetStop();
    send({ type: 'stage', stage: stageId, status: 'running' });
  }

  // The policy gate: the item stops here and a person chooses Override (go on to the approval gate, recorded in the
  // audit trail) or Stop. The rules themselves are never changed from here.
  async function policyGate(violations) {
    send({ type: 'stage', stage: 'tester', status: 'waiting' });
    send({ type: 'gate', kind: 'policy', stage: 'tester', status: 'waiting', policy: { violations } });
    const answer = await waitForApproval({ kind: 'policy', policy: { violations } });
    if (isStopped?.()) throw new Error('stopped');
    const approved = answer === true;
    send({ type: 'gate', kind: 'policy', stage: 'tester', status: approved ? 'approved' : 'rejected', decision: approved ? 'override' : 'stop', policy: { violations } });
    if (!approved) throw new BudgetStop();
    send({ type: 'stage', stage: 'tester', status: 'done' });
  }

  // `hold` lets the presenter pause this lane before a stage starts; `isStopped` tells a stop from a failure.
  const begin = async (id) => { await hold?.(id, send); current = id; stage(id, 'running'); };

  try {
    await begin('requirement');
    send({ type: 'log', stage: 'requirement', text: requirement });
    // Optional: a vague request pauses for one or two questions. The answers are added to what the planner reads.
    let planRequirement = requirement;
    if (agents.clarifier?.enabled === true && askQuestions) {
      const { questions } = await clarify(llm, requirement, agents.clarifier, project);
      if (questions.length) {
        send({ type: 'clarify', status: 'asking', questions });
        const answers = await askQuestions(questions);
        const given = Array.isArray(answers) && answers.length === questions.length && answers.some((a) => typeof a === 'string' && a.trim());
        if (given) {
          const pairs = questions.map((question, i) => ({ question, answer: String(answers[i] ?? '').trim().slice(0, 500) }));
          send({ type: 'clarify', status: 'answered', answers: pairs });
          planRequirement = `${requirement}\n\nClarifications from the requester:\n${pairs.map((p) => `Q: ${p.question}\nA: ${p.answer || '(no answer)'}`).join('\n')}`;
        } else {
          send({ type: 'clarify', status: 'skipped' });
        }
      }
    }
    stage('requirement', 'done');

    await begin('planner');
    // `baseline` is what earlier items already shipped: this item starts from it, not from the original source.
    const sourceText = await project.context(baseline);
    const planText = await plan(llm, planRequirement, sourceText, agents.planner, project);
    send({ type: 'output', stage: 'planner', kind: 'plan', content: planText });
    stage('planner', 'done');
    await onPlan?.(planText);

    await begin('coder');
    const first = await code(llm, planText, sourceText, agents.coder, project);
    sandbox = await createSandbox(srcDir, project);
    const originals = new Map(Object.entries(baseline)); // path -> text this item started from (null if new)
    const shippedFiles = Object.entries(baseline).map(([p, content]) => ({ path: p, content }));
    for (const f of shippedFiles) assertSafePath(f.path, project.writable);
    if (shippedFiles.length) await sandbox.applyFiles(shippedFiles);
    const written = new Map(); // path -> latest content written by the agent
    const apply = async (files) => {
      for (const f of files) assertSafePath(f.path, project.writable); // validate before reading anything from disk
      for (const f of files) {
        // Read from the sandbox copy (which has no symlinks), before this path is first written.
        if (!originals.has(f.path)) originals.set(f.path, await readFile(path.join(sandbox.dir, f.path), 'utf8').catch(() => null));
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
    let securityFixes = 0;
    let lastFindings = [];
    for (;;) {
      for (;;) {
        await begin('tester');
        send({ type: 'log', stage: 'tester', text: fixes || securityFixes ? 'Running the tests again...' : 'Running the test suite...' });
        tests = await sandbox.runTests({ signal });
        send({ type: 'output', stage: 'tester', kind: 'tests', content: `${tests.passed} passed, ${tests.failed} failed` });
        if (tests.failed === 0) break;
        stage('tester', 'failed');
        if (fixes >= policy.maxFixes) {
          send({ type: 'log', stage: 'tester', text: `Still failing after ${fixes} fix attempt${fixes === 1 ? '' : 's'}. A person needs to look at this.` });
          send({ type: 'end', outcome: 'failed' });
          return;
        }
        fixes++;
        await begin('coder');
        send({ type: 'log', stage: 'coder', text: `Tests failed. Reading the failure and fixing it (attempt ${fixes} of ${policy.maxFixes}).` });
        const fixed = await fix(llm, planText, [...written].map(([p, content]) => ({ path: p, content })), tests.output, agents.fixer, project);
        const fixDiff = await apply(fixed.files);
        send({ type: 'output', stage: 'coder', kind: 'diff', content: fixDiff });
        stage('coder', 'done');
      }
      stage('tester', 'done');

      // Policy as code: the rules file's checks run after the tester and before the review and the gate. They are
      // deterministic, so the same files always give the same answer; a model only explains, it never decides.
      if (rules.length) {
        const violations = checkRules(rules, { written, originals });
        send({ type: 'policy', status: violations.length ? 'violated' : 'passed', rules: rules.length, violations });
        if (violations.length) {
          const summary = violations.map(describeViolation).join('\n');
          send({ type: 'log', stage: 'tester', text: `Policy: ${violations.length} violation${violations.length === 1 ? '' : 's'}.\n${summary}` });
          const fixable = violations.filter((v) => v.onViolation === 'fix');
          const blocking = violations.filter((v) => v.onViolation === 'block');
          if (!blocking.length && fixable.length && fixes < policy.maxFixes) {
            stage('tester', 'failed');
            fixes++;
            await begin('coder');
            send({ type: 'log', stage: 'coder', text: `A policy rule was broken. Fixing it (attempt ${fixes} of ${policy.maxFixes}).` });
            const fixed = await fix(llm, planText, [...written].map(([p, content]) => ({ path: p, content })), `Policy rules broken (fix these, keep the tests passing):\n${summary}`, agents.fixer, project);
            send({ type: 'output', stage: 'coder', kind: 'diff', content: await apply(fixed.files) });
            stage('coder', 'done');
            continue; // tests, the rules and the review run again on the fixed code
          }
          // A "block" rule, or a "fix" rule still broken after the fix attempts: only a person can let it through.
          await policyGate(violations);
        }
      }

      const diffText = [...written].map(([p, content]) => diffFile({ path: p, content }, originals.get(p))).join('\n\n');
      await begin('security');
      if (agents.reviewer?.enabled === false) {
        send({ type: 'log', stage: 'security', text: 'The security review is switched off in the settings, so this step was skipped.' });
        lastFindings = [];
        stage('security', 'done');
        break;
      }
      const { findings } = await review(llm, diffText, agents.reviewer, project);
      const text = findings.length ? findings.map((f) => `- ${f.severity}: ${f.note}`).join('\n') : 'No findings.';
      send({ type: 'output', stage: 'security', kind: 'findings', content: text });
      lastFindings = findings;
      if (findings.some((f) => f.severity === 'high' || (policy.securityBlocksOn === 'medium' && f.severity === 'medium'))) {
        stage('security', 'failed');
        send({ type: 'end', outcome: 'failed' });
        return;
      }
      const medium = findings.filter((f) => f.severity === 'medium');
      if (medium.length && securityFixes < MAX_SECURITY_FIXES) {
        stage('security', 'failed');
        securityFixes++;
        await begin('coder');
        send({ type: 'log', stage: 'coder', text: `Security found a problem. Fixing it (attempt ${securityFixes} of ${MAX_SECURITY_FIXES}).` });
        const fixed = await fixSecurity(llm, planText, [...written].map(([p, content]) => ({ path: p, content })), medium.map((f) => `- ${f.note}`).join('\n'), agents.securityFixer, project);
        send({ type: 'output', stage: 'coder', kind: 'diff', content: await apply(fixed.files) });
        stage('coder', 'done');
        continue; // tests, then the review, run again on the fixed code
      }
      stage('security', 'done');
      break;
    }

    current = 'deployer';
    send({ type: 'gate', kind: 'approval', stage: 'deployer', status: 'waiting' });
    const decision = await waitForApproval({ changes: Object.fromEntries(written), originals: Object.fromEntries(originals), clean: lastFindings.length === 0 });
    if (decision === 'merged') { // another lane's change absorbed this one: nothing of its own to deploy
      send({ type: 'gate', kind: 'approval', stage: 'deployer', status: 'merged' });
      send({ type: 'end', outcome: 'merged' });
      return;
    }
    if (isStopped?.()) {
      send({ type: 'end', outcome: 'stopped' });
      return;
    }
    const approved = decision === true;
    send({ type: 'gate', kind: 'approval', stage: 'deployer', status: approved ? 'approved' : 'rejected' });
    if (!approved) {
      send({ type: 'end', outcome: 'rejected' });
      return;
    }
    stage('deployer', 'running');
    if (deliver) {
      // A person approved. Open a pull request for the change; a person merges it (or not) on GitHub.
      send({ type: 'log', stage: 'deployer', text: 'Opening a pull request for review...' });
      const pr = await deliver({ requirement, plan: planText, changes: Object.fromEntries(written), findings: lastFindings, tests: { passed: tests.passed, failed: tests.failed }, signal });
      send({ type: 'output', stage: 'deployer', kind: 'deploy', content: `Opened pull request #${pr.number}: ${pr.url}. It is not merged: a person reviews and merges it on GitHub.` });
    } else {
      send({ type: 'log', stage: 'deployer', text: 'Deploying to staging...' });
      send({ type: 'output', stage: 'deployer', kind: 'deploy', content: 'Deployed to staging (simulated).' });
    }
    stage('deployer', 'done');
    send({
      type: 'metrics',
      cycleSeconds: Math.round((now() - t0) / 1000),
      checksPassed: tests.passed + 1,
      checksTotal: tests.passed + tests.failed + 1,
      fixes,
      securityFixes,
    });
    send({ type: 'end', outcome: 'deployed' });
  } catch (err) {
    if (err instanceof BudgetStop) { // the person stopped the item at a budget gate
      stage(current, 'idle');
      send({ type: 'end', outcome: 'rejected' });
      return;
    }
    if (isStopped?.()) {
      send({ type: 'end', outcome: 'stopped' });
      return;
    }
    send({ type: 'error', message: err.message });
    stage(current, 'failed');
    send({ type: 'end', outcome: 'failed' });
  } finally {
    await sandbox?.cleanup();
  }
}
