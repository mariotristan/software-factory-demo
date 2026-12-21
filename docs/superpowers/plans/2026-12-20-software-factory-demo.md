# Software Factory Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A hybrid (recorded/live) web demo of an AI-agent pipeline taking a requirement to a tested, reviewed, deployed change.

**Architecture:** A static frontend (`web/`) renders a stream of typed pipeline events. Events come from either a recorded JSON file (replayed with timing) or a local Node server (`server/`) that runs real Claude-backed agents and streams the same events over SSE. The recorded file is captured from a real live run, so both modes share one event schema.

**Tech Stack:** Node 20+ (ESM, `node:test`, built-in `fetch`, no npm dependencies), plain HTML/CSS/JS frontend, Anthropic Messages API over `fetch`, GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-12-20-software-factory-demo-design.md`

## Global Constraints

- Git identity for ALL git/GitHub work: `mariotristan` (`git config user.name mariotristan`, `user.email mariotristan@gmail.com`; remote `github.com/mariotristan/software-factory-demo`; verify `gh auth status` shows `mariotristan` before any push).
- Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Visual style: blue-led palette (primary `#0C62FB`, dark `#002FAF`, one accent `#FF4D5F` for failures), sentence-case headlines, plain and warm copy. Never mention any company or brand name in code, docs, UI copy or commit messages.
- No build step, no npm runtime dependencies. Recorded mode must work from static files only.
- API key only via env var `ANTHROPIC_API_KEY`, read in `server/` only. Never read or write `.env` files. Never send the key to the browser.
- Model id: `claude-sonnet-5-5` (single constant in `server/llm.js`).
- Pipeline stage ids, in order: `requirement`, `planner`, `coder`, `tester`, `security`, `deployer`.
- Sample app: orders API; canned requirement text: `Add a discount code endpoint: POST /orders/:id/discount with {"code": "SAVE10"} applies 10% off; unknown codes return 400.`
- Deploy stage is simulated (no real AWS calls).

## Event Schema (shared by all tasks)

Every event has `at` (ms offset from run start, number). Types:
- `{type:'stage', stage, status:'running'|'done'|'failed'|'waiting'}`
- `{type:'log', stage, text}`
- `{type:'output', stage, kind:'plan'|'diff'|'tests'|'findings'|'deploy', content: string}`
- `{type:'gate', stage:'deployer', status:'waiting'|'approved'|'rejected'}`
- `{type:'metrics', cycleSeconds, checksPassed, checksTotal}`
- `{type:'error', message}`
- `{type:'end', outcome:'deployed'|'rejected'|'failed'}`

## Review Focus

- `ANTHROPIC_API_KEY` missing in live mode: UI shows a clear message and offers recorded mode; recorded still works. (Task 6)
- Coder returns file paths like `../../etc/x` or absolute paths: sandbox rejects them, run fails safely. (Task 4)
- Model returns malformed/non-JSON output: stage fails with an `error` event, no deploy. (Task 5)
- Tests fail after coder step: tester stage `failed`, pipeline ends `failed`, deployer never runs. (Task 5)
- Presenter rejects at the gate, or double-clicks Run, or the browser disconnects mid-run: no deploy; second run is ignored/restarted cleanly; server stops the run. (Tasks 3, 6)
- Recording file missing or corrupt: UI shows an error instead of hanging. (Task 2)

---

### Task 1: Repo scaffold and sample app

**Files:**
- Create: `package.json`, `.gitignore`, `sample-app/src/orders.js`, `sample-app/test/orders.test.js`, `README.md` (stub)

**Interfaces:**
- Produces: `sample-app/src/orders.js` exports `createStore(): {create(items: {sku:string, price:number, qty:number}[]): Order, get(id:string): Order|undefined}` and `routes(store): (method:string, path:string, body:object) => {status:number, body:object}`. `Order = {id, items, total}`. Existing routes: `POST /orders`, `GET /orders/:id`. Sample app tests run with `node --test sample-app/test`.

