import { validateEvents } from './validate.js';

export const MAX_SAVED = 5;
const KEY = 'sf-runs';
const MAX_CHARS = 500_000; // one saved run; keeps localStorage (about 5 MB) safe

// One lane's events as a plain recording (the lane tag is dropped).
export const laneRecording = (batch, i) => batch.lanes[i].events.map(({ run, ...rest }) => rest);

export function scenarioBundle(batch, now = new Date()) {
  return {
    format: 'software-factory-run',
    version: 1,
    savedAt: now.toISOString(),
    lanes: batch.lanes.map((l, i) => ({ title: l.title, events: laneRecording(batch, i) })),
    conflicts: (batch.conflicts ?? []).map(({ runs, files, details }) => ({ runs, files, details })),
    warnings: (batch.warnings ?? []).map(({ runs, reason }) => ({ runs, reason })),
  };
}

const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{6,}/, 'an API key'],
  [/ANTHROPIC_API_KEY\s*[=:]/, 'the API key variable'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/, 'a GitHub token'],
  [/\/Users\/[^\s"'\\]+/, 'a home folder path'],
  [/\/home\/[^\s"'\\]+/, 'a home folder path'],
  [/[A-Za-z]:\\+Users\\+/, 'a home folder path'],
];

// What should never be in a file someone else may open. Empty list means clean.
export function findSecrets(text) {
  return SECRET_PATTERNS.filter(([re]) => re.test(text)).map(([, what]) => what);
}

// Accepts a saved run bundle or a single recording (an array of events). Returns { lanes, conflicts }.
export function parseBundle(data) {
  const fail = (m) => new Error(`Saved run ${m}`);
  if (Array.isArray(data)) {
    const problems = validateEvents(data);
    if (problems.length) throw fail(`is not a valid recording: ${problems[0]}`);
    return { lanes: [{ title: 'Work item', events: data }], conflicts: [], warnings: [] };
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.lanes) || data.lanes.length < 1 || data.lanes.length > 4) {
    throw fail('must be a recording or a saved run with 1 to 4 items');
  }
  for (const l of data.lanes) {
    if (!l || typeof l.title !== 'string' || !l.title.trim()) throw fail('has an item without a title');
    const problems = validateEvents(l.events);
    if (problems.length) throw fail(`has an invalid item "${l.title}": ${problems[0]}`);
  }
  const conflicts = Array.isArray(data.conflicts) ? data.conflicts : [];
  const okRun = (r) => Number.isInteger(r) && r >= 0 && r < data.lanes.length;
  if (!conflicts.every((c) => c && Array.isArray(c.runs) && c.runs.length === 2 && c.runs.every(okRun))) {
    throw fail('has a conflict that names a missing item');
  }
  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  if (!warnings.every((w) => w && Array.isArray(w.runs) && w.runs.length === 2 && w.runs.every(okRun))) {
    throw fail('has a warning that names a missing item');
  }
  return { lanes: data.lanes.map(({ title, events }) => ({ title, events })), conflicts, warnings };
}

export function listRuns(storage) {
  try {
    const runs = JSON.parse(storage?.getItem(KEY) ?? '[]');
    return Array.isArray(runs) ? runs : [];
  } catch { return []; }
}

// Keeps the newest MAX_SAVED runs. Returns false if the run was too big or the store refused it.
export function saveRun(storage, bundle) {
  const text = JSON.stringify(bundle);
  if (text.length > MAX_CHARS) return false;
  const runs = [{ id: `${bundle.savedAt}`, savedAt: bundle.savedAt, bundle }, ...listRuns(storage)]
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1)).slice(0, MAX_SAVED);
  try { storage.setItem(KEY, JSON.stringify(runs)); return true; } catch { return false; }
}
