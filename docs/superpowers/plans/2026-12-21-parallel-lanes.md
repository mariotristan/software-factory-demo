# Parallel Lanes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run several work items through the pipeline at the same time, in the real server and in the demo page.

**Architecture:** The server gets a multi-run core shared by `POST /api/run` (one run, untagged events) and a new `POST /api/batch` (up to 4 runs, events tagged with `run`). The page models a batch of lanes, each lane reusing the existing single-run reducer, and renders a board with a shared approval queue and a computed summary.

**Tech Stack:** Node 22+ (ESM, `node:test`, no dependencies), plain HTML/CSS/JS.

**Spec:** `docs/superpowers/specs/2026-12-21-parallel-lanes-design.md` (builds on `2026-12-20-software-factory-demo-design.md`)

## Global Constraints

- Never mention any company or brand name in code, docs, copy, commits or issues. Run `grep -rniI 'sl[a]lom' --exclude-dir=.git --exclude-dir=.superpowers .` before every commit (the bracket keeps the pattern itself clean); it must print nothing.
- Git identity: `mariotristan <mariotristan@gmail.com>` (already configured in this repo). Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- No npm runtime dependencies, no build step. `npm test` must pass on Node 24 and on Node 22 (`npx -y node@22 --test "web/test/*.test.js" "server/test/*.test.js"`).
- Cap: at most 4 runs per batch; each requirement 1-2000 characters. One batch or run at a time overall (existing 409 stays).
- The single-run route `POST /api/run`, its event shape (no `run` field) and its tests must keep working unchanged.
- POSTs require `Content-Type: application/json` (415 otherwise). The API key never reaches the browser.
- Animations stay switchable and honour reduced motion; with animations off nothing types or transitions.
- Stage ids: `requirement`, `planner`, `coder`, `tester`, `security`, `deployer`. Event schema as in the first plan, plus optional `run` (integer lane index) on batch events.
- Live prefill requirements (one per line): the discount code requirement from the first plan; `Add order cancellation: POST /orders/:id/cancel marks the order cancelled; cancelling an unknown order returns 404.`; `Reject empty orders: POST /orders with an empty items list returns 400.`

## Review Focus

- One lane waiting at its approval gate must not block other lanes from finishing (server and replay). (Tasks 1, 3)
- One run throwing or ending failed/rejected must not stop or corrupt the others. (Task 1)
- A batch with 0 items, more than 4, a non-string item, a blank item, or an over-long item is refused with 400 and starts nothing. (Task 1)
- Disconnecting mid-batch rejects every waiting gate, aborts model calls and frees the slot at once. (Task 1)
- `POST /api/approve` with a `run` that is not waiting, or with no `run` while zero or several gates wait, returns 409 and approves nothing. (Task 1)
- Pressing Reset while several lanes run or wait leaves no stale lanes or held gates, and a new Run starts clean. (Task 5)
- The summary never divides by or sums empty lanes badly: an empty batch, a lane with no events, and a stopped lane give sensible numbers. (Task 2)

---

### Task 1: Multi-run server core and `POST /api/batch`

**Files:**
- Modify: `server/server.js`
- Test: `server/test/server.test.js`

**Interfaces:**
- Consumes: `runPipeline({llm, requirement, srcDir, emit, waitForApproval})` from `server/pipeline.js` (unchanged).
- Produces:
  - `POST /api/batch` body `{requirements: string[]}` -> `text/event-stream`; every event is the pipeline event plus `run: <index>`. The stream ends when all runs have ended. Errors: 415 (content type), 503 (no key, `{error:'ANTHROPIC_API_KEY not set'}`), 400 (invalid list), 409 (a run or batch is active).
  - `POST /api/approve` body `{approved: boolean, run?: number}`: with `run`, resolves that lane's waiting gate; without it, resolves the only waiting gate. Returns 409 when the target is not waiting, or when no `run` is given and zero or more than one gate waits.
  - `POST /api/run` behaviour and event shape unchanged (events carry no `run`).

