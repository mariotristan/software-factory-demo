import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { loadRecording } from '../player.js';
import { laneActiveMs } from '../state.js';
import { validateEvents } from '../validate.js';

const DIR = new URL('../recordings/', import.meta.url);
const TYPES = new Set(['stage', 'log', 'output', 'gate', 'metrics', 'usage', 'clarify', 'error', 'end']);
const STAGES = new Set(['requirement', 'planner', 'coder', 'tester', 'security', 'deployer']);
const files = readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'batch.json' && f !== 'conflict-batch.json' && f !== 'failure-drill.json' && f !== 'clarify-batch.json');
const EXPECTED_OUTCOME = { 'security-stop.json': 'failed', 'tester-gives-up.json': 'failed' }; // every other recording ends deployed

test('at least one recording ships with the demo', () => assert.ok(files.length > 0));

for (const file of files) {
  test(`${file} loads, follows the event schema and ends as expected`, async () => {
    const events = await loadRecording(file, async () => ({
      ok: true, status: 200, json: async () => JSON.parse(readFileSync(new URL(file, DIR), 'utf8')),
    }));
    for (const e of events) {
      assert.ok(TYPES.has(e.type), `unknown type ${e.type}`);
      if (e.stage) assert.ok(STAGES.has(e.stage), `unknown stage ${e.stage}`);
    }
    assert.deepEqual(validateEvents(events), [], 'passes the shared schema check');
    assert.deepEqual(events.map((e) => e.at), [...events.map((e) => e.at)].sort((a, b) => a - b), 'at is non-decreasing');
    assert.equal(events.at(-1).type, 'end');
    assert.equal(events.at(-1).outcome, EXPECTED_OUTCOME[file] ?? 'deployed');
  });

  test(`${file} reports a cycle time that matches its own timeline`, () => {
    const events = JSON.parse(readFileSync(new URL(file, DIR), 'utf8'));
    const m = events.find((e) => e.type === 'metrics');
    if (!m) return; // runs that stop early report no metrics
    assert.ok(Math.abs(m.cycleSeconds - laneActiveMs(events) / 1000) <= 1, `${m.cycleSeconds}s vs ${laneActiveMs(events) / 1000}s`);
  });
}

test('fixture.json shows a failed test run followed by an agent fix and a green run', () => {
  const events = JSON.parse(readFileSync(new URL('fixture.json', DIR), 'utf8'));
  const runs = events.filter((e) => e.type === 'output' && e.kind === 'tests').map((e) => /(\d+) failed/.exec(e.content)[1] | 0);
  assert.ok(runs.length >= 2 && runs[0] > 0 && runs.at(-1) === 0, `test runs: ${runs}`);
  const failedAt = events.findIndex((e) => e.type === 'stage' && e.stage === 'tester' && e.status === 'failed');
  assert.ok(failedAt >= 0);
  assert.ok(events.slice(failedAt).some((e) => e.type === 'stage' && e.stage === 'coder' && e.status === 'running'));
  assert.ok(events.find((e) => e.type === 'metrics').fixes >= 1);
});

