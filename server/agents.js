const PLANNER = `You are the planning agent in a software delivery pipeline. Given a requirement and the current source of a small Node.js (ESM) orders API, reply with a short numbered plan (max 6 lines). No code.`;

const CODER = `You are the coding agent. Implement the plan in the given Node.js (ESM) orders API. Reply with ONLY a JSON object: {"files":[{"path":"src/orders.js","content":"<full new file content>"},{"path":"test/<name>.test.js","content":"<node:test tests>"}]}.
Rules: paths must start with src/ or test/. Return the complete content of every file you change. Use node:test and node:assert/strict. Keep existing exports and behavior. Add tests for the new behavior.`;

const FIXER = `You are the coding agent, and the tests just failed. You get the plan, the files you wrote, and the test output. Work out what is wrong and fix it. Reply with ONLY a JSON object: {"files":[{"path":"...","content":"<full new file content>"}]} containing the complete content of every file you change. Paths must start with src/ or test/. Fix the real cause; do not delete or weaken tests to make them pass.`;

const SECURITY_FIXER = `You are the coding agent, and the security review found problems in your change. You get the plan, the files you wrote, and the findings. Fix every finding in the code. Reply with ONLY a JSON object: {"files":[{"path":"...","content":"<full new file content>"}]} containing the complete content of every file you change. Paths must start with src/ or test/. Keep the tests passing; do not delete or weaken tests.`;

const REVIEWER = `You are the security review agent. Review the diff of a small orders API for security and robustness problems. Reply with ONLY a JSON object: {"findings":[{"severity":"low|medium|high","note":"<one sentence>"}]}. Use "high" only for exploitable issues. An empty list is fine.`;

function parseJson(text, what) {
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(stripped);
  } catch {
    throw new Error(`${what} returned invalid JSON`);
  }
}

export async function plan(llm, requirement, sourceText) {
  return (await llm.complete(PLANNER, `Requirement:\n${requirement}\n\nCurrent src/orders.js:\n${sourceText}`)).trim();
}

export async function code(llm, planText, sourceText) {
  const reply = await llm.complete(CODER, `Plan:\n${planText}\n\nCurrent src/orders.js:\n${sourceText}`);
  const data = parseJson(reply, 'Coder');
  const ok = Array.isArray(data?.files) && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Coder returned invalid JSON');
  return { files: data.files };
}

export async function fix(llm, planText, files, testOutput) {
  const current = files.map((f) => `--- ${f.path}\n${f.content}`).join('\n\n');
  const reply = await llm.complete(FIXER, `Plan:\n${planText}\n\nYour files:\n${current}\n\nTest output (tail):\n${testOutput.slice(-3000)}`);
  const data = parseJson(reply, 'Coder');
  const ok = Array.isArray(data?.files) && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Coder returned invalid JSON');
  return { files: data.files };
}

export async function fixSecurity(llm, planText, files, findingsText) {
  const current = files.map((f) => `--- ${f.path}\n${f.content}`).join('\n\n');
  const reply = await llm.complete(SECURITY_FIXER, `Plan:\n${planText}\n\nYour files:\n${current}\n\nSecurity findings:\n${findingsText}`);
  const data = parseJson(reply, 'Coder');
  const ok = Array.isArray(data?.files) && data.files.every((f) => typeof f?.path === 'string' && typeof f?.content === 'string');
  if (!ok) throw new Error('Coder returned invalid JSON');
  return { files: data.files };
}

export async function review(llm, diffText) {
  const data = parseJson(await llm.complete(REVIEWER, `Diff:\n${diffText}`), 'Reviewer');
  const ok = Array.isArray(data?.findings) && data.findings.every((f) => ['low', 'medium', 'high'].includes(f?.severity) && typeof f?.note === 'string');
  if (!ok) throw new Error('Reviewer returned invalid JSON');
  return { findings: data.findings };
}