- [ ] **Step 1: Write failing tests** in `server/test/server.test.js` (reuse `start`, `happyLlm`, `openRun`-style helpers; add `openBatch(base, requirements, signal)` returning `{res, events, until}`). Names and assertions:
  - `batch streams tagged events from every run and ends deployed for each` — 3 requirements; wait for three `gate waiting` events (one per `run` 0,1,2); approve each with `{approved:true, run}`; every run's last event is `end` with `outcome:'deployed'`; every event has a numeric `run`.
  - `a lane waiting at its gate does not block other lanes` — 2 requirements; approve only run 1; run 1 reaches `end deployed` while run 0 is still waiting; then approve run 0.
  - `one rejected lane leaves the others deployed` — reject run 0, approve run 1; outcomes `rejected` and `deployed`.
  - `one failing run does not stop the others` — llm factory whose first call (any run) returns malformed coder JSON for run 0 only (use a per-requirement fake keyed by the requirement text); run 0 ends `failed`, run 1 ends `deployed`.
  - `batch refuses invalid lists with 400 and starts nothing` — table: `[]`, 5 items, `['  ']`, `[123]`, a 2001-character string, missing `requirements`; afterwards a valid single `/api/run` still returns 200 (slot not taken).
  - `batch returns 503 without key`, `batch returns 415 without a JSON content type`, `batch while a run is active returns 409`.
  - `approve without run resolves the only waiting gate`, `approve without run is 409 when two gates wait`, `approve with a run that is not waiting is 409`.
  - `batch disconnect rejects all gates and frees the slot` — open a 2-item batch, wait for both gates, abort the client; within 1s a new `/api/run` returns 200.
- [ ] **Step 2:** Run `node --test server/test/server.test.js`; expected FAIL (404/405 for `/api/batch`, new tests failing).
- [ ] **Step 3:** Refactor `server/server.js` so one internal `startRuns(res, requirements, {tag})` serves both routes. Keep the existing `active` slot, `AbortController`, guarded llm and disconnect handling; replace the single `resolveGate` with a `Map<number, (approved:boolean)=>void>` of waiting gates; tag events with `run` only when `tag` is true; use `Promise.all` over the per-run `runPipeline` calls and end the response when all settle. `/api/run` calls `startRuns(res, [requirement], {tag:false})`. Add `MAX_BATCH = 4`.
- [ ] **Step 4:** Run `npm test`; expected PASS, including every pre-existing server test unchanged. Run the Node 22 command from Global Constraints; expected PASS.
- [ ] **Step 5:** Commit `feat: concurrent runs and POST /api/batch`.

### Task 2: Batch state and summary

**Files:**
- Modify: `web/state.js`
- Test: `web/test/state.test.js`

**Interfaces:**
- Consumes: existing `initialState()`, `reduce(state, e)`.
- Produces (exports from `web/state.js`):
  - `initialBatch(titles: string[]): Batch` where `Batch = {lanes: {title: string, state: State, events: Event[]}[]}`.
  - `reduceBatch(batch: Batch, e: Event): Batch` — routes by `e.run ?? 0` to that lane (applies `reduce`, appends `e` to `events`); an out-of-range or non-integer `run` leaves the batch unchanged; does not mutate the input.
  - `laneActiveMs(events: Event[]): number` — last event's `at` minus the time between each `gate waiting` and its next `gate approved|rejected`; `0` for no events.
  - `batchSummary(batch: Batch): {shipped: number, stopped: number, running: number, parallelSeconds: number, sequentialSeconds: number}` — `shipped` counts lanes with outcome `deployed`; `stopped` counts `rejected` or `failed`; `running` counts lanes with no outcome that have at least one event; `parallelSeconds` is the max `laneActiveMs`/1000 over lanes, `sequentialSeconds` the sum, both rounded to whole seconds; all zeros for an empty batch.
  - `splitRequirements(text: string): string[]` — split on newlines, trim, drop blanks.

- [ ] **Step 1: Write failing tests:** `initialBatch makes one idle lane per title`, `reduceBatch routes events to the lane in run`, `reduceBatch treats a missing run as lane 0`, `reduceBatch ignores out-of-range run`, `reduceBatch does not mutate its input`, `laneActiveMs subtracts gate waiting time` (events at 0,1000, gate waiting 2000, approved 5000, end 6000 -> 3000), `laneActiveMs is 0 for no events`, `batchSummary counts shipped stopped and running`, `batchSummary parallel is the longest lane and sequential is the sum` (lanes of 4s, 6s, 2s -> 6 and 12), `batchSummary of an empty batch and of lanes with no events is all zeros`, `splitRequirements trims and drops blank lines`.
- [ ] **Step 2:** Run `node --test web/test/state.test.js`; expected FAIL (missing exports).
- [ ] **Step 3:** Implement the exports in `web/state.js`.
- [ ] **Step 4:** Run `npm test`; expected PASS.
- [ ] **Step 5:** Commit `feat: batch state and summary`.