- [ ] **Step 1:** `git init`, set the `mariotristan` identity (Global Constraints), add `.gitignore` (`node_modules`, `.env*`, `.tmp/`). `package.json`: `"type":"module"`, scripts `test` (`node --test web/test server/test`), `sample:test` (`node --test sample-app/test`), `start` (`node server/server.js`).
- [ ] **Step 2: Write failing tests** in `sample-app/test/orders.test.js`: `create then get returns same order`, `total is sum of price*qty`, `GET unknown id returns 404`, `POST /orders returns 201 with id`.
- [ ] **Step 3:** Run `npm run sample:test`; expected FAIL (module missing).
- [ ] **Step 4:** Implement `createStore` and `routes` in `orders.js` (in-memory Map; ids `o1`, `o2`, ...).
- [ ] **Step 5:** Run `npm run sample:test`; expected PASS (4 tests).
- [ ] **Step 6:** Commit `chore: scaffold repo and sample orders app` (verify `git log -1 --format=%an` prints `mariotristan`).

### Task 2: Event player (recorded replay)

**Files:**
- Create: `web/player.js`, `web/test/player.test.js`, `web/recordings/fixture.json`

**Interfaces:**
- Produces (ESM, works in browser and Node): `loadRecording(url: string, fetchFn = fetch): Promise<Event[]>` (throws `Error` with message starting `Recording` if fetch fails, non-JSON, or not an array of events with numeric `at`); `replay(events: Event[], onEvent: (e: Event) => void, opts?: {speed?: number, sleep?: (ms:number)=>Promise<void>, signal?: AbortSignal}): Promise<void>` which emits events in order, waiting `(e.at - prev.at)/speed` between them (default speed 1), resolving after the last event, and stopping silently when `signal` aborts.
- `fixture.json`: a minimal hand-written run covering every stage and event type, ending `deployed`.

- [ ] **Step 1: Write failing tests:** `replay emits events in order`, `replay waits delta/speed using injected sleep` (assert sleep args `[100, 50]` for `at` 0,100,150 at speed 1; `[50,25]` at speed 2), `replay stops when aborted`, `loadRecording rejects with "Recording" error on 404`, `loadRecording rejects on non-array JSON`, `loadRecording rejects on event missing numeric at`.
- [ ] **Step 2:** Run `node --test web/test`; expected FAIL.
- [ ] **Step 3:** Implement `player.js` as specified; write `fixture.json`.
- [ ] **Step 4:** Run `node --test web/test`; expected PASS.
- [ ] **Step 5:** Commit `feat: recorded-run player`.

### Task 3: Frontend UI (recorded mode end to end)

**Files:**
- Create: `web/index.html`, `web/styles.css`, `web/app.js`, `web/state.js`, `web/test/state.test.js`

**Interfaces:**
- Consumes: `replay`, `loadRecording` from `web/player.js`.
- Produces: `web/state.js` exports `initialState(): State`, `reduce(state: State, e: Event): State` (pure). `State = {stages: Record<stageId,{status:'idle'|'running'|'done'|'failed'|'waiting', logs:string[], outputs:{kind,content}[]}>, gate:'none'|'waiting'|'approved'|'rejected', metrics:{cycleSeconds,checksPassed,checksTotal}|null, outcome:null|'deployed'|'rejected'|'failed', error:string|null}`.
- `app.js` exposes DOM behavior: Run button (disabled while running), mode toggle (`Recorded` default / `Live`), requirement box prefilled with the canned requirement, Approve/Reject buttons shown only when `gate==='waiting'`, speed selector (1x/2x/4x), Reset.

