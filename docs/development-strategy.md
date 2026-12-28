# Development strategy for the open issues

Written 2026-12-24, when 20 issues were open and the UI epic was finished. It orders the remaining work by what depends on what, says which pieces can run in parallel, and gives each piece a short brief that a person or an agent can pick up.

**How to use this file.** Find the first row in the [progress table](#progress) that is not `done` and whose "needs" are all `done`, read its brief in [the work packages](#work-packages), and follow the [working rules](#working-rules). When you finish, update the progress table in the same pull request or commit.

Contents: [Progress](#progress) · [Working rules](#working-rules) · [Dependency map](#dependency-map) · [Waves](#waves) · [Work packages](#work-packages) · [Decisions](#decisions-to-make) · [Risks](#risks-and-how-to-handle-them) · [Issue clean-up](#issue-clean-up-done-2026-12-24)

---

## Progress

Status values: `todo`, `doing`, `done`, `blocked`. Update this table when you start and when you finish.

| # | Package | Issue | Needs | Size | Status |
|---|---|---|---|---|---|
| W0 | Live smoke test with a real key (human) | #1 (part) | none | S | todo |
| W0 | Split #27 into sub-issues, fix cross-links | #27, #54, #40, #42, #46, #52, #22, #51 | none | S | done (2026-12-24) |
| 1A | 27a: provider interface, Anthropic provider, config, usage and errors, contract tests | #70 | W0 | L | doing (branch `provider-interface-27a`; the live smoke test in W0 is still to do, before and after) |
| 1B | Audit trail hash chain and verify command | #44 | none | M | todo |
| 1C | Dependencies in the sandbox | #67 | none | M | todo |
| 1C | Write approved changes back (patch or branch) | #68 | #67 | M | todo |
| 2A | Ollama as the first provider | #54 | 27a | M | doing (branch `ollama-provider-54`) |
| 2A | Cost display for local models | #55 | 27a, #54 | S | todo |
| 2A | Local-only mode with a proving test | #56 | #54 | M | todo |
| 2A | File-block reply format for code agents | #52 | 27a, #54 | M | todo |
| 2B | 27b OpenAI-compatible provider | #71 | 27a | M | done (#78) |
| 2B | 27c Azure OpenAI provider | #72 | 27b | S | done (#79) |
| 2B | 27d GitHub Models provider | #73 | 27b | S | dropped: GitHub retired GitHub Models on 2026-07-30 (issue closed as not planned) |
| 2B | 27e Amazon Bedrock provider | #74 | 27a, decision D1 | M | doing (branch `bedrock-provider-27e`; D1 decided 2026-12-27: small tested SigV4 module) |
| 2C | Container isolation: design, then build | #6 | #67 | L | todo |
| 3A | Different providers for different agents | #40 | 27a, #54, 27b | L | todo |
| 3B | Budget gate (introduces typed gates) | #42 | #55 | M | todo |
| 3B | Policy as code | #45 | #42 | M | todo |
| 3B | Approver roles | #46 | #44, #45 | M | todo |
| 4A | Side-by-side bake-off | #43 | #40, decision D3 | M | todo |
| 4B | Event stream and webhooks | #50 | 3B | M | todo |
| 4C | Real deploy preview and rollback | #22 | #6, #68 | L | todo |
| 4C | Live failure injection and rollback drill | #51 | #67, #22 | M | todo |
| 5 | Benchmark with larger models and other hardware (human) | #57 | #52, #54 | S | todo |
| 5 | Re-record the default replay | #1 | 3A, 3B | S | todo |
| 5 | Agent lessons (design document first) | #35 | #45 | L | todo |
| 5 | External coding agents: design document only | #75 | #68, #6, decision D4 | M | todo |

The #27 sub-issues are #70 (27a), #71 (27b), #72 (27c), #73 (27d), #74 (27e) and #75 (27f). In this file "27a" and so on mean those issues.

Already done and relied on by this plan: #26 per-agent settings, #53 retry once on invalid JSON, #18 bring your own project, #65 settings redesign, #66 language switch (English and Spanish), #69 board view, #58 and #64 browser and visual tests, #39 local model review (`docs/local-models.md`).

---

## Working rules

These come from the repository and from what went wrong so far. Follow them on every package.

### Code and tests
- Plain HTML, CSS and JavaScript ES modules in `web/` (no build step); a Node server in `server/` (Node 22 or later); a sample app in `sample-app/`. No new runtime dependencies without a recorded decision.
- Write the failing test first, and keep `npm test` green. Unit tests use `node:test`; browser tests use Playwright (`e2e/`).
- The event schema drives the UI: `{at, type: stage|log|output|gate|metrics|usage|conflict|error|end, ...}`, plus `run` (the lane index) on batch events. Reducers are in `web/state.js`. Anything new in the schema must work with replay, the timeline scrubber and the board.
- All visible text goes through `web/i18n.js`, with the same keys in `web/i18n/en.json` and `web/i18n/es.json`. A test enforces the same key set, the same placeholders and that every `t('...')` key exists. Agent prompts, model output and recorded content stay English.
- Accessibility is part of done: keyboard use, labels, live announcements that cannot be overwritten (do not assert on the announcer line), axe scans in English and Spanish, no sideways page scroll at 320px.
- No secrets in files, the page, saved runs, logs or exports. Keys come from environment variables only. Never mention an employer or a client company in code, docs, commits or issues.
- Git identity is `mariotristan`. Commits end with the Co-Authored-By line used in `git log`.

### Running the browser tests
- Another process may already hold port 4173 and serve old code. Always run with a free port: `PW_PORT=4311 PW_CHANNEL=msedge npx playwright test --project=desktop --project=mobile`. Never stop a process you did not start.
- Firefox and WebKit run in CI. Run a new spec in them locally as well (`--project=firefox --project=webkit`).
- Do not assert on which waiting item is first in the queue, or on text a later message can replace. Wait for the settled state with an auto-retrying `expect`.
- Under load, repeat a new test (`--repeat-each=10 --workers=8`) before trusting it.

### Visual baselines
- Screenshot baselines (`e2e/__screenshots__/*-linux.png`) are made on Linux CI, never locally. The visual spec skips on a machine with no baselines for its platform.
- If a change alters a screen, the baselines must be regenerated before the change reaches `main`, because the deploy now waits for the browser tests. The safe order: push a branch, run the **Update visual baselines** workflow on that branch (`gh workflow run visual-baselines.yml --ref <branch>`), look at the new images, then merge to `main`.
- Check that only the expected baselines changed. A change to existing screens you did not mean to touch is a bug.

### Merging and releasing
- Work on a branch, one package per branch. Merge to `main` with a merge commit (`--no-ff`).
- Before merging an agent's branch, verify its report: check that the files and tests it names exist, and compare the unit test count before and after. A report once named a test file that was never committed.
- Pushing to `main` runs the full pipeline and takes about 14 minutes, because the deploy needs the unit tests and the e2e tests in four browser projects. Batch pushes.
- `gh run watch` can return at once in some environments. Poll with `gh run view <id>` and `sleep` instead.
- Close an issue only when its "done when" list is true. If part is deferred, say so in a comment.
- Delete merged branches and agent worktrees afterwards (check a worktree is clean first).

### Parallel work
Run at most three streams at once, and give each stream its own files. The files that collect conflicts are `server/pipeline.js`, `web/settings.js`, `web/app.js`, `web/i18n/en.json`, `web/i18n/es.json`, `web/styles.css` and `README.md`. Where two streams must both touch one, merge the smaller one first and rebase the other.

---

## Dependency map

```
PROVIDERS                                   GOVERNANCE (typed gates)            DELIVERY (sandbox.js)
27a core: interface + Anthropic             #44 audit hash chain (standalone)   #67 deps in sandbox
  |- #54 Ollama (global provider)           #42 budget gate (first new gate)      '- #68 write back
  |    |- #55 local cost display              '- #45 policy as code                    '- #6 container isolation
  |    |- #56 local-only mode                      '- #46 approver roles                    '- #22 real preview
  |    '- #52 file-block replies                        (needs #44 too)                         '- #51 live inject
  |- 27b-27e hosted providers
  '- #40 per-agent providers --> #43 bake-off
LATE: #50 events and webhooks, #1 re-record, #35 lessons, #57 benchmark, 27f coding-agent design
```

The longest chains are 27a, then #54, then #56, and 27a, then #40, then #43. A delay in 27a delays most of the backlog.

Why the order is what it is:

| Rule | Reason |
|---|---|
| 27a first and alone in its files | It changes `server/llm.js`, `server/agents.js`, `server/config.js`, `/api/status` and the usage events. Anything else touching these would conflict. |
| #54 uses a single global provider, not per-agent choice | #54 and #40 each said they needed the other. 27a already gives a global `provider: {type}` setting, which is enough for Ollama. #40 then adds the per-agent choice. |
| #55 before #42 | The budget gate must know a local call has no price, so it counts only hosted spend. |
| #44 before #46 | Role labels are then chained into the audit trail from the start. |
| #42 introduces typed gates | #42, #45 and #46 all add kinds of gate. One shared idea of a gate kind (approval, budget, policy, security) avoids three versions of it. |
| #67 before #6 | A container has to mount the dependency folder and pass the allowed environment variables. |
| #6 and #68 before #22 | Serving generated code on a port is riskier than running its tests, so isolation comes first. #68 also settles the "ship targets" (patch, branch, pull request, preview) that #22 adds to. |
| #52 after 27a and #54 | "Chosen per provider" needs a provider capability, and Ollama is the main user. |
| #1 near the end | A real recording captures the event schema and the provider and model metadata. Recording earlier means recording twice. |
| #35 last | It stores text from earlier runs, so it needs the policy rules (#45) and a privacy design. |

---

## Waves

| Wave | Stream A: providers | Stream B: governance | Stream C: delivery |
|---|---|---|---|
| 0 | Live smoke test, split #27, decisions D1 to D4 | | |
| 1 | 27a core (alone in the provider files) | #44 audit chain | #67, then #68 |
| 2 | #54, then #55, #56, #52; in parallel 27b, 27c, 27d, 27e | | #6 design, then build |
| 3 | #40 | #42, then #45, then #46 | |
| 4 | #43 | #50 | #22, then #51 |
| 5 | #57 (human), 27f design | #35 design | #1 re-record |

Aim for at most three streams at once. A wave does not have to finish before the next starts; a package can start as soon as its "needs" are done.

---

## Work packages

Each brief says what to build, where it lives, what it needs, how to know it is done and what to watch for. The issue is the source of truth for the acceptance criteria; this adds the sequencing and the repository facts.

### W0. Preparation (a person)

1. **Live smoke test.** With `ANTHROPIC_API_KEY` set in the shell (never in a file), start the server and run the three-request batch in live mode, then the conflict scenario. Note whether it ends deployed, how long it takes and the cost. This is the baseline for judging whether the 27a refactor broke anything. It also covers the "unverified" note in #1.
2. **Split #27** (done 2026-12-24: #70 to #75) into sub-issues: 27a core, 27b OpenAI-compatible, 27c Azure OpenAI, 27d GitHub Models, 27e Bedrock, 27f external coding agents (design document only). Link each to #27, and note in #27 that the JSON retry (#53) and per-agent settings (#26) are already done.
3. **Fix the cross-links** (done 2026-12-24, as a "Planning update" section at the end of each issue). #54 should say it needs 27a only, and that per-agent choice comes with #40. #42 should say it needs #55. #46 should say it needs #44 and #45.
4. **Settle the decisions** in [Decisions to make](#decisions-to-make).

### 1A. 27a: the provider interface (issue #27, level 1)

**Build.** A provider contract `complete(system, user, {signal, onUsage, model, maxTokens, temperature})` returning text, in `server/providers/` with `anthropic.js` (today's behaviour, moved out of `server/llm.js`) and `index.js` exporting `createProvider(config, env)`. Choose the provider in `factory.config.json` (`provider: {type, ...}`), validated at start-up in the style of `server/config.js`, with a message that names a missing environment variable. Report the active provider and model on `/api/status` (never credentials). Add the provider to the usage events. Normalise errors to one `Model API error (HTTP n)` style message that never contains a key or a response body. Add a provider capability object (for example `{ replyFormat: 'json' | 'blocks', jsonMode: bool, local: bool }`) that #52, #55 and #56 will use.

**Where.** `server/llm.js`, `server/agents.js` (`callOpts`), `server/pipeline.js` (the usage wrapper), `server/config.js`, `server/server.js` (`/api/status`), `web/metrics.js` (`PRICES`, `costOf`: show "price unknown" for a model with no price). Recordings made live carry `provider` and `model` in their metadata.

**Needs.** W0 done (baseline measured).

**Done when.** Default configuration uses Anthropic and every existing test passes unchanged; a contract test suite that any provider must pass (run against a fake HTTP server, no real network); config validation tests; a test that no error or log line contains the key; README table of providers and environment variables.

**Watch for.** Do not change prompts (the prompt snapshot test must still pass). Keep the project free of runtime dependencies. The secret scan on saved runs must keep passing. Run alone: nothing else should touch these files meanwhile.

### 1B. #44: tamper-evident audit trail

**Build.** Each audit entry carries the hash of the previous one; the export includes the final hash; `npm run verify-audit <file>` reports ok, or the first entry that was changed, added or removed. Optional signing with a key from an environment variable. Use Node's built-in `crypto`.

**Where.** `web/audit.js`, `web/export.js`, a new script under `scripts/`, `package.json`.

**Needs.** Nothing. **Done when.** Tests cover edited, removed, reordered and truncated entries; the README says what this proves and what it does not (it is not a legal record).

**Watch for.** Keep the chain generic over entry types, so entries added later by #42, #45 and #46 are chained without changes.

### 1C. #67 then #68: real projects

**#67 build.** An operator option naming a dependency folder (`node_modules`, `.venv`) that is linked read-only or copied into the sandbox, and a short list of extra environment variable names to pass through. Run the tests once on the untouched copy at start-up and say clearly if the baseline already fails.

**#68 build.** After approval, offer a patch file (git diff format) or a new git branch in the project folder. Never touch the working tree or the current branch, never commit to the main branch, and ask before writing.

**Where.** `server/sandbox.js`, `server/project.js`, `server/config.js`, `server/server.js`; tests in `server/test/sandbox-project.test.js` and `own-project.test.js`.

**Needs.** #18 (done). #68 after #67, to avoid conflicts in the same files.

**Done when.** As in the issues. In particular: secrets are never passed (test), a patch applies cleanly with `git apply` to the original folder (test), and the branch option leaves the current branch and uncommitted work untouched (test).

**Watch for.** `server/config.js` is also edited by 27a. Merge whichever finishes first and rebase the other.

### 2A. Local models: #54, #55, #56, #52

Do these in order. Read `docs/local-models.md` first; it holds the findings and the prototype client (`server/bench/ollama.js`).

- **#54 Ollama.** A provider using the native `/api/chat`. `OLLAMA_HOST` from the environment, loopback only, plain http, never taken from the page. Free-text model name per agent (validated), list installed models from `GET /api/tags`, plain messages for not running, model not pulled, too slow and out of memory, JSON mode for agents whose prompt demands JSON, `num_ctx` set explicitly. Tests with a fake server, including five bad addresses. Uses the single global provider from 27a.
- **#55 cost.** Usage events carry the provider; `costOf` returns nothing for a local one; Results, the audit trail and exports say "local, no per-token cost" and never `$0.00`; a mixed run adds up only hosted calls. Tests for all-local, all-hosted and mixed.
- **#56 local-only mode.** A start-up option or setting that ignores `ANTHROPIC_API_KEY`, turns pull request output off and refuses hosted providers, plus a test that runs a full pipeline with a fake fetch and fails on any non-loopback URL. No silent fallback to a hosted provider. Word the claim in the page only as far as the test proves it.
- **#52 file blocks.** A parser for `=== FILE: path ===` … `=== END FILE ===` with the same path safety checks (under `src/` or `test/`), chosen by the provider capability `replyFormat`, so hosted behaviour and the prompt snapshot do not change by default. A firmer instruction to use `node:test`. Tests for backslashes, backticks and the end marker inside code. Re-run `server/bench/blocks.mjs` and update the table in the review (needs a local machine with Ollama).

**Where.** `server/providers/ollama.js`, `server/agents.js` (reply parsing), `server/prompts.js`, `web/metrics.js`, `web/audit.js`, `web/export.js`, `server/github.js` (for #56).

**Needs.** 27a for all four; #54 before the other three.

**Watch for.** The retry-once logic from #53 (`askJson` in `server/agents.js`) must work for both reply formats.

### 2B. Hosted providers: 27b to 27e

Build in this order, each as one file in `server/providers/` that must pass the shared contract suite:

1. **27b OpenAI-compatible** (base URL plus key; also covers gateways and many local servers).
2. **27c Azure OpenAI** (deployment name, endpoint, API version; key or token from the environment). Same wire shape as 27b, so it is a thin layer.
3. **27d GitHub Models** (dropped: GitHub retired the service on 2026-07-30, so no provider can work; #73 is closed as not planned). The README says plainly that Copilot is not a general model API and that no unofficial endpoint is used.
4. **27e Amazon Bedrock** (Converse API, region and model id configurable, AWS credentials from the standard environment). Request signing is the hard part: see decision D1.

**Needs.** 27a. 27c and 27d need 27b. 27e is independent of them.

**Done when.** Per provider: the right URL, headers and body, usage reported, abort honoured, HTTP errors mapped to the common message, and a config validation test. README gets a table of providers, required environment variables and an example `factory.config.json` for each, and manual smoke-test instructions.

### 2C. #6: container isolation

**Do first.** A short design document in `docs/superpowers/specs/` covering the runtime (Docker, Podman or a lighter option), how the project copy and the dependency folder (#67) are mounted, how the allowed environment variables are passed, network off for tests, resource and time limits, cleanup on cancel, and the fallback when no container runtime exists. **Build** only if the design is clean, and keep the current sandbox as the default so the demo still runs anywhere.

**Needs.** #67. **Done when.** Tests still pass in both sandbox modes; the README states plainly what is and is not isolated.

### 3A. #40: different providers for different agents

**Build.** A `provider` per agent in Settings, next to the model, with the model list depending on the provider. The server keeps one client per provider and chooses per call. Results and Audit show the provider and model per step, with cost per provider and model. A provider without credentials is greyed out with the reason, and a run cannot start with an agent set to it. A failing provider call stops the run with a message naming the agent and the provider; no silent fallback. `/api/status` reports which providers are ready.

**Where.** `web/settings.js`, `web/settings-view.js`, `web/settings-ui.js` (the redesigned settings), `server/config.js`, `server/providers/index.js`, `web/audit.js`, `web/summary.js`, `web/metrics.js`.

**Needs.** 27a, #54, 27b (so at least two real providers exist to mix). **Done when.** A test with three mocked providers in one pipeline completes and records provider and model per step; the prompt snapshot test still passes; the secret scan covers each provider's key format. Add the new strings in English and Spanish.

**Watch for.** The review found small local models handle the reviewer, comparer, intake and planner but fail at the coder and fixer. The useful default example is local for the light agents and hosted for the coder.

### 3B. Governance: #42, then #45, then #46

Do these in order in one stream, because they share the gate and policy code.

- **#42 budget gate.** A cap per request and per run (empty means none). Crossing it raises a gate event with the spend so far and an estimate of what is left; the person can continue, raise the cap for this run or stop the item. Results and Audit record it. Prices stay marked as illustrative. **This package introduces typed gates**: add a `kind` to the gate event (for example `approval`, `budget`, `policy`) and teach `web/state.js`, the board, the status badges, the approval queue and the audit trail to handle a kind generically, so #45 and #46 add a value, not a new mechanism.
- **#45 policy as code.** A rules file with a small set of built-in checks and a clear error for an unknown rule. Checks run after the tester and before the gate and report which rule failed and where; a violation goes back to the coder (within `maxFixes`) or blocks the gate. Rules show in the rules panel, Settings and the audit trail. Keep rules deterministic: the model explains, it does not decide.
- **#46 approver roles.** Roles and which gate or risk level each approves, chosen when the page opens; the queue shows only what that role can act on; the server refuses an approval from the wrong role; the audit records the role label. No real sign-in: the page says roles are a demo device.

**Where.** `server/pipeline.js`, `server/server.js` (`/api/approve`), `web/settings.js`, `web/state.js`, `web/status.js`, `web/board.js`, `web/audit.js`, `web/policy.js`.

**Needs.** #42 needs #55. #45 needs #42. #46 needs #44 and #45.

**Watch for.** `server/pipeline.js` and `web/settings.js` are conflict hot spots; do not run another stream on them in the same wave.

### 4A. #43: side-by-side bake-off

**Build.** Pick two named setups, run the same request in two parallel lanes each with its own settings, and compare on the existing metrics plus a diff of the code. Only one can be approved. Works in recorded mode with clearly labelled data. Builds on `web/whatif.js`.

**Needs.** #40, and decision D3 (check the server supports per-lane settings).

### 4B. #50: events and webhooks

**Build.** `GET /api/events` streams the event schema as server-sent events, on loopback only by default. Webhook URLs per event type come from the environment, never from files. Messages are short and contain no code, keys or personal data. A failed webhook never stops a run and shows as a warning. Tests with a local fake receiver.

**Needs.** The governance stream (3B), so the "waiting for approval" messages cover every gate kind.

### 4C. #22 then #51: real deploy and live drills

- **#22 real preview.** After approval, copy the passing project into `.tmp/previews/<run>-<lane>/` and serve it (or a static preview page) on a local port; show a link in the Deployer panel; a Roll back button removes the preview and marks the lane `rolled-back` (a new outcome, counted separately). Recorded mode stays simulated and the UI labels simulated against real. No path may escape the previews folder (tests); disconnecting cleans up previews. Serve the preview from inside the container (#6) when one is available.
- **#51 live drills.** An `inject` allow-list (tests, security, reject) on `/api/run` and `/api/batch`, applied to the first item once; refused unless the page is in presenter mode or the server has an explicit option; injected steps labelled everywhere. A real rollback item built from the shipped change. Tests with a fake model.

**Needs.** #22 needs #6 and #68. #51 needs #67 and should follow #22 so the two rollback ideas (remove a preview, revert through the pipeline) stay distinct and are named differently in the UI.

### 5. Late and human-led work

- **#57 benchmark.** Run `server/bench/*` with a model of 30B or more, on a non-Apple machine, with at least 10 coder and fixer cases measured by pass rate, with `OLLAMA_NUM_PARALLEL` items in parallel, and re-check the clarifier prompt. Update `docs/local-models.md`. Needs #52 and #54.
- **#1 re-record.** With a real key, run `node scripts/record.js` until a run ends deployed and reads well, point the first entry of `web/recordings/batch.json` at it, run `npm test` and `npm run test:e2e`, and regenerate any affected baselines on a branch. Do this once, after the event schema and provider metadata have settled (after 3A and 3B).
- **#35 lessons.** Design document first: what is stored, where (a local, reviewable, deletable file), how sensitive text is kept out (reuse the secret scan and the policy rules), how lessons reach the planner and coder prompts without breaking the prompt snapshot, and how the page shows which lessons an item used. Build only after review.
- **27f coding agents.** Design document only, in `docs/superpowers/specs/`: how an external agent is started, how its changes come back as `{path, content}` files, how it is cancelled and what it may touch. Needs #68 and #6. Decide go or no-go after reading it (D4).

---

## Decisions to make

| ID | Decision | Recommendation | Blocks |
|---|---|---|---|
| D1 | Bedrock request signing: a small tested SigV4 module, or the AWS SDK loaded only for that provider | **Decided 2026-12-27: the small tested SigV4 module** (`server/providers/sigv4.js`, checked against AWS's test suite), credentials from the standard AWS environment variables, plus an optional Bedrock API key. No runtime dependency added. Originally: decide when 27e starts. A tested module keeps the project dependency-free; the SDK is less code to maintain. Record the choice in the issue. | 27e |
| D2 | Copilot scope | (GitHub Models, the supported path, was retired on 2026-07-30.) Say plainly in the README that Copilot itself is not a general model API. Use no unofficial endpoints. | 27d |
| D3 | Does the server support separate settings per lane today? #43 assumes it. | Check `server/server.js` and `server/pipeline.js` before sizing #43. If not, add it as a small package before #43. | #43 |
| D4 | External coding agents: build or not | Write the design document (27f) and decide afterwards. | 27f |

---

## Risks and how to handle them

| Risk | How to handle it |
|---|---|
| The provider refactor breaks live mode in a way no test shows. | Do the live smoke test (W0) before and after 27a, and compare. |
| Merge conflicts in the shared files. | One stream per hot file per wave; merge the smaller change first. |
| An agent's report is wrong or incomplete. | Verify every branch: the files exist, the tests exist, the unit test count changed as expected, then run the full suite on the merged result. |
| The deploy gate makes each push slow (about 14 minutes). | Batch pushes; use branches for baseline work; do not push half-finished work to `main`. |
| A layout change fails the visual tests on `main`. | Regenerate baselines on a branch first (see the working rules). Look at the images. |
| Flaky browser tests hide real failures behind the retry. | Treat a flaky test as a bug: find the race, wait for the settled state, repeat it under load. |
| Providers differ in how well they follow the JSON format. | Keep the one-retry logic, add the file-block format (#52) for weaker models, and note the behaviour in the README. |
| Data residency and logging differ per provider. | The README tells presenters to check theirs before typing client data into live mode. |
| Stored lessons (#35) leak sensitive text. | Design review before building; reuse the secret scan; keep the file local, reviewable and deletable. |

---

## Issue clean-up (done 2026-12-24)

These edits were made to the issues (appended as a "Planning update" section; the original text is unchanged), so the written dependencies match this plan:

- #27: split into #70 to #75 (27a to 27f); remove the JSON retry from its scope (done in #53); say per-agent settings (#26) already exist, so "model" becomes "provider plus model".
- #54: replace "depends on #40" with "uses the single global provider from 27a; per-agent choice comes with #40".
- #40: keep "depends on #27", and add that it needs #54 and 27b for a real mixed pipeline.
- #42: add "needs #55", and "introduces typed gates (a `kind` on the gate event) that #45 and #46 reuse".
- #46: add "needs #44 and #45".
- #52: add "needs the provider capability `replyFormat` from 27a".
- #22: add "needs #6 and #68".
- #51: add "follows #22; name the two rollback ideas differently".