### Task 3: Replaying several recordings at once

**Files:**
- Modify: `web/player.js`
- Test: `web/test/player.test.js`

**Interfaces:**
- Consumes: existing `replay`, `loadRecording`.
- Produces:
  - `loadBatch(manifestUrl: string, fetchFn = fetch): Promise<{title: string, events: Event[]}[]>` — fetches the manifest (an array of `{title, url}`; 1-4 entries; errors start with `Recording`), then `loadRecording` for each url resolved relative to the manifest url's directory.
  - `replayAll(lanes: Event[][], onEvent: (e: Event & {run: number}) => void | Promise<void>, opts?: {speed?, sleep?, signal?}): Promise<void>` — replays every lane concurrently (each lane keeps its own timing); each emitted event is a copy with `run` set to the lane index; a lane held by a returned promise (the approval gate) does not delay other lanes; resolves when all lanes finish or the signal aborts.

- [ ] **Step 1: Write failing tests:** `loadBatch loads each recording named in the manifest`, `loadBatch rejects with a "Recording" error for a bad manifest` (404, non-array, empty array, more than 4, entry without title or url), `loadBatch resolves urls relative to the manifest`, `replayAll tags events with their lane index`, `replayAll runs lanes concurrently` (use a fake clock: injected `sleep` that records pending timers and a driver that advances them in time order; assert a lane-1 event with an earlier `at` is emitted before a lane-0 event with a later `at`), `replayAll does not let a held lane block the others` (lane 0's handler returns a never-resolving promise at its first event; lane 1 still emits all its events and replayAll's promise stays pending until released/aborted), `replayAll stops all lanes when aborted`.
- [ ] **Step 2:** Run `node --test web/test/player.test.js`; expected FAIL.
- [ ] **Step 3:** Implement `loadBatch` and `replayAll` (build on `replay`; tag events by wrapping `onEvent`).
- [ ] **Step 4:** Run `npm test`; expected PASS.
- [ ] **Step 5:** Commit `feat: replay several recordings concurrently`.

### Task 4: Two new recordings and the batch manifest

**Files:**
- Create: `web/recordings/clean-run.json`, `web/recordings/security-stop.json`, `web/recordings/batch.json`
- Modify: `web/test/recordings.test.js`

**Interfaces:**
- Produces: `batch.json` = `[{"title":"Discount code (with a self-fix)","url":"fixture.json"},{"title":"Order cancellation","url":"clean-run.json"},{"title":"Reject empty orders","url":"security-stop.json"}]`.
  - `clean-run.json`: requirement `Add order cancellation: POST /orders/:id/cancel marks the order cancelled; cancelling an unknown order returns 404.`; all tests pass first time; ends `deployed`; metrics `fixes: 0`; total active time shorter than `fixture.json` (roughly 35s of recorded time vs 58s).
  - `security-stop.json`: requirement `Reject empty orders: POST /orders with an empty items list returns 400.`; tests pass; the security stage emits a findings output with a `high` finding (for example an unvalidated `items` field accepting negative quantities) and `stage security failed`; ends `{type:'end', outcome:'failed'}`; no gate, no deployer events, no metrics event; roughly 25s of recorded time.
  - Every file follows the event schema, `at` non-decreasing.

- [ ] **Step 1: Update `web/test/recordings.test.js` first (failing):** the per-file loop skips `batch.json`; the "ends deployed" assertion applies to `fixture.json` and `clean-run.json`, while `security-stop.json` must end `failed` with a `security:failed` stage and no `deployer` events; add `batch.json lists 1 to 4 entries whose urls exist and whose titles are non-empty`; add `clean-run.json has no failing test run and fixes is 0`.
- [ ] **Step 2:** Run `node --test web/test/recordings.test.js`; expected FAIL (files missing).
- [ ] **Step 3:** Hand-write the three JSON files to the descriptions above (generate with a throwaway script if convenient; do not commit the script).
- [ ] **Step 4:** Run `npm test`; expected PASS (also on Node 22).
- [ ] **Step 5:** Commit `feat: sample recordings for a parallel batch`.

