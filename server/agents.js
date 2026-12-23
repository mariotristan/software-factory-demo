import { systemPrompt } from './prompts.js';

// The model options one agent's settings ask for. Nothing set means the call is made exactly as before.
function callOpts(cfg) {
  const o = {};
  if (cfg?.model) o.model = cfg.model;
  if (Number.isInteger(cfg?.maxTokens)) o.maxTokens = cfg.maxTokens;
  if (typeof cfg?.temperature === 'number') o.temperature = cfg.temperature;
  return o;
}

function parseJson(text, what) {
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(stripped);
  } catch {
    throw new Error(`${what} returned invalid JSON`);
  }
}

// What the agents are shown of the code: the one sample file, or (custom project) the file list and key files.
const sourceLabel = (project) => (project?.custom ? 'The project' : 'Current src/orders.js');

export async function plan(llm, requirement, sourceText, cfg, project) {
  return (await llm.complete(systemPrompt('planner', cfg, project), `Requirement:\n${requirement}\n\n${sourceLabel(project)}:\n${sourceText}`, callOpts(cfg))).trim();
}

export async function code(llm, planText, sourceText, cfg, project) {
  const reply = await llm.complete(systemPrompt('coder', cfg, project), `Plan:\n${planText}\n\n${sourceLabel(project)}:\n${sourceText}`, callOpts(cfg));
  const data = parseJson(reply, 'Coder');
  const ok = Array.isArray(data?.files) && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Coder returned invalid JSON');
  return { files: data.files };
}

export async function fix(llm, planText, files, testOutput, cfg, project) {
  const current = files.map((f) => `--- ${f.path}\n${f.content}`).join('\n\n');
  const reply = await llm.complete(systemPrompt('fixer', cfg, project), `Plan:\n${planText}\n\nYour files:\n${current}\n\nTest output (tail):\n${testOutput.slice(-3000)}`, callOpts(cfg));
  const data = parseJson(reply, 'Coder');
  const ok = Array.isArray(data?.files) && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Coder returned invalid JSON');
  return { files: data.files };
}

export async function fixSecurity(llm, planText, files, findingsText, cfg, project) {
  const current = files.map((f) => `--- ${f.path}\n${f.content}`).join('\n\n');
  const reply = await llm.complete(systemPrompt('securityFixer', cfg, project), `Plan:\n${planText}\n\nYour files:\n${current}\n\nSecurity findings:\n${findingsText}`, callOpts(cfg));
  const data = parseJson(reply, 'Coder');
  const ok = Array.isArray(data?.files) && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Coder returned invalid JSON');
  return { files: data.files };
}

export async function merge(llm, { requirements, originals, changesA, changesB }, cfg, project) {
  const show = (title, files) => `${title}\n${Object.entries(files).map(([p, c]) => `--- ${p}\n${c ?? '(new file)'}`).join('\n\n')}`;
  const reply = await llm.complete(systemPrompt('merger', cfg, project), [
    `Requirement A:\n${requirements[0]}`, `Requirement B:\n${requirements[1]}`,
    show('Original files:', originals), show('Version A:', changesA), show('Version B:', changesB),
  ].join('\n\n'), callOpts(cfg));
  const data = parseJson(reply, 'Merger');
  const ok = Array.isArray(data?.files) && data.files.length > 0 && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Merger returned invalid JSON');
  return { files: data.files };
}

export async function review(llm, diffText, cfg, project) {
  const data = parseJson(await llm.complete(systemPrompt('reviewer', cfg, project), `Diff:\n${diffText}`, callOpts(cfg)), 'Reviewer');
  const ok = Array.isArray(data?.findings) && data.findings.every((f) => ['low', 'medium', 'high'].includes(f?.severity) && typeof f?.note === 'string');
  if (!ok) throw new Error('Reviewer returned invalid JSON');
  return { findings: data.findings };
}

// Advisory only: returns {overlap, reason}. Any trouble (bad JSON, a failed call) counts as "no overlap",
// because a warning is a heads-up and must never get in the way of a run.
export async function compare(llm, { requirements, plans }, cfg, project) {
  try {
    const reply = await llm.complete(systemPrompt('comparer', cfg, project), `Requirement A:\n${requirements[0]}\n\nPlan A:\n${plans[0]}\n\nRequirement B:\n${requirements[1]}\n\nPlan B:\n${plans[1]}`, callOpts(cfg));
    const data = parseJson(reply, 'Comparer');
    if (data?.overlap === true && typeof data.reason === 'string' && data.reason.trim()) return { overlap: true, reason: data.reason.trim().slice(0, 300) };
  } catch { /* advisory: ignore */ }
  return { overlap: false, reason: '' };
}

// Advisory: returns { questions } with 0 to 2 short questions. Any trouble (bad JSON, a failed call) means no
// questions, because a clarifying step must never stop a run.
export async function clarify(llm, requirement, cfg, project) {
  try {
    const data = parseJson(await llm.complete(systemPrompt('clarifier', cfg, project), `Request:\n${requirement}`, callOpts(cfg)), 'Clarifier');
    const questions = Array.isArray(data?.questions) ? data.questions.filter((q) => typeof q === 'string' && q.trim()).map((q) => q.replace(/\s+/g, ' ').trim().slice(0, 200)).slice(0, 2) : [];
    return { questions };
  } catch (err) {
    if (/cancelled|abort/i.test(err.message)) throw err; // a stopped run is not a clear request
    return { questions: [] };
  }
}

const clip = (v, n) => String(v).replace(/\s+/g, ' ').trim().slice(0, n);

// Turns a pasted ticket into { title, requirement, criteria, text }. `text` is the single requirement the planner gets:
// the requirement followed by its acceptance criteria, always under the 2000 characters the pipeline accepts.
export async function intake(llm, ticket, cfg, project) {
  const data = parseJson(await llm.complete(systemPrompt('intake', cfg, project), `Ticket:\n${ticket}`, callOpts(cfg)), 'Intake');
  const criteria = Array.isArray(data?.criteria) ? data.criteria.filter((c) => typeof c === 'string' && c.trim()).slice(0, 6).map((c) => clip(c, 200)) : [];
  if (typeof data?.requirement !== 'string' || !data.requirement.trim() || typeof data?.title !== 'string' || !criteria.length) throw new Error('Intake returned invalid JSON');
  const requirement = clip(data.requirement, 800);
  let text = `${requirement} Acceptance criteria: ${criteria.map((c, i) => `${i + 1}) ${c}`).join('; ')}.`;
  if (text.length > 2000) text = `${text.slice(0, 1997)}...`;
  return { title: clip(data.title, 80), requirement, criteria, text };
}
