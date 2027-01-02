import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeProvider, createProvider, DEFAULT_PROVIDER } from './providers/index.js';
import { localOnlyRequested } from './providers/local-only.js';
import { ProviderConfigError } from './providers/common.js';
import { runPipeline, diffFile } from './pipeline.js';
import { DEFAULT_POLICY, loadSettings, loadProviderConfig, writeSettings } from './config.js';
import { DEFAULT_SETTINGS, DEFAULT_MODEL, validateSettings } from '../web/settings.js';
import { merge, fix, compare, intake } from './agents.js';
import { createSandbox, assertSafePath, checkBaseline } from './sandbox.js';
import { writeBack, availableTargets, WriteBackError } from './writeback.js';
import { sampleProject, isTestPath, loadProject, projectOptions, ProjectError } from './project.js';
import { loadRules, validateRules } from './rules.js';
import { findConflicts } from './conflicts.js';
import { openPullRequest } from './github.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const MAX_BODY = 100_000;
const MAX_REQUIREMENT = 2000;
const MAX_BATCH = 4;

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

// Requiring a JSON content type forces browsers to preflight cross-site requests, which we never answer.
const isJson = (req) => /^application\/json\b/i.test(req.headers['content-type'] ?? '');

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      let data;
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { reject(new Error('Invalid JSON')); return; }
      if (data === null || typeof data !== 'object' || Array.isArray(data)) reject(new Error('Body must be a JSON object'));
      else resolve(data);
    });
    req.on('error', reject);
  });
}

// A conflict is open until it is resolved and while the lane that can still be decided is waiting.
// When one side already shipped, only the other side matters.
const waitingSide = (c) => (c.shipped === undefined ? null : c.runs.find((r) => r !== c.shipped));
const openConflicts = (run) => run.conflicts.filter((c) => !c.resolved && (c.shipped === undefined ? c.runs.every((r) => run.gates.has(r)) : run.gates.has(waitingSide(c))));
const isBlocked = (run, lane) => openConflicts(run).some((c) => (c.shipped === undefined ? c.runs.includes(lane) : waitingSide(c) === lane));

