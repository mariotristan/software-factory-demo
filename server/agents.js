import { systemPrompt } from './prompts.js';
import { parseFileBlocks } from './file-blocks.js';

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
  } catch (err) {
    throw Object.assign(new Error(`${what} returned invalid JSON`), { detail: err.message });
  }
}

const BLOCKS_SHAPE = 'Reply with only file blocks: === FILE: <path> === on its own line, the complete file, then === END FILE === on its own line, for each file.';
// The four code-writing agents reply in the format their provider asks for (capability replyFormat); default JSON.
// Either way the result is {files:[{path,content}]}, with the same retry-once behaviour.
function askFiles(llm, agent, cfg, project, user, what, valid) {
  const blocks = llm.replyFormat === 'blocks';
  const system = systemPrompt(agent, cfg, project, blocks ? 'blocks' : undefined);
  if (!blocks) return askJson(llm, system, user, callOpts(cfg), what, valid, FILES_SHAPE);
  const parse = (text) => ({ files: parseFileBlocks(text) });
  return askJson(llm, system, user, callOpts(cfg), what, valid, BLOCKS_SHAPE, parse, 'file blocks');
}

const FILES_SHAPE = 'Reply with only a JSON object {"files":[{"path":"...","content":"..."}]}.';
const filesOk = (d) => Array.isArray(d?.files) && d.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');

// Asks for a JSON reply and checks its shape. If the reply does not parse or has the wrong shape, asks the same agent
// once more with the problem appended, then fails as before. At most one retry per call, and never for a failed or
// cancelled model call (only a bad reply is retried). Every model call reports its own token usage, so the retry
// counts toward usage and cost without extra work here. Not used by the advisory agents (comparer, clarifier).
async function askJson(llm, system, user, opts, what, valid, shape, parse = parseJson, kind = 'JSON') {
  let problem = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = problem ? `${user}\n\nYour previous reply could not be used: ${problem}\n${shape}` : user;
    const reply = await llm.complete(system, prompt, opts);
    try {
      const data = parse(reply, what);
      if (valid(data)) return data;
      problem = 'it parsed, but did not have the expected shape.';
    } catch (err) {
      problem = `${err.detail ?? `it was not valid ${kind}`}.`;
    }
    if (attempt === 0) llm.onRetry?.({ what, problem });
  }
  throw new Error(`${what} returned invalid ${kind}`);
}

// What the agents are shown of the code: the one sample file, or (custom project) the file list and key files.
const sourceLabel = (project) => (project?.custom ? 'The project' : 'Current src/orders.js');

export async function plan(llm, requirement, sourceText, cfg, project) {
  return (await llm.complete(systemPrompt('planner', cfg, project), `Requirement:\n${requirement}\n\n${sourceLabel(project)}:\n${sourceText}`, callOpts(cfg))).trim();
}

export async function code(llm, planText, sourceText, cfg, project) {
  const data = await askFiles(llm, 'coder', cfg, project, `Plan:\n${planText}\n\n${sourceLabel(project)}:\n${sourceText}`, 'Coder', filesOk);
  return { files: data.files };
}

export async function fix(llm, planText, files, testOutput, cfg, project) {
  const current = files.map((f) => `--- ${f.path}\n${f.content}`).join('\n\n');
  const data = await askFiles(llm, 'fixer', cfg, project, `Plan:\n${planText}\n\nYour files:\n${current}\n\nTest output (tail):\n${testOutput.slice(-3000)}`, 'Coder', filesOk);
  return { files: data.files };
}

export async function fixSecurity(llm, planText, files, findingsText, cfg, project) {
  const current = files.map((f) => `--- ${f.path}\n${f.content}`).join('\n\n');
  const data = await askFiles(llm, 'securityFixer', cfg, project, `Plan:\n${planText}\n\nYour files:\n${current}\n\nSecurity findings:\n${findingsText}`, 'Coder', filesOk);
  return { files: data.files };
}

export async function merge(llm, { requirements, originals, changesA, changesB }, cfg, project) {
  const show = (title, files) => `${title}\n${Object.entries(files).map(([p, c]) => `--- ${p}\n${c ?? '(new file)'}`).join('\n\n')}`;
  const data = await askFiles(llm, 'merger', cfg, project, [
    `Requirement A:\n${requirements[0]}`, `Requirement B:\n${requirements[1]}`,
    show('Original files:', originals), show('Version A:', changesA), show('Version B:', changesB),
  ].join('\n\n'), 'Merger', (d) => filesOk(d) && d.files.length > 0);
  return { files: data.files };
}

export async function review(llm, diffText, cfg, project) {
  const data = await askJson(llm, systemPrompt('reviewer', cfg, project), `Diff:\n${diffText}`, callOpts(cfg), 'Reviewer',
    (d) => Array.isArray(d?.findings) && d.findings.every((f) => ['low', 'medium', 'high'].includes(f?.severity) && typeof f?.note === 'string'),
    'Reply with only a JSON object {"findings":[{"severity":"low|medium|high","note":"..."}]}.');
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
  const criteriaOf = (d) => (Array.isArray(d?.criteria) ? d.criteria.filter((c) => typeof c === 'string' && c.trim()).slice(0, 6).map((c) => clip(c, 200)) : []);
  const data = await askJson(llm, systemPrompt('intake', cfg, project), `Ticket:\n${ticket}`, callOpts(cfg), 'Intake',
    (d) => typeof d?.requirement === 'string' && d.requirement.trim() && typeof d?.title === 'string' && criteriaOf(d).length > 0,
    'Reply with only a JSON object {"title":"...","requirement":"...","criteria":["..."]}.');
  const criteria = criteriaOf(data);
  const requirement = clip(data.requirement, 800);
  let text = `${requirement} Acceptance criteria: ${criteria.map((c, i) => `${i + 1}) ${c}`).join('; ')}.`;
  if (text.length > 2000) text = `${text.slice(0, 1997)}...`;
  return { title: clip(data.title, 80), requirement, criteria, text };
}
