export const STAGE_IDS = ['requirement', 'planner', 'coder', 'tester', 'security', 'deployer'];

const emptyStage = () => ({ status: 'idle', logs: [], outputs: [] });

export function initialState() {
  return {
    stages: Object.fromEntries(STAGE_IDS.map((id) => [id, emptyStage()])),
    gate: 'none',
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

export function reduce(state, e) {
  switch (e.type) {
    case 'stage':
      return withStage(state, e.stage, () => ({ status: e.status }));
    case 'log':
      return withStage(state, e.stage, (s) => ({ logs: [...s.logs, e.text] }));
    case 'output':
      return withStage(state, e.stage, (s) => ({ outputs: [...s.outputs, { kind: e.kind, content: e.content }] }));
    case 'gate': {
      const next = { ...state, gate: e.status };
      return e.status === 'waiting' ? withStage(next, e.stage, () => ({ status: 'waiting' })) : next;
    }
    case 'metrics':
      return { ...state, metrics: { cycleSeconds: e.cycleSeconds, checksPassed: e.checksPassed, checksTotal: e.checksTotal, fixes: e.fixes ?? 0 } };
    case 'error':
      return { ...state, error: e.message };
    case 'end':
      return { ...state, outcome: e.outcome };
    default:
      return state;
  }
}