### Task 5: Lane board UI

**Files:**
- Modify: `web/index.html`, `web/styles.css`, `web/app.js`

**Interfaces:**
- Consumes: `initialBatch`, `reduceBatch`, `batchSummary`, `splitRequirements`, `loadBatch`, `replayAll`, `loadRecording`, `replay`, `captionFor`, `typedSlice`, `parseTestSummary`, `progressFraction`; server `POST /api/run`, `POST /api/batch`, `POST /api/approve`, `GET /api/status`.
- Produces (behaviour): one lane per work item, each with its title, six stage chips, its own progress track and request token; a detail panel for the selected lane and stage (existing caption, typed output, ticking tests); a shared "Waiting for you" queue listing each lane at its gate with Approve and Reject buttons that act on that lane only; a summary strip (items shipped, stopped, time in parallel vs one after another, plus the existing self-corrections and approvals tiles).

- [ ] **Step 1:** Recorded mode loads `recordings/batch.json` by default and plays all lanes together with `replayAll`; `?rec=<url>` still plays that one recording as a single untitled lane. Live mode: `splitRequirements(textarea)`: 1 line -> `/api/run` (lane 0), 2-4 lines -> `/api/batch`, more than 4 -> show "Up to 4 requests at a time." and start nothing; 0 lines -> show "Add at least one request." Live prefill is the three requirements from Global Constraints, one per line; recorded mode shows a read-only note listing the three titles instead of an editable box.
- [ ] **Step 2:** Replace the singleton timeline, token, track, gate and caption elements with per-lane DOM created by one builder function; the detail panel and its typing/ticking logic key start times by `lane:stage:kind:index`. Selection follows the most recent stage event across lanes until the user clicks a chip, then stays on the clicked lane and stage until Run or Reset.
- [ ] **Step 3:** The approval queue renders one row per lane whose `state.gate === 'waiting'`. In recorded mode a held lane resumes on Approve; Reject ends that lane `rejected` and aborts only that lane (use a per-lane `AbortController`). In live mode the buttons POST `/api/approve` with `{approved, run}` (omit `run` for a single run). Reset aborts every lane, releases every held gate without approving (live: close the connection, never POST approve), clears timings and lanes.
- [ ] **Step 4:** Summary strip uses `batchSummary`; show "—" until the first lane ends; show the one-after-another time only when more than one lane has ended.
- [ ] **Step 5: Verify in headless Edge** (`/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --headless=new --virtual-time-budget=... --screenshot=<scratchpad path>`, throwaway smoke pages deleted afterwards): (a) three lanes visible and moving at the same time at 2x; (b) the discount lane shows the red test square and "Fixing" token; (c) the security-stop lane ends `Stopped` while others continue; (d) with two gates waiting, approving one lane leaves the other waiting; (e) Reset mid-run leaves no lanes held and a new Run starts clean; (f) animations off: no carets, transitions 0s; (g) `?rec=recordings/fixture.json` shows one lane. Look at the screenshots and fix layout problems (lanes must be readable at 1100px wide and stack sensibly at 700px).
- [ ] **Step 6:** Run `npm test` (Node 24 and Node 22); expected PASS. Commit `feat: parallel lane board`.

### Task 6: Docs, deploy, verify

**Files:**
- Modify: `README.md`, `docs/demo-script.md`

- [ ] **Step 1:** README: describe parallel lanes, the batch route (up to 4 requests, one per line in Live mode), that lanes work in isolated copies and merging is out of scope, and the cost note (more requests means more model calls at once). Demo script: add a short opening beat on the three lanes moving together, point at the approval queue, and the security-stop lane as proof that one stopped item does not stop the rest.
- [ ] **Step 2:** Run the name check from Global Constraints (empty output), `npm test` on Node 24 and Node 22 (all pass).
- [ ] **Step 3:** Commit `docs: parallel lanes`, `git push origin main`, poll `gh run list -R mariotristan/software-factory-demo --limit 1` until `completed success`, then confirm `https://mariotristan.github.io/software-factory-demo/recordings/batch.json` returns the manifest.
- [ ] **Step 4:** Open a GitHub issue "Merge changes from parallel lanes" noting that lanes work in isolated copies and a real factory needs a merge step; link the design doc.