- [ ] **Step 1:** Apply the blue-led palette, type and tone from Global Constraints to `styles.css` and UI copy.
- [ ] **Step 2: Write failing tests** for `reduce`: `stage event updates only that stage`, `log appends in order`, `output appends with kind`, `gate waiting sets gate and deployer status waiting`, `end sets outcome`, `error event sets error`, `unknown event type leaves state unchanged`.
- [ ] **Step 3:** Run `node --test web/test`; expected FAIL on state tests.
- [ ] **Step 4:** Implement `state.js`, then the UI: pipeline timeline on top (six stage chips with status), agent panel in the middle (selected stage's streaming log and output blocks; diffs rendered with +/- coloring), impact strip below (cycle time, checks passed). In recorded mode, the gate pauses replay until the presenter clicks Approve (continue) or Reject (emit local `gate rejected` + `end rejected`, stop). Run while running is ignored.
- [ ] **Step 5:** Run `node --test web/test`; expected PASS.
- [ ] **Step 6:** Serve `web/` with `python3 -m http.server -d web 8080`, load it with `fixture.json` as the recording, and verify manually: all six stages progress, gate approve and reject both work, a corrupt recording URL shows an error message, Run is a no-op mid-run. Record what you saw.
- [ ] **Step 7:** Commit `feat: pipeline UI with recorded replay`.

### Task 4: Sandbox (apply coder files, run tests)

**Files:**
- Create: `server/sandbox.js`, `server/test/sandbox.test.js`

**Interfaces:**
- Produces: `createSandbox(srcDir: string): Promise<{dir: string, applyFiles(files: {path:string, content:string}[]): Promise<void>, runTests(): Promise<{passed:number, failed:number, output:string}>, cleanup(): Promise<void>}>`. Copies `srcDir` to a fresh temp dir under `.tmp/`. `applyFiles` rejects (Error message starting `Unsafe path`) for absolute paths, any `..` segment, or paths outside `src/` and `test/`. `runTests` runs `node --test test` in the sandbox with a 30s timeout and parses pass/fail counts from TAP/spec output.

- [ ] **Step 1: Write failing tests:** `copies sample app and runs baseline tests passing (4 passed)`, `applyFiles writes new file then runTests counts it`, `rejects ../escape`, `rejects absolute path`, `rejects path outside src/ and test/`, `reports failed count when a test fails`, `cleanup removes dir`.
- [ ] **Step 2:** Run `node --test server/test/sandbox.test.js`; expected FAIL.
- [ ] **Step 3:** Implement per interface (use `fs.cp`, `child_process.execFile`).
- [ ] **Step 4:** Run; expected PASS.
- [ ] **Step 5:** Commit `feat: test sandbox with path safety`.

### Task 5: Agents and pipeline orchestration

**Files:**
- Create: `server/llm.js`, `server/agents.js`, `server/pipeline.js`, `server/test/pipeline.test.js`

**Interfaces:**
- Consumes: `createSandbox` (Task 4); Event Schema.
- Produces:
  - `llm.js`: `MODEL = 'claude-sonnet-5-5'`; `createLlm(apiKey: string, fetchFn = fetch): {complete(system: string, user: string): Promise<string>}` calling `POST https://api.anthropic.com/v1/messages` (headers `x-api-key`, `anthropic-version: 2023-06-01`; `max_tokens` 4096) and returning the concatenated text blocks; throws on non-2xx with status in the message.
  - `agents.js`: `plan(llm, requirement, sourceText): Promise<string>`, `code(llm, plan, sourceText): Promise<{files:{path,content}[]}>` (model must reply with JSON; throws `Error('Coder returned invalid JSON')` otherwise), `review(llm, diffText): Promise<{findings:{severity:'low'|'medium'|'high', note:string}[]}>`.
  - `pipeline.js`: `runPipeline({llm, requirement, srcDir, emit(e: Event): void, waitForApproval(): Promise<boolean>, now = Date.now}): Promise<void>`. Flow: planner -> coder (apply files into sandbox, emit unified-style `diff` output) -> tester (`runTests`, emit `tests` output) -> security (`review`; any `high` finding fails the run) -> gate -> deployer (simulated: logs "Deploying to staging...", emits `deploy` output). Emits `metrics` and `end`. Always cleans up the sandbox. On any thrown error: emit `error`, mark current stage `failed`, emit `end` with `failed`.

- [ ] **Step 1: Write failing tests** using a fake `llm` (scripted replies) and a recording `emit`: `happy path emits stages in order and ends deployed`, `deployer does not run if gate rejects (end rejected)`, `failing tests end failed and skip security and deployer`, `malformed coder JSON emits error and ends failed`, `coder path ../x ends failed with Unsafe path error`, `high severity finding ends failed before the gate`, `sandbox cleaned up on failure`, `metrics checksTotal counts tests plus security check`.
- [ ] **Step 2:** Run `node --test server/test/pipeline.test.js`; expected FAIL.
- [ ] **Step 3:** Implement `llm.js`, `agents.js` (system prompts: each agent returns only what the interface needs; coder must add a route to `src/orders.js` and tests in `test/`), and `pipeline.js`.
- [ ] **Step 4:** Run `npm test`; expected PASS.
- [ ] **Step 5:** Commit `feat: agent pipeline with fake-LLM tests`.

### Task 6: Live server and UI live mode

**Files:**
- Create: `server/server.js`, `server/test/server.test.js`
- Modify: `web/app.js` (live mode source)

**Interfaces:**
- Produces: `createServer({llmFactory: () => Llm|null, srcDir, webDir}): http.Server` plus a main entry that reads `ANTHROPIC_API_KEY` and listens on `PORT` (default 8787). Routes: static files from `web/` (reject traversal); `GET /api/status` -> `{live: boolean}` (true iff key present); `POST /api/run` body `{requirement}` -> SSE stream of events (`data: <json>\n\n`); `POST /api/approve` body `{approved: boolean}` resolves the waiting gate. One run at a time: a second `POST /api/run` while active returns 409. Client disconnect aborts the run and cleans up. Returns 503 JSON `{error:'ANTHROPIC_API_KEY not set'}` when live is unavailable.
- Consumes: `runPipeline`, `createLlm`.

- [ ] **Step 1: Write failing tests** (injected fake `llmFactory`): `status reports live false without key`, `run returns 503 without key`, `run streams SSE events ending with end`, `second concurrent run gets 409`, `approve false ends rejected`, `static file traversal returns 403 or 404`, `client disconnect cleans up and allows a new run`.
- [ ] **Step 2:** Run; expected FAIL.
- [ ] **Step 3:** Implement the server. In `app.js`, Live mode calls `/api/status` first; if `live` is false show "Live mode needs ANTHROPIC_API_KEY on the server. Switch to Recorded." and stay put. Live gate buttons POST `/api/approve`.
- [ ] **Step 4:** Run `npm test`; expected PASS.
- [ ] **Step 5:** Manual check without a key (`npm start`): Live shows the message, Recorded still works. With a key exported in the shell, run the canned requirement end to end and watch it deploy. Record what you saw.
- [ ] **Step 6:** Commit `feat: live mode server and UI`.

### Task 7: Capture the real recording

**Files:**
- Create: `scripts/record.js`, `web/recordings/discount-code.json`
- Modify: `web/app.js` (default recording URL -> `recordings/discount-code.json`)

**Interfaces:**
- Produces: `node scripts/record.js` runs `runPipeline` with the real LLM on the canned requirement, auto-approves the gate, and writes the emitted events (with `at` offsets) to `web/recordings/discount-code.json`. Exits non-zero if the run did not end `deployed`.

- [ ] **Step 1:** Implement `record.js`; export `ANTHROPIC_API_KEY` in the shell (not a file) and run it. Re-run until the outcome is `deployed` and the content reads well.
- [ ] **Step 2:** Add a test in `web/test/player.test.js`: `discount-code.json loads and ends deployed` (also validates every event type is in the schema).
- [ ] **Step 3:** Run `npm test`; expected PASS. Replay the recording in the browser at 2x and confirm it looks right.
- [ ] **Step 4:** Commit `feat: captured real run as default recording`.

### Task 8: Deploy, README, demo script

**Files:**
- Create: `.github/workflows/pages.yml`, `docs/demo-script.md`
- Modify: `README.md`

- [ ] **Step 1:** Workflow: on push to `main`, upload `web/` as the Pages artifact and deploy (official `actions/upload-pages-artifact` and `actions/deploy-pages`). In the static build the Live toggle is shown as disabled with the tooltip "Live mode runs locally".
- [ ] **Step 2:** `README.md`: what it is, run recorded (`python3 -m http.server -d web`), run live (`export ANTHROPIC_API_KEY=...; npm start`), how to re-record. `docs/demo-script.md`: a 3-minute talk track with the key client talking points (governance gate, test and security checks, cycle time).
- [ ] **Step 3:** Run `npm test`; expected all PASS.
- [ ] **Step 4:** Run `gh auth status` and confirm the active account is `mariotristan`. Then ask Mario to confirm creating the public or private repo `mariotristan/software-factory-demo`, and only after confirmation `gh repo create`, push, and enable Pages. Verify the live URL loads and replays.
- [ ] **Step 5:** Commit `docs: README, demo script, Pages deploy`.
