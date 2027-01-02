// The event schema check shared by the recordings tests and by importing a saved run.
export const EVENT_TYPES = new Set(['stage', 'log', 'output', 'gate', 'policy', 'metrics', 'usage', 'conflict', 'clarify', 'error', 'end']);
export const STAGE_NAMES = new Set(['requirement', 'planner', 'coder', 'tester', 'security', 'deployer']);

// Returns a list of problems (empty when the events are a valid recording).
export function validateEvents(events) {
  if (!Array.isArray(events)) return ['must be an array of events'];
  const problems = [];
  let prev = -Infinity;
  events.forEach((e, i) => {
    if (!e || typeof e !== 'object') { problems.push(`event ${i} is not an object`); return; }
    if (typeof e.at !== 'number') problems.push(`event ${i} has no numeric "at"`);
    else if (e.at < prev) problems.push(`event ${i} goes back in time`);
    else prev = e.at;
    if (!EVENT_TYPES.has(e.type)) problems.push(`event ${i} has unknown type ${JSON.stringify(e.type)}`);
    if (e.stage !== undefined && !STAGE_NAMES.has(e.stage)) problems.push(`event ${i} has unknown stage ${JSON.stringify(e.stage)}`);
  });
  return problems;
}