// Compares the lanes now waiting for approval, and each of them with work that already shipped,
// and tells the page about each new clash once.
function announceConflicts(run) {
  const entry = (r, store) => ({ run: r, ...(store.get(r) ?? { changes: {} }) });
  const lanes = [...[...run.gates.keys()].map((r) => entry(r, run.changes)), ...[...run.shipped.keys()].map((r) => entry(r, run.shipped))];
  for (const c of findConflicts(lanes)) {
    const shipped = c.runs.filter((r) => run.shipped.has(r));
    if (shipped.length === 2) continue; // both already out: nothing left to decide
    // An item that started after the other one shipped was built on top of it, so they cannot clash.
    if (shipped.length === 1 && run.lanes.get(c.runs.find((r) => r !== shipped[0]))?.builtOn?.has(shipped[0])) continue;
    if (run.conflicts.some((k) => k.runs[0] === c.runs[0] && k.runs[1] === c.runs[1] && !k.resolved)) continue;
    const extra = shipped.length ? { shipped: shipped[0] } : {};
    run.conflicts.push({ ...c, resolved: false, ...extra });
    run.write({ at: Date.now() - run.t0, type: 'conflict', status: 'found', ...c, ...extra });
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const HOST_OK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const clip = (text, n) => (text.length > n ? `${text.slice(0, n)}…` : text);

export function createServer({ providerInfo: providerInfoIn, llmFactory, srcDir, project: projectIn, webDir, policy: policyIn, agents: agentsIn, pullRequest: pullRequestIn, githubToken: githubTokenIn, githubFetch, configFile, localOnly = false, rules: rulesIn = [] }) {
  const rules = validateRules({ rules: rulesIn }); // the rules file, checked once more here so a caller cannot pass a bad rule
  const project = projectIn ?? sampleProject(srcDir); // chosen when the server starts; nothing in a request can change it
  // Changed only by a saved settings request, which is refused while a run is in progress,
  // so a run always finishes under the settings it started with.
  let policy = { ...DEFAULT_POLICY, ...policyIn };
  // Local-only mode: pull request output is always off and the GitHub token is ignored, whatever the settings say.
  const githubToken = localOnly ? undefined : githubTokenIn;
  const effectivePr = (pr) => (localOnly ? { ...pr, enabled: false } : pr);
  let pullRequest = effectivePr(validateSettings({ pullRequest: pullRequestIn }).settings.pullRequest);
  const prNotReady = () => (pullRequest.enabled && !githubToken ? 'Pull requests are switched on in the settings, but FACTORY_GITHUB_TOKEN is not set.' : null);
  // Set only when pull requests are on: the deployer then opens a pull request instead of the simulated deploy.
  const deliverFor = () => (pullRequest.enabled
    ? (d) => openPullRequest({ ...d, allow: project.writable, repo: pullRequest.repo, base: pullRequest.base, token: githubToken, fetchFn: githubFetch })
    : undefined);
  // What the page may know about the provider: its name, model and capabilities, and the NAME of the key variable.
  const providerInfo = providerInfoIn ?? describeProvider(DEFAULT_PROVIDER, {});
  let agents = agentsIn ? validateSettings({ agents: agentsIn }).settings.agents : validateSettings({}).settings.agents;
  let lastRun = null; // the latest run, kept after it ends: its approved changes can still be given back
  let active = null; // { closed, controller, gates: Map<lane, (approved:boolean)=>void> }

  // Starts every requirement at once. `tag` adds the lane index as `run` on each event (batch mode).
  // The agent settings name the default Claude model when nothing else is chosen; that means "the provider's own model".
  // Done here, for every call the server makes (the pipeline, intake, merge and fix), so a provider with another model
  // is never sent a Claude name.
  const ownModel = (llm) => (llm.defaultModel ? { ...llm, complete: (system, user, opts) => llm.complete(system, user, opts?.model === DEFAULT_MODEL ? { ...opts, model: llm.defaultModel } : opts) } : llm);

  async function startRuns(res, llmIn, requirements, tag) {
    const llm = ownModel(llmIn);
    const run = { closed: false, controller: new AbortController(), gates: new Map(), questions: new Map(), asked: new Map(), changes: new Map(), conflicts: [], shipped: new Map(), lanes: new Map(), tag, t0: Date.now(), write: null, llm: null, requirements,
      kinds: new Map(), // lane -> the kind of gate it waits at ('approval' or 'budget'), with its numbers for a budget gate
      // Spending caps in US dollars at the illustrative prices, for this run only: raising one changes this copy, not the settings.
      budget: { limits: { perRequest: policy.budgetPerRequest ?? null, perRun: policy.budgetPerRun ?? null }, run: { spent: 0 } } };
    active = run;
    lastRun = run;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });

    // Disconnect (including the presenter's Reset): reject every waiting gate, cancel in-flight
    // model calls, and free the slot now so the next Run is not blocked by a run nobody is watching.
    res.on('close', () => {
      run.closed = true;
      const gates = [...run.gates.values()];
      run.gates.clear();
      for (const gate of gates) gate(false);
      for (const q of run.questions.values()) q(null); // nobody is left to answer
      run.questions.clear();
      run.controller.abort();
      if (active === run) active = null;
    });

    const write = (e) => { if (!run.closed) res.write(`data: ${JSON.stringify(e)}\n\n`); };
    run.write = write;

    const guardedLlm = {
      id: llm.id, // the provider's name, so usage events can carry it
      capabilities: llm.capabilities, // so usage events say whether the calls were local
      defaultModel: llm.defaultModel, // so the default agent model means the provider's own model
      complete: (system, user, opts) => (run.closed
        ? Promise.reject(new Error('Run cancelled'))
        : llm.complete(system, user, { ...opts, signal: opts?.signal ?? run.controller.signal })),
    };
    run.llm = guardedLlm;
    try {
      // As each plan arrives it is compared with the plans already in, so overlap is flagged before any coding.
      const plans = new Map();
      const onPlan = (i) => async (planText) => {
        if (agents.comparer.enabled === false) return; // switched off in the settings
        const earlier = [...plans.entries()];
        plans.set(i, planText);
        for (const [j] of earlier) {
          if (run.closed) return;
          const [a, b] = j < i ? [j, i] : [i, j];
          const verdict = await compare(guardedLlm, { requirements: [requirements[a], requirements[b]], plans: [plans.get(a), plans.get(b)] }, agents.comparer, project);
          if (verdict.overlap && !run.closed) write({ at: Date.now() - run.t0, type: 'conflict', status: 'warning', runs: [a, b], reason: verdict.reason });
        }
      };
      // Each run is independent: runPipeline never throws, it reports failures as events.
      // At most policy.maxParallel items work at once; the rest wait for a free slot.
      const slots = { free: policy.maxParallel, queue: [] };
      const acquire = () => (slots.free > 0 ? (slots.free--, Promise.resolve()) : new Promise((r) => slots.queue.push(r)));
      const release = () => { const next = slots.queue.shift(); if (next) next(); else slots.free++; };
      await Promise.all(requirements.map(async (requirement, i) => {
        // Each lane has its own controller so one lane can be stopped without touching the others.
        const lane = { controller: new AbortController(), stopped: false, ended: false, held: false, release: null, started: false, approvals: 0 };
        run.lanes.set(i, lane);
        if (requirements.length > 1) {
          await acquire();
          if (run.closed || lane.stopped) { release(); return; } // stopped while waiting for a slot: already reported
        }
        lane.started = true;
        // Everything already approved is this item's starting point (later approvals win on the same file).
        const baseline = {};
        for (const entry of run.shipped.values()) Object.assign(baseline, entry.changes);
        lane.builtOn = new Set(run.shipped.keys());
        const laneSignal = AbortSignal.any([run.controller.signal, lane.controller.signal]);
        const laneLlm = { id: guardedLlm.id, capabilities: guardedLlm.capabilities, defaultModel: guardedLlm.defaultModel, complete: (system, user, opts) => guardedLlm.complete(system, user, { ...opts, signal: laneSignal }) };
        try { await runPipeline({
        policy,
        agents,
        deliver: deliverFor(),
        baseline,
        rules,
        budget: run.budget.limits.perRequest !== null || run.budget.limits.perRun !== null ? run.budget : undefined,
        llm: laneLlm,
        requirement,
        srcDir,
        project,
        signal: laneSignal,
        isStopped: () => lane.stopped,
        askQuestions: (qs) => (run.closed || lane.stopped ? Promise.resolve(null) : new Promise((resolve) => { run.questions.set(i, resolve); run.asked.set(i, qs.length); })),
        hold: async (id, send) => {
          if (!lane.held || run.closed || lane.stopped) return;
          send({ type: 'log', stage: id, text: `Held before ${id}. Press Resume to continue.` });
          await new Promise((resolve) => { lane.release = resolve; });
        },
        onPlan: requirements.length > 1 ? onPlan(i) : undefined,
        emit: (e) => { if (e.type === 'end') lane.ended = true; write(tag ? { ...e, run: i } : e); },
        waitForApproval: ({ changes, originals, clean, kind = 'approval', budget, policy: policyInfo } = {}) => (run.closed
          ? Promise.resolve(false)
          : new Promise((resolve) => {
            run.gates.set(i, resolve);
            run.kinds.set(i, { kind, budget, policy: policyInfo });
            if (kind !== 'approval') return; // only an approval has changes to compare, and only an approval can ship by itself
            run.changes.set(i, { changes: changes ?? {}, originals: originals ?? {} });
            announceConflicts(run);
            // Auto policy: a clean item ships by itself, unless it clashes with other work (a person decides that).
            if (policy.approvals === 'auto' && clean && !isBlocked(run, i)) {
              run.gates.delete(i);
              run.shipped.set(i, run.changes.get(i));
              resolve(true);
            }
          })),
        }); } finally { if (requirements.length > 1) release(); }
      }));
    } finally {
      if (active === run) active = null;
      if (!res.writableEnded) res.end();
    }
  }

  const validRequirement = (r) => typeof r === 'string' && r.trim().length > 0 && r.trim().length <= MAX_REQUIREMENT;

  // The models the provider has installed, for a provider that can say (Ollama). A problem is a plain message, not an error.
  async function handleProviderModels(res) {
    const llm = llmFactory();
    if (typeof llm?.listModels !== 'function') return sendJson(res, 200, { models: [] });
    try { return sendJson(res, 200, { models: await llm.listModels() }); } catch (err) { return sendJson(res, 200, { models: [], problem: err.message }); }
  }

  async function handleRun(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    const llm = llmFactory();
    if (!llm) return sendJson(res, 503, { error: providerInfo.problem ?? `${providerInfo.keyEnv} not set` });
    if (prNotReady()) return sendJson(res, 503, { error: prNotReady() });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    if (!validRequirement(body.requirement)) return sendJson(res, 400, { error: 'Requirement must be 1-2000 characters' });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    await startRuns(res, llm, [body.requirement.trim()], false);
  }

  // Changing the settings is limited to a page served by this machine to itself: loopback only, the Host must be a local
  // name (against DNS rebinding), and the Origin must be this server (against other sites). A form post is not JSON.
  async function handleSettingsPut(req, res) {
    if (!configFile) return sendJson(res, 403, { error: 'These settings are read-only here: the server has no config file to write.' });
    const local = LOOPBACK.has(req.socket.localAddress) && LOOPBACK.has(req.socket.remoteAddress) && HOST_OK.test(req.headers.host ?? '');
    if (!local) return sendJson(res, 403, { error: 'Settings can only be changed from this machine.' });
    if (req.headers.origin !== `http://${req.headers.host}`) return sendJson(res, 403, { error: 'Settings can only be changed from this page.' });
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    if (active) return sendJson(res, 409, { error: 'A run is in progress. Change the settings when it has finished.' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const { settings, errors } = validateSettings(body);
    if (errors.length) return sendJson(res, 400, { error: errors[0].message, errors });
    try {
      writeSettings(configFile, settings);
    } catch (err) {
      const refused = /^The settings contain/.test(err.message);
      return sendJson(res, refused ? 400 : 500, { error: err.message, errors: refused ? [{ path: '', message: err.message }] : [] });
    }
    policy = settings.policy;
    pullRequest = effectivePr(settings.pullRequest);
    agents = settings.agents;
    sendJson(res, 200, { settings: { ...settings, pullRequest }, defaults: DEFAULT_SETTINGS, canEdit: true });
  }

  async function handleIntake(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    const llm = llmFactory();
    if (!llm) return sendJson(res, 503, { error: providerInfo.problem ?? `${providerInfo.keyEnv} not set` });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    if (typeof body.ticket !== 'string' || !body.ticket.trim() || body.ticket.length > 6000) return sendJson(res, 400, { error: 'Ticket must be 1-6000 characters' });
    try {
      sendJson(res, 200, await intake(ownModel(llm), body.ticket.trim(), agents.intake, project));
    } catch (err) {
      sendJson(res, 502, { error: err.message });
    }
  }

  async function handleBatch(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    const llm = llmFactory();
    if (!llm) return sendJson(res, 503, { error: providerInfo.problem ?? `${providerInfo.keyEnv} not set` });
    if (prNotReady()) return sendJson(res, 503, { error: prNotReady() });
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const list = body.requirements;
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_BATCH || !list.every(validRequirement)) {
      return sendJson(res, 400, { error: `Send 1-${MAX_BATCH} requirements of 1-2000 characters each` });
    }
    if (active) return sendJson(res, 409, { error: 'A run is already in progress' });
    await startRuns(res, llm, list.map((r) => r.trim()), true);
  }

  async function handleApprove(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const gates = active?.gates;
    let lane;
    if (body.run === undefined) {
      if (gates?.size === 1) lane = [...gates.keys()][0]; // unambiguous: exactly one gate is waiting
    } else if (Number.isInteger(body.run) && gates?.has(body.run)) {
      lane = body.run;
    }
    if (lane === undefined) return sendJson(res, 409, { error: 'No approval is waiting' });
    const gate = active.kinds.get(lane) ?? { kind: 'approval' };
    if (gate.kind === 'policy') { // override (approved) or stop (not approved); nothing else can be chosen
      const resolvePolicy = gates.get(lane);
      gates.delete(lane);
      active.kinds.delete(lane);
      resolvePolicy(body.approved === true);
      return sendJson(res, 200, { ok: true });
    }
    if (gate.kind === 'budget') { // continue (approved), raise the cap for this run (approved with raiseCap) or stop (not approved)
      let answer = body.approved === true;
      if (answer && body.raiseCap !== undefined) {
        const cap = body.raiseCap;
        if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= gate.budget.cap || cap > 100000) return sendJson(res, 400, { error: `raiseCap must be an amount in US dollars above the current cap of ${gate.budget.cap}, up to 100000.` });
        answer = { approved: true, cap };
      }
      const resolveBudget = gates.get(lane);
      gates.delete(lane);
      active.kinds.delete(lane);
      resolveBudget(answer);
      return sendJson(res, 200, { ok: true });
    }
    if (body.approved === true && isBlocked(active, lane)) {
      return sendJson(res, 409, { error: 'This change conflicts with another one waiting for approval. Resolve the conflict first.' });
    }
    if (body.approved === true && policy.approvals === 2) {
      const laneInfo = active.lanes.get(lane);
      laneInfo.approvals += 1;
      if (laneInfo.approvals < 2) { // the first of two approvals: keep waiting for the second
        active.write({ at: Date.now() - active.t0, type: 'gate', stage: 'deployer', status: 'waiting', approvals: { have: laneInfo.approvals, need: 2 }, ...(active.tag ? { run: lane } : {}) });
        return sendJson(res, 200, { ok: true });
      }
    }
    const resolve = gates.get(lane);
    gates.delete(lane);
    if (body.approved === true && active.changes.has(lane)) active.shipped.set(lane, active.changes.get(lane)); // later changes are checked against it
    resolve(body.approved === true);
    sendJson(res, 200, { ok: true });
  }

  // Gives an approved item back to the person's project: a patch to download, or (when the operator allows it) a new branch.
  async function handleShip(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const shipped = lastRun?.shipped;
    let lane;
    if (body.run === undefined) { if (shipped?.size === 1) lane = [...shipped.keys()][0]; } else if (Number.isInteger(body.run) && shipped?.has(body.run)) lane = body.run;
    if (lane === undefined) return sendJson(res, 409, { error: 'No approved change to write back' });
    if (typeof body.target !== 'string') return sendJson(res, 400, { error: 'target must be a string' });
    try {
      const result = await writeBack({ project, target: body.target, changes: shipped.get(lane).changes, title: lastRun.requirements[lane] ?? 'change', confirmed: body.confirm === true });
      sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof WriteBackError) return sendJson(res, 400, { error: err.message });
      throw err;
    }
  }

  // Answers (or skips) the questions the clarifier asked. `answers` is one short text per question.
  async function handleAnswer(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const waiting = active?.questions;
    let lane;
    if (body.run === undefined) {
      if (waiting?.size === 1) lane = [...waiting.keys()][0];
    } else if (Number.isInteger(body.run) && waiting?.has(body.run)) {
      lane = body.run;
    }
    if (lane === undefined) return sendJson(res, 409, { error: 'No question is waiting' });
    let answers = null;
    if (body.skip !== true) {
      const asked = active.asked.get(lane) ?? 0;
      const ok = Array.isArray(body.answers) && body.answers.length === asked && body.answers.every((a) => typeof a === 'string' && a.length <= 500);
      if (!ok) return sendJson(res, 400, { error: `Send ${asked} answer${asked === 1 ? '' : 's'}, each up to 500 characters, or {"skip":true}.` });
      answers = body.answers;
    }
    const resolve = waiting.get(lane);
    waiting.delete(lane);
    active.asked.delete(lane);
    resolve(answers);
    sendJson(res, 200, { ok: true });
  }

  // Stop, hold or resume one lane. Stop aborts its model calls and tests and frees a waiting gate.
  async function handleLane(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    if (!['stop', 'hold', 'resume'].includes(body.action)) return sendJson(res, 400, { error: 'action must be stop, hold or resume' });
    if (!active) return sendJson(res, 409, { error: 'No run is in progress' });
    const lane = Number.isInteger(body.run) ? active.lanes.get(body.run) : undefined;
    if (!lane) return sendJson(res, 400, { error: 'Unknown item' });
    if (lane.ended) return sendJson(res, 409, { error: 'That item has already finished' });
    if (body.action === 'hold') lane.held = true;
    if (body.action === 'resume') { lane.held = false; lane.release?.(); lane.release = null; }
    if (body.action === 'stop') {
      if (!lane.started) { // still waiting for a free slot: end it now without ever running it
        lane.ended = true;
        active.write({ at: Date.now() - active.t0, type: 'end', outcome: 'stopped', ...(active.tag ? { run: body.run } : {}) });
      }
      lane.stopped = true;
      lane.held = false;
      lane.release?.();
      lane.controller.abort();
      const gate = active.gates.get(body.run);
      if (gate) { active.gates.delete(body.run); gate(false); }
      const question = active.questions.get(body.run);
      if (question) { active.questions.delete(body.run); question(null); }
    }
    sendJson(res, 200, { ok: true });
  }

  // Asks the merging agent to combine two clashing changes, proves the result with both lanes' tests,
  // then lets the first lane carry the merged change to approval while the second ends as merged.
  async function mergeLanes(run, conflict) {
    const [a, b] = conflict.runs;
    const rebase = conflict.shipped !== undefined; // one side already shipped: the other is rebuilt on top of it
    const carry = rebase ? waitingSide(conflict) : a;
    const at = () => Date.now() - run.t0;
    run.write({ at: at(), type: 'conflict', status: 'merging', runs: conflict.runs });
    let sandbox;
    try {
      const A = run.changes.get(a) ?? run.shipped.get(a);
      const B = run.changes.get(b) ?? run.shipped.get(b);
      const originals = { ...B.originals, ...A.originals };
      const { files } = await merge(run.llm, {
        requirements: [run.requirements[a], run.requirements[b]], originals, changesA: A.changes, changesB: B.changes,
      }, agents.merger, project);
      for (const f of files) assertSafePath(f.path, project.writable);
      sandbox = await createSandbox(srcDir, project);
      const written = new Map();
      const apply = async (fs) => { await sandbox.applyFiles(fs); for (const f of fs) written.set(f.path, f.content); };
      // Both lanes' own tests run first, so the merged code has to satisfy both requirements.
      const tests = [...Object.entries(A.changes), ...Object.entries(B.changes)].filter(([p]) => isTestPath(p)).map(([path, content]) => ({ path, content }));
      await apply(tests);
      await apply(files);
      for (let attempt = 0; ; attempt++) {
        const result = await sandbox.runTests({ signal: run.controller.signal });
        if (result.failed === 0) break;
        if (attempt >= policy.maxFixes) throw new Error('The merged change still fails its tests.');
        const fixed = await fix(run.llm, `Merge these two requests into one change.\nA: ${run.requirements[a]}\nB: ${run.requirements[b]}`,
          [...written].map(([path, content]) => ({ path, content })), result.output, agents.fixer, project);
        for (const f of fixed.files) assertSafePath(f.path, project.writable);
        await apply(fixed.files);
      }
      const merged = Object.fromEntries(written);
      run.changes.set(carry, { changes: merged, originals });
      if (!rebase) run.changes.delete(b);
      const diff = [...written].map(([path, content]) => diffFile({ path, content }, originals[path])).join('\n\n');
      const other = carry === a ? b : a;
      run.write({ run: carry, at: at(), type: 'log', stage: 'coder', text: rebase ? `Rebased on "${run.requirements[other]}", which already shipped: the change now builds on it.` : `Merged with "${run.requirements[b]}": one change now covers both requests.` });
      run.write({ run: carry, at: at(), type: 'output', stage: 'coder', kind: 'diff', content: diff });
      conflict.resolved = true;
      run.write({ at: at(), type: 'conflict', status: 'resolved', runs: conflict.runs, keep: rebase ? 'rebased' : 'merged' });
      if (!rebase) {
        const release = run.gates.get(b);
        run.gates.delete(b);
        release?.('merged');
      }
    } catch (err) {
      conflict.merging = false;
      run.write({ at: at(), type: 'conflict', status: 'merge-failed', runs: conflict.runs, reason: err.message });
    } finally {
      await sandbox?.cleanup();
    }
  }

  async function handleResolve(req, res) {
    if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    let body;
    try { body = await readJson(req); } catch (err) { return sendJson(res, 400, { error: err.message }); }
    const { runs, keep } = body;
    if (!Array.isArray(runs) || runs.length !== 2 || !runs.every(Number.isInteger) || !(keep === 'merge' || keep === 'rebase' || runs.includes(keep))) {
      return sendJson(res, 400, { error: 'Send runs: [a, b] and keep: a, b, "merge" or "rebase"' });
    }
    const conflict = active && openConflicts(active).find((c) => c.runs[0] === runs[0] && c.runs[1] === runs[1]);
    if (!conflict) return sendJson(res, 409, { error: 'No such conflict is waiting' });
    if (conflict.merging) return sendJson(res, 409, { error: 'The merge is already running' });
    const shippedSide = conflict.shipped !== undefined;
    if (shippedSide !== (keep === 'rebase') && (shippedSide || keep === 'rebase')) {
      return sendJson(res, 400, { error: shippedSide ? 'One side already shipped: rebase the other on it, or reject it' : 'Rebase only applies when one side already shipped' });
    }
    if (keep === 'merge' || keep === 'rebase') {
      conflict.merging = true;
      mergeLanes(active, conflict); // runs in the background; progress arrives as conflict events
      return sendJson(res, 200, { ok: true });
    }
    conflict.resolved = true;
    active.write({ at: Date.now() - active.t0, type: 'conflict', status: 'resolved', runs: conflict.runs, keep });
    const drop = conflict.runs.find((r) => r !== keep);
    const release = active.gates.get(drop);
    active.gates.delete(drop);
    release?.(false); // the other change is not shipped
    sendJson(res, 200, { ok: true });
  }

  async function handleStatic(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return sendJson(res, 400, { error: 'Bad path' }); }
    if (rel.endsWith('/')) rel += 'index.html';
    const root = path.resolve(webDir);
    const file = path.resolve(root, `.${rel}`);
    if (file !== root && !file.startsWith(root + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    } catch {
      sendJson(res, 404, { error: 'Not found' });
    }
  }

  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const route =
      req.method === 'GET' && pathname === '/api/status' ? async () => sendJson(res, 200, { live: Boolean(llmFactory()), localOnly, rules, provider: { type: providerInfo.type, model: providerInfo.model, capabilities: providerInfo.capabilities, keyEnv: providerInfo.keyEnv, ready: Boolean(llmFactory()) }, project: { ...project.summary(), targets: availableTargets(project) }, policy, pullRequest: { ...pullRequest, ready: Boolean(githubToken) }, agents: Object.fromEntries(Object.entries(agents).map(([n, a]) => [n, { ...a, instructions: clip(a.instructions, 200) }])) })
      : req.method === 'POST' && pathname === '/api/run' ? () => handleRun(req, res)
      : req.method === 'GET' && pathname === '/api/provider/models' ? () => handleProviderModels(res)
      : req.method === 'GET' && pathname === '/api/settings' ? async () => sendJson(res, 200, { settings: { policy, pullRequest, agents }, rules, defaults: DEFAULT_SETTINGS, canEdit: Boolean(configFile) })
      : req.method === 'PUT' && pathname === '/api/settings' ? () => handleSettingsPut(req, res)
      : req.method === 'POST' && pathname === '/api/intake' ? () => handleIntake(req, res)
      : req.method === 'POST' && pathname === '/api/batch' ? () => handleBatch(req, res)
      : req.method === 'POST' && pathname === '/api/approve' ? () => handleApprove(req, res)
      : req.method === 'POST' && pathname === '/api/ship' ? () => handleShip(req, res)
      : req.method === 'POST' && pathname === '/api/answer' ? () => handleAnswer(req, res)
      : req.method === 'POST' && pathname === '/api/lane' ? () => handleLane(req, res)
      : req.method === 'POST' && pathname === '/api/resolve' ? () => handleResolve(req, res)
      : req.method === 'GET' ? () => handleStatic(req, res)
      : async () => sendJson(res, 405, { error: 'Method not allowed' });
    route().catch((err) => {
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
      else res.end();
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const port = Number(process.env.PORT) || 8787;
  const configFile = path.join(root, 'factory.config.json');
  let settings;
  let providerConfig;
  let rules;
  try { settings = loadSettings(configFile); providerConfig = loadProviderConfig(configFile); rules = loadRules(path.join(root, 'factory.rules.json')); } catch (err) {
    console.error(`Cannot start: ${err.message}`);
    process.exit(1);
  }
  // Optional: your own project instead of the sample app (flags, or factory.project.json). Chosen here, never from the browser.
  let project;
  try {
    const opts = projectOptions({ argv: process.argv.slice(2), file: path.join(root, 'factory.project.json') });
    project = opts ? await loadProject(opts) : undefined;
  } catch (err) {
    if (!(err instanceof ProjectError)) throw err;
    console.error(`Cannot start: ${err.message}`);
    process.exit(1);
  }
  const localOnly = localOnlyRequested(process.argv.slice(2), process.env);
  const providerInfo = describeProvider(providerConfig, process.env, { localOnly });
  createServer({
    localOnly,
    providerInfo,
    policy: settings.policy,
    agents: settings.agents,
    pullRequest: settings.pullRequest,
    rules,
    githubToken: process.env.FACTORY_GITHUB_TOKEN || undefined,
    configFile,
    llmFactory: () => {
      try { return createProvider(providerConfig, process.env, fetch, { localOnly }); } catch (err) {
        if (err instanceof ProviderConfigError) return null; // live mode stays off; the message names the variable
        throw err;
      }
    },
    srcDir: project ? project.dir : path.join(root, 'sample-app'),
    project,
    webDir: path.join(root, 'web'),
  }).listen(port, '127.0.0.1', () => {
    if (localOnly) console.log(`Local-only mode: on. Hosted providers and pull requests are refused${settings.pullRequest.enabled ? ' (pull requests in the settings are ignored)' : ''}.`);
    else if (settings.pullRequest.enabled) console.log(`Pull requests: on, for ${settings.pullRequest.repo} (${process.env.FACTORY_GITHUB_TOKEN ? 'token found' : 'FACTORY_GITHUB_TOKEN is NOT set, so runs will be refused'}). Nothing is merged automatically.`);
    if (project) {
      console.log(`Project: ${project.dir}\n  tests run with: ${project.testCommand}\n  agents may write: ${project.writable.join(', ')}`);
      if (project.depsDir) console.log(`  dependencies: ${project.depsDir} (${project.depsMode === 'copy' ? 'copied' : 'linked'} into each sandbox)`);
      if (project.writeBack === 'branch') console.log('  approved changes can be written to a new git branch here (--write-back branch); the current branch and your files are never touched');
      if (project.passEnv?.length) console.log(`  environment variables passed to the tests (besides PATH and HOME): ${project.passEnv.join(', ')}`);
      checkBaseline(project.dir, project).then((b) => {
        console.log(b.ok ? `  baseline: the tests pass on the untouched copy (${b.passed} passed)` : `BASELINE FAILS: the tests already fail on the untouched copy of your project (${b.failed} failed), before any agent changed anything. Fix this first, or every run will fail. Output:\n${b.output.slice(-1500)}`);
      }, (err) => console.log(`  baseline: could not run the tests (${err.message})`));
      console.log('WARNING: live mode runs code written by a model, on this computer, with your user rights. Only use a project you can afford to break, on a computer with nothing private on it. See "Use your own project" in the README.');
    }
    console.log(`Software factory demo: http://127.0.0.1:${port}  (live mode ${providerInfo.ready ? `ready, provider ${providerInfo.type}, model ${providerInfo.model}` : `off: ${providerInfo.problem ?? `set ${providerInfo.keyEnv}`}`})`);
  });
}
