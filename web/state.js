import { gateKindOf } from './gates.js';

export const STAGE_IDS = ['requirement', 'planner', 'coder', 'tester', 'security', 'deployer'];

const emptyStage = () => ({ status: 'idle', logs: [], outputs: [] });

export function initialState() {
  return {
    stages: Object.fromEntries(STAGE_IDS.map((id) => [id, emptyStage()])),
    gate: 'none',
    gateKind: null, // what the latest gate event was for: 'approval', 'budget', ... (see gates.js)
    gateInfo: null, // the numbers a waiting gate shows (a budget gate: scope, cap, spent, estimateLeft)
    approvals: null,
    policyCheck: null, // the latest rules check: { status: 'passed' | 'violated', rules, violations } (see rules.js)
    metrics: null,
    outcome: null,
    error: null,
  };
}

const withStage = (state, id, patch) => {
  const prev = state.stages[id];
  if (!prev) return state;
  return { ...state, stages: { ...state.stages, [id]: { ...prev, ...patch(prev) } } };
};

// Self-corrections: failing tests the coder fixed plus security findings it fixed.
export const corrections = (m) => (m?.fixes ?? 0) + (m?.securityFixes ?? 0);

export function reduce(state, e) {
  switch (e.type) {
    case 'stage':
      return withStage(state, e.stage, () => ({ status: e.status }));
    case 'log':
      return withStage(state, e.stage, (s) => ({ logs: [...s.logs, e.text] }));
    case 'output':
      return withStage(state, e.stage, (s) => ({ outputs: [...s.outputs, { kind: e.kind, content: e.content }] }));
    case 'gate': {
      const waiting = e.status === 'waiting';
      const carried = e.budget ?? e.policy;
      const info = waiting && carried && typeof carried === 'object' ? { ...carried } : null;
      const next = { ...state, gate: e.status, gateKind: gateKindOf(e), gateInfo: info, approvals: waiting && e.approvals ? { have: e.approvals.have, need: e.approvals.need } : null };
      return e.status === 'waiting' ? withStage(next, e.stage, () => ({ status: 'waiting' })) : next;
    }
    case 'policy':
      // The rules check after the tester. Older recordings have none, so policyCheck stays null for them.
      return e.status === 'passed' || e.status === 'violated' ? { ...state, policyCheck: { status: e.status, rules: Number.isInteger(e.rules) ? e.rules : 0, violations: Array.isArray(e.violations) ? e.violations : [] } } : state;
    case 'metrics':
      return { ...state, metrics: { cycleSeconds: e.cycleSeconds, checksPassed: e.checksPassed, checksTotal: e.checksTotal, fixes: e.fixes ?? 0, securityFixes: e.securityFixes ?? 0 } };
    case 'usage': {
      if (!Number.isFinite(e.inputTokens) || !Number.isFinite(e.outputTokens)) return state;
      const u = state.usage ?? { inputTokens: 0, outputTokens: 0, calls: 0 };
      const next = { inputTokens: u.inputTokens + e.inputTokens, outputTokens: u.outputTokens + e.outputTokens, calls: u.calls + 1 };
      if (u.byModel) next.byModel = u.byModel;
      if (u.local) next.local = u.local;
      if (e.local === true) { // a local call has no per-token price: kept apart so it never reaches a price table
        const l = u.local ?? { inputTokens: 0, outputTokens: 0, calls: 0 };
        next.local = { inputTokens: l.inputTokens + e.inputTokens, outputTokens: l.outputTokens + e.outputTokens, calls: l.calls + 1 };
      } else if (typeof e.model === 'string' && e.model) { // kept per model so each model's own price can be used
        const m = u.byModel?.[e.model] ?? { inputTokens: 0, outputTokens: 0 };
        next.byModel = { ...u.byModel, [e.model]: { inputTokens: m.inputTokens + e.inputTokens, outputTokens: m.outputTokens + e.outputTokens } };
      }
      return { ...state, usage: next };
    }
    case 'clarify': {
      // The clarifier's questions before planning, and the person's answers (or skipping them).
      if (e.status === 'asking') {
        const qs = Array.isArray(e.questions) ? e.questions.filter((q) => typeof q === 'string' && q) : [];
        return qs.length ? { ...state, clarify: { status: 'asking', questions: qs, answers: [] } } : state;
      }
      if ((e.status === 'answered' || e.status === 'skipped') && state.clarify) {
        const answers = e.status === 'answered' && Array.isArray(e.answers) ? e.answers.filter((a) => a && typeof a.question === 'string' && typeof a.answer === 'string') : [];
        return { ...state, clarify: { ...state.clarify, status: e.status, answers } };
      }
      return state;
    }
    case 'error':
      return { ...state, error: e.message };
    case 'end':
      return { ...state, outcome: e.outcome };
    default:
      return state;
  }
}

// ---------- batch (parallel lanes) ----------

export function initialBatch(titles) {
  return { lanes: titles.map((title) => ({ title, state: initialState(), events: [] })), conflicts: [], warnings: [] };
}

