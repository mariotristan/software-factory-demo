// The status shown at the top right of each work item: a short label and a tone that decides how it looks.
// Tones: attention (the factory is waiting for the person), active, good, bad, idle. Pure, tested.

export function laneStatus(state, stageIds) {
  const o = state.outcome;
  if (o === 'deployed') return { label: 'shipped', tone: 'good' };
  if (o === 'merged') return { label: 'merged into the other item', tone: 'good' };
  if (o === 'rejected' || o === 'stopped') return { label: 'stopped by you', tone: 'bad' };
  if (o === 'failed') return { label: 'stopped', tone: 'bad' };
  if (state.gate === 'waiting') return { label: 'needs you', tone: 'attention' };
  if (state.clarify?.status === 'asking') return { label: 'has a question for you', tone: 'attention' };
  const stage = stageIds.find((id) => state.stages[id].status === 'running');
  const testsFailed = state.stages.tester.status === 'failed';
  if (stage === 'coder' && testsFailed) return { label: 'fixing…', tone: 'active' };
  if (stage) return { label: `${stage}…`, tone: 'active' };
  return testsFailed ? { label: 'tests failed', tone: 'bad' } : { label: 'waiting', tone: 'idle' };
}