const load = (f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8'));

test('batch.json lists 1 to 4 entries whose urls exist and whose titles are non-empty', () => {
  const manifest = load('batch.json');
  assert.ok(Array.isArray(manifest) && manifest.length >= 1 && manifest.length <= 4);
  for (const m of manifest) {
    assert.ok(typeof m.title === 'string' && m.title.trim().length > 0);
    assert.ok(files.includes(m.url), `${m.url} exists`);
  }
});

test('clean-run.json has no failing test run and no self-corrections', () => {
  const events = load('clean-run.json');
  const runs = events.filter((e) => e.type === 'output' && e.kind === 'tests');
  assert.ok(runs.length >= 1 && runs.every((e) => /\b0 failed/.test(e.content)));
  assert.equal(events.find((e) => e.type === 'metrics').fixes, 0);
});

test('security-stop.json stops at a high security finding with no gate or deploy', () => {
  const events = load('security-stop.json');
  assert.ok(events.some((e) => e.type === 'stage' && e.stage === 'security' && e.status === 'failed'));
  const findings = events.find((e) => e.type === 'output' && e.kind === 'findings');
  assert.match(findings.content, /- high:/);
  assert.equal(events.some((e) => e.stage === 'deployer' || e.type === 'gate' || e.type === 'metrics'), false);
});

test('the three recordings differ in length so the lanes finish at different times', () => {
  const t = ['fixture.json', 'clean-run.json', 'security-stop.json'].map((f) => laneActiveMs(load(f)));
  assert.ok(t[0] > t[1] && t[1] > t[2], `lengths ${t}`);
});

test('conflict-batch.json declares a real clash between two lanes whose recordings both change that file', () => {
  const m = load('conflict-batch.json');
  assert.ok(m.lanes.length >= 2 && m.lanes.length <= 4);
  for (const l of m.lanes) { assert.ok(l.title.trim()); assert.ok(files.includes(l.url), `${l.url} exists`); }
  assert.ok(m.conflicts.length >= 1);
  for (const c of m.conflicts) {
    assert.equal(c.details.length, 2);
    for (const run of c.runs) {
      const diff = load(m.lanes[run].url).find((e) => e.kind === 'diff').content;
      for (const f of c.files) assert.ok(diff.includes(`+++ ${f}`), `lane ${run} changes ${f}`);
    }
  }
});

test('security-fix.json shows a medium finding sent back to the coder, then a clean review', () => {
  const events = load('security-fix.json');
  const failedAt = events.findIndex((e) => e.type === 'stage' && e.stage === 'security' && e.status === 'failed');
  assert.ok(failedAt >= 0);
  assert.match(events.find((e) => e.kind === 'findings').content, /medium/);
  const after = events.slice(failedAt);
  assert.ok(after.some((e) => e.type === 'stage' && e.stage === 'coder' && e.status === 'running'));
  assert.ok(after.some((e) => e.type === 'stage' && e.stage === 'security' && e.status === 'done'));
  assert.equal(events.find((e) => e.type === 'metrics').securityFixes, 1);
});

test('conflict-batch.json scripts an agent merge that covers both requests', () => {
  const [c] = load('conflict-batch.json').conflicts;
  assert.ok(c.merge && c.merge.log && c.merge.diff.includes('+++ src/orders.js'));
  assert.match(c.merge.diff, /free/i);
  assert.match(c.merge.diff, /\$?10|flat/i);
});

test('tester-gives-up.json runs out of fix attempts, says why and hands over to a person', () => {
  const events = JSON.parse(readFileSync(new URL('tester-gives-up.json', DIR), 'utf8'));
  const runs = events.filter((e) => e.type === 'output' && e.kind === 'tests');
  assert.equal(runs.length, 3, 'first run plus two fix attempts');
  assert.ok(runs.every((r) => /[1-9]\d* failed/.test(r.content)), 'never goes green');
  const stages = events.filter((e) => e.type === 'stage').map((e) => `${e.stage}:${e.status}`);
  assert.ok(!stages.some((x) => x.startsWith('security') || x.startsWith('deployer')), 'never reaches security or deploy');
  const last = events.filter((e) => e.type === 'log').at(-1);
  assert.match(last.text, /after 2 fix attempts.*person/);
});

test('failure-drill.json pairs the failing item with one that ships and names real files', () => {
  const m = JSON.parse(readFileSync(new URL('failure-drill.json', DIR), 'utf8'));
  assert.equal(m.lanes.length, 2);
  for (const l of m.lanes) assert.ok(files.includes(l.url), `${l.url} exists`);
  assert.ok(m.lanes.some((l) => l.url === 'tester-gives-up.json'));
});

test('clarify.json asks questions before planning and still ends deployed; its manifest points at real files', () => {
  const events = load('clarify.json');
  const ask = events.findIndex((e) => e.type === 'clarify' && e.status === 'asking');
  assert.ok(ask >= 0, 'has a question');
  assert.ok(events[ask].questions.length >= 1 && events[ask].questions.length <= 2);
  assert.ok(ask < events.findIndex((e) => e.type === 'stage' && e.stage === 'planner' && e.status === 'running'), 'asked before the planner starts');
  assert.equal(events.some((e) => e.type === 'clarify' && e.status !== 'asking'), false, 'the answer comes from the viewer, not the recording');
  const m = load('clarify-batch.json');
  assert.ok(m.lanes.length >= 1 && m.lanes.length <= 4);
  for (const l of m.lanes) assert.ok(files.includes(l.url), `${l.url} exists`);
});