// Adds an item to a running batch: a rollback of the item at index `revertOf`.
export function addLane(batch, title, revertOf) {
  if (!Number.isInteger(revertOf) || revertOf < 0 || revertOf >= batch.lanes.length) return batch;
  return { ...batch, lanes: [...batch.lanes, { title, state: initialState(), events: [], revertOf }] };
}

const validRun = (batch, r) => Number.isInteger(r) && r >= 0 && r < batch.lanes.length;

// A conflict is a batch-level fact about two lanes, so it is stored on the batch, not on a lane.
function reduceConflict(batch, e) {
  if (!Array.isArray(e.runs) || e.runs.length !== 2 || !e.runs.every((r) => validRun(batch, r))) return batch;
  const same = (c) => c.runs[0] === e.runs[0] && c.runs[1] === e.runs[1];
  if (e.status === 'warning') {
    // An early heads-up from the plans. It is advice only: it never blocks anything.
    if ((batch.warnings ?? []).some(same)) return batch;
    return { ...batch, warnings: [...(batch.warnings ?? []), { runs: [...e.runs], reason: typeof e.reason === 'string' ? e.reason : '' }] };
  }
  if (e.status === 'found') {
    if ((batch.conflicts ?? []).some((c) => same(c) && c.status === 'open')) return batch;
    const shipped = Number.isInteger(e.shipped) && e.runs.includes(e.shipped) ? e.shipped : null; // set when one side already shipped
    const conflict = { runs: [...e.runs], files: e.files ?? [], details: e.details ?? [], status: 'open', keep: null, shipped };
    return { ...batch, conflicts: [...(batch.conflicts ?? []), conflict] };
  }
  if (e.status === 'merging') {
    return { ...batch, conflicts: (batch.conflicts ?? []).map((c) => (same(c) && c.status === 'open' ? { ...c, status: 'merging', note: null } : c)) };
  }
  if (e.status === 'merge-failed') {
    return { ...batch, conflicts: (batch.conflicts ?? []).map((c) => (same(c) && c.status === 'merging' ? { ...c, status: 'open', note: e.reason ?? 'The merge did not work.' } : c)) };
  }
  if (e.status === 'resolved') {
    return { ...batch, conflicts: (batch.conflicts ?? []).map((c) => (same(c) && (c.status === 'open' || c.status === 'merging') ? { ...c, status: 'resolved', keep: e.keep } : c)) };
  }
  return batch;
}

// Lanes that may not be approved yet: both sides of an open conflict still waiting at the gate.
export function blockedLanes(batch) {
  const waiting = (i) => batch.lanes[i].state.gate === 'waiting' && batch.lanes[i].state.gateKind === 'approval' && !batch.lanes[i].state.outcome; // only an approval waits on a conflict
  const out = new Set();
  for (const c of batch.conflicts ?? []) {
    if (c.status !== 'open' && c.status !== 'merging') continue;
    if (c.shipped !== null && c.shipped !== undefined) { // one side already shipped: only the waiting side is held
      const other = c.runs.find((r) => r !== c.shipped);
      if (waiting(other)) out.add(other);
    } else if (c.runs.every(waiting)) {
      c.runs.forEach((r) => out.add(r));
    }
  }
  return out;
}

export function reduceBatch(batch, e) {
  if (e && e.type === 'conflict') return reduceConflict(batch, e);
  const run = e.run === undefined ? 0 : e.run; // only a missing run means lane 0
  if (!Number.isInteger(run) || run < 0 || run >= batch.lanes.length) return batch;
  const lanes = batch.lanes.map((lane, i) =>
    i === run ? { ...lane, state: reduce(lane.state, e), events: [...lane.events, e] } : lane);
  return { ...batch, lanes };
}

// Time a lane spent working: its last event minus any time held at the approval gate.
export function laneActiveMs(events) {
  if (!events.length) return 0;
  let waited = 0;
  let waitStart = null;
  for (const e of events) {
    if (e.type !== 'gate') continue;
    if (e.status === 'waiting') waitStart = e.at;
    else if (waitStart !== null) { waited += e.at - waitStart; waitStart = null; }
  }
  return events[events.length - 1].at - waited;
}

export function batchSummary(batch) {
  const times = batch.lanes.map((l) => laneActiveMs(l.events));
  const outcomes = batch.lanes.map((l) => l.state.outcome);
  return {
    shipped: outcomes.filter((o) => o === 'deployed' || o === 'merged').length, // a merged item shipped inside the merged change
    stopped: outcomes.filter((o) => o === 'rejected' || o === 'failed' || o === 'stopped').length,
    running: batch.lanes.filter((l) => !l.state.outcome && l.events.length > 0).length,
    parallelSeconds: Math.round(Math.max(0, ...times) / 1000),
    sequentialSeconds: Math.round(times.reduce((a, b) => a + b, 0) / 1000),
  };
}

export const splitRequirements = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// Lanes that never reported how they ended (used to notice a live stream that stopped early).
export const unfinishedLanes = (batch) => batch.lanes.flatMap((l, i) => (l.state.outcome ? [] : [i]));

// The request a recorded item was started with (its first requirement log line), or ''.
export function requestText(events) {
  const e = Array.isArray(events) ? events.find((x) => x && x.type === 'log' && x.stage === 'requirement' && typeof x.text === 'string') : null;
  return e ? e.text : '';
}
