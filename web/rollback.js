// Rollback drill: after something ships, "something broke" opens a revert item that runs through the same
// pipeline, including the approval gate. The revert is built from the shipped change itself (its diff, turned
// inside out), so it is right for any item. Everything here is pure and tested.
import { changedFiles } from './summary.js';

export const revertTitle = (title) => `Revert: ${title}`;

// Swaps added and removed lines. File headers (--- / +++) stay, so inverting twice gives the original back.
export function invertDiff(text) {
  if (typeof text !== 'string' || !text) return '';
  return text.split('\n').map((line) => {
    if (line.startsWith('+++ ') || line.startsWith('--- ')) return line;
    if (line.startsWith('+')) return `-${line.slice(1)}`;
    if (line.startsWith('-')) return `+${line.slice(1)}`;
    return line;
  }).join('\n');
}

const lastOutput = (state, stage, kind) => [...(state?.stages?.[stage]?.outputs ?? [])].reverse().find((o) => o.kind === kind);

export function canRollback(batch, i, mode) {
  const lane = batch.lanes[i];
  if (mode !== 'recorded' || !lane) return false;
  if (lane.revertOf !== undefined) return false; // a revert is not rolled back again
  if (lane.state.outcome !== 'deployed') return false;
  return !batch.lanes.some((l) => l.revertOf === i);
}

// The recorded events of the revert for a shipped lane. Times are in milliseconds from the start of the revert.
export function revertEvents(lane) {
  const original = lastOutput(lane.state, 'coder', 'diff')?.content;
  const diff = invertDiff(original) || '--- src/orders.js\n+++ src/orders.js\n-  (the lines the shipped change added)\n+  (the code as it was before)';
  const files = changedFiles(diff);
  const passed = Number(/(\d+) passed/.exec(lastOutput(lane.state, 'tester', 'tests')?.content ?? '')?.[1]) || 5;
  const e = (at, type, extra) => ({ at, type, ...extra });
  return [
    e(0, 'stage', { stage: 'requirement', status: 'running' }),
    e(300, 'log', { stage: 'requirement', text: `Something broke after "${lane.title}" shipped. Roll the change back.` }),
    e(500, 'stage', { stage: 'requirement', status: 'done' }),
    e(700, 'stage', { stage: 'planner', status: 'running' }),
    e(1200, 'output', { stage: 'planner', kind: 'plan', content: `1. Undo the shipped change in ${files.join(', ') || 'the changed files'}\n2. Run the full test suite on the restored code\n3. Ask a person to approve the rollback` }),
    e(1300, 'stage', { stage: 'planner', status: 'done' }),
    e(1500, 'stage', { stage: 'coder', status: 'running' }),
    e(1900, 'log', { stage: 'coder', text: `Reverting ${files.length || 1} file(s): ${files.join(', ') || 'the changed files'}` }),
    e(2600, 'output', { stage: 'coder', kind: 'diff', content: diff }),
    e(2700, 'stage', { stage: 'coder', status: 'done' }),
    e(2900, 'stage', { stage: 'tester', status: 'running' }),
    e(3300, 'log', { stage: 'tester', text: 'Running the test suite...' }),
    e(4200, 'output', { stage: 'tester', kind: 'tests', content: `${passed} passed, 0 failed` }),
    e(4300, 'stage', { stage: 'tester', status: 'done' }),
    e(4500, 'stage', { stage: 'security', status: 'running' }),
    e(5200, 'output', { stage: 'security', kind: 'findings', content: 'No findings. The change only removes code that was added earlier.' }),
    e(5300, 'stage', { stage: 'security', status: 'done' }),
    e(5500, 'gate', { stage: 'deployer', status: 'waiting' }),
    e(5800, 'gate', { stage: 'deployer', status: 'approved' }),
    e(5900, 'stage', { stage: 'deployer', status: 'running' }),
    e(6400, 'log', { stage: 'deployer', text: 'Rolling back on staging...' }),
    e(6900, 'output', { stage: 'deployer', kind: 'deploy', content: 'Rolled back on staging (simulated).' }),
    e(7000, 'stage', { stage: 'deployer', status: 'done' }),
    e(7100, 'metrics', { cycleSeconds: 7, checksPassed: passed + 1, checksTotal: passed + 1, fixes: 0 }),
    e(7200, 'end', { outcome: 'deployed' }),
  ];
}
