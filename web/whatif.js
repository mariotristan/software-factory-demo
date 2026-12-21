import { DEFAULT_POLICY } from './policy.js';

// Named rule sets to compare. They use the same fields as factory.config.json.
export const PRESETS = {
  strict: { label: 'Strict', policy: { maxFixes: 0, securityBlocksOn: 'medium', approvals: 2, maxParallel: 4 } },
  balanced: { label: 'Balanced (the default)', policy: { ...DEFAULT_POLICY } },
  fast: { label: 'Fast', policy: { maxFixes: 3, securityBlocksOn: 'high', approvals: 'auto', maxParallel: 4 } },
};

const stagesOf = (lane, id) => lane.state.stages[id];
const failedTests = (lane) => lane.events.filter((e) => e.type === 'stage' && e.stage === 'tester' && e.status === 'failed').length;
const firstFindings = (lane) => stagesOf(lane, 'security').outputs.find((o) => o.kind === 'findings')?.content ?? '';
const severities = (text) => String(text).split('\n').map((l) => /^[-*\s]*(high|medium|low):/i.exec(l)?.[1].toLowerCase()).filter(Boolean);

// What would have happened to one finished item under other rules, using what this run recorded.
// It reuses the run's own events, so it is an estimate: the agents are not run again.
function simulateLane(lane, policy) {
  const out = lane.state.outcome;
  const base = { title: lane.title, fixes: 0, humanApprovals: 0 };
  if (!out) return { ...base, result: 'unfinished', why: 'Not finished yet.' };
  if (out === 'rejected' || out === 'stopped') return { ...base, result: 'stopped', why: 'A person stopped it.' };
  const failures = failedTests(lane);
  const wentGreen = out !== 'failed' || stagesOf(lane, 'tester').status !== 'failed';
  if (!wentGreen) return { ...base, result: 'stopped', why: 'The tests never passed, so no rule would ship it.' };
  if (failures > policy.maxFixes) {
    return { ...base, result: 'stopped', why: `Needed ${failures} test fix${failures === 1 ? '' : 'es'}; these rules allow ${policy.maxFixes}.` };
  }
  const sev = severities(firstFindings(lane));
  if (sev.includes('high')) return { ...base, fixes: failures, result: 'stopped', why: 'The security review found a serious problem.' };
  let fixes = failures;
  if (sev.includes('medium')) {
    if (policy.securityBlocksOn === 'medium') return { ...base, fixes, result: 'stopped', why: 'The security review found a medium problem, which these rules do not allow.' };
    fixes += 1; // sent back to the coder once, then ships
  }
  const clean = sev.length === 0;
  const humanApprovals = policy.approvals === 'auto' ? (clean ? 0 : 1) : policy.approvals;
  return { ...base, fixes, humanApprovals, result: 'shipped', why: '' };
}

export function simulate(batch, policy) {
  const items = batch.lanes.map((l) => simulateLane(l, policy));
  const sum = (k) => items.reduce((n, i) => n + i[k], 0);
  return {
    items,
    totals: {
      shipped: items.filter((i) => i.result === 'shipped').length,
      stopped: items.filter((i) => i.result === 'stopped').length,
      fixes: sum('fixes'),
      humanApprovals: sum('humanApprovals'),
    },
  };
}

export function compare(batch, policyA, policyB) {
  const a = simulate(batch, policyA);
  const b = simulate(batch, policyB);
  const rows = a.items.map((x, i) => ({
    title: x.title, a: x, b: b.items[i],
    differs: x.result !== b.items[i].result || x.humanApprovals !== b.items[i].humanApprovals,
  }));
  return { a, b, rows };
}
