# Software factory demo

A short, interactive demo of an AI-agent software factory: plain-English requests go in, and teams of agents plan each one, write the code, run the tests, review it for security problems, and—once a person approves—deploy it to staging. Several requests move through the factory at the same time.

[Read how the factory works and how this demo is built](web/how-we-build.html).

It runs in two modes from the same screen:

- **Recorded** (default): replays a captured run. It works offline, needs no keys, and can't fail mid-demo. This is the mode published on GitHub Pages.
- **Live**: real Claude-powered agents work on a small sample orders API, and the tests really run. It runs locally and needs an API key.

The page is animated for learning: a request token travels between stages, agent output types out, test results tick in as squares, and each stage has a plain-language caption (what is happening and why it matters). The sample recording includes a failing test that the coding agent reads and fixes. In Live mode the same loop runs for real: if the tests fail, the coder gets the failure output and tries again, up to two times, before the run stops. Review is a loop too: a **medium** security finding goes back to the coder once, then the tests and the review run again. A **high** finding stops the run at once, and low findings are only shown. If a medium finding survives its one fix, it stays visible and the run continues to your approval. If the coder, fixer, merger, reviewer or ticket-intake agent answers with something that is not the JSON it was asked for (or with the wrong shape), the same agent is asked once more with the problem appended before the run stops with "returned invalid JSON". The retry shows in the item's log as "... Asking once more." and both calls count toward token usage and the cost estimate. A good first reply makes no extra call, and the advisory agents (comparer, clarifier) are never retried. Use the **Animations** switch to turn the motion off. It starts off automatically if your system asks for reduced motion.

## Meet the team

Each stage has its own character: Request, Planner, Coder, Tester, Security and Deployer. Before you run anything, the page shows all six with a one-line role each. Click one to hear what it does, in its own words. During a run the characters show what is happening: idle ones are muted, working ones bob, finished ones get a check mark, and a failed one shakes with a red ring. Clicking an agent in a work item opens its result (log, diff, test results) inside that item, under its timeline, with a Close button; the **Meet the team** panel at the top only introduces the agents. The characters come from one sprite sheet, `web/assets/ai-agent-sprites.webp`, cropped with CSS (about 47 KB, sized for avatars up to about 100px at 2x density). They respect the **Animations** switch too.

## Sounds and notifications

Short synthesized tones (no audio files) mark the moments that matter: a stage finishing, a failing test, an item waiting for approval, and an item shipping or stopping. The **Sounds** switch is on by default and your choice is remembered. Parallel lanes are rate-limited so they do not pile up. The **Notifications** switch asks the browser for permission, sends a test notification right away so you can see it works, and then shows a desktop notification when an item needs your approval or finishes while this tab is in the background. Either way, the tab title shows `(N) Waiting for you` while items need a decision. There is a **Volume** slider, and the **M** key mutes or unmutes (it does nothing while you type in a box). Sounds start off if your system asks for reduced motion. Notifications are throttled: the first goes out at once, and anything in the next five seconds is grouped, so three items waiting at the gate become one "3 items need your approval". The mapping from events to cues lives in `web/alerts.js` and is tested.

**If you get no notification:** switch **Notifications** on and look for the test notification. If none appears, check that the site is allowed in your browser's site settings (the icon left of the address bar), and that your operating system allows notifications for the browser (macOS: System Settings, Notifications; Windows: Settings, System, Notifications). Notifications only fire when you are in another tab or window.

## Conflicting requests

When two work items change the same part of the code, only one can ship. Pick **Two requests that conflict** in the Scenario list (Recorded mode): "Free shipping over $100" and "Flat $10 shipping" both rewrite how an order's shipping is set. Both lanes pass their tests and reach the approval gate. Then a **Two changes conflict** card appears with each side's change next to the other. Approve is disabled for both items until you choose **Keep this one** on one of them. The other item is stopped before deploy. You can also choose **Ask an agent to merge both**. A merging agent combines the two requests into one change, the merged code has to pass both items' tests (with the normal fix loop if it does not), and then the first item carries the merged change to your approval while the second ends as **merged**. In the recorded scenario this is scripted; live it is a real model call. If the merge cannot be made to pass, the conflict reopens and you can still keep one side. A third item, order cancellation, touches different code and ships on its own.

Live mode does the same on its own. When two items wait at the gate, the server compares what each one changed against the original file. Edits to different lines of a file merge cleanly. Overlapping edits, or two different versions of a new file, count as a conflict. `POST /api/resolve {runs:[a,b], keep:a}` keeps one and rejects the other (`keep: "merge"` starts the agent merge), and `POST /api/approve` returns 409 for a blocked item. It also compares each item with work you already approved earlier in the same run. If a later item clashes with something that already shipped, you cannot keep a side (shipped is shipped): you can have an agent rebuild the change on top of the shipped one (`keep: "rebase"`) or reject it, and approval is blocked until you do. Items that start after another one shipped (when `maxParallel` makes them wait for a slot) begin from the shipped code: the planner reads it, the tests run with it, and the diff shows only that item's own change, so they cannot clash with it. Merging is limited to two items at a time and rewrites whole files.

### Early overlap warning

Right after planning, before anyone writes code, a comparing agent reads the plans of every pair of items. If two plans would change the same behavior, both lanes show a "Heads up" note, and screen readers hear it. It is advice only: it never blocks an approval, and if the comparing agent fails or answers badly, the run goes on without a warning. The recorded "conflicting requests" scenario shows it, and saved runs keep it. It does not yet make an item wait for the other one (see issue #11's follow-ups).

### Stop and Hold one item

Each work item has its own **Stop** button (and, in live mode, **Hold**). Stop aborts that item's model calls and test process, frees its place in the approval queue, and ends it as stopped; the other items carry on. Hold pauses an item before its next stage until you press Resume. The buttons are named after the item ("Stop: Free shipping") and work from the keyboard. In recorded mode only Stop is offered, and it drops the item the way Reject does. The server side is `POST /api/lane` with `{run, action}` where action is `stop`, `hold` or `resume`.

### Presenter mode

Open the page with `?present=1` (for example `index.html?present=1`) to get a slim bar at the top of the page with the step title, one or two talking points, Back and Next buttons (the left and right arrow keys work too), and a Notes view you can print. Each step highlights one part of the page and can pick a scenario, set the speed or press Run. The steps live in `web/presenter/steps.json`, so you can edit them without touching code: `title`, `points` (1 or 2), `target` (an element id on the page), and optionally `scenario`, `speed` and `run`. A test checks that every target exists in `index.html`. The bar sticks to the top, never covers the approval buttons, and the highlight only pulses when Animations are on.

### Hands-free tour (trade-show screens)

In presenter mode, press **Play tour** (or open `?present=1&auto=1`) and the page walks through the steps by itself. Each step stays up for its `seconds` in `web/presenter/steps.json` (3 to 120, default 12). A step with `"approve": true` approves whatever is waiting when its time is up, and at the end the page resets and starts again. Touching the page pauses the tour; Play tour resumes it.

### The factory's rules

The rules live in an optional `factory.config.json` next to `package.json` (copy `factory.config.example.json`). The server checks it at startup and refuses to start, with a clear message, if a setting is wrong. Without the file you get today's behavior.

| Setting | Values | Meaning |
|---|---|---|
| `maxFixes` | 0 to 5 | How many times the coder may fix failing tests before the item stops. |
| `securityBlocksOn` | `"high"` or `"medium"` | `high`: a serious finding stops the item and a medium one goes back to the coder once. `medium`: any medium finding stops it. |
| `approvals` | `1`, `2` or `"auto"` | One approval, two separate approvals, or automatic when the checks pass with no findings (items that clash with other work still wait for a person). |
| `maxParallel` | 1 to 4 | How many items work at once; the others wait for a free slot. |
| `budgetPerRequest`, `budgetPerRun` | an amount in US dollars above 0, or `null` (the default) for no cap | A spending cap for one item and for the whole run. Before a model call that would take the spend past a cap, the item pauses at a **budget gate** showing the spend so far and an estimate of what is left. You can continue (no further question about that cap for the item), raise the cap for this run (`POST /api/approve {approved: true, raiseCap: 1.5}`), or stop the item. Prices are illustrative, and local-model calls count as free. Results, the audit trail and the scrubber record the pause and what was decided. |

Gates are typed: a gate event carries a `kind` (`approval` for the deploy gate, `budget` for a spending pause, `policy` for a broken policy rule). A new kind is one entry in `web/gates.js` plus its texts in `web/i18n/*.json`; the lane status, board, queue, audit trail, scrubber, narrator and alerts read the kind from there.

### Policy as code

Your own standards go in an optional `factory.rules.json` next to `package.json` (copy `factory.rules.example.json`; it is git-ignored). The server checks it at startup and refuses to start, naming the rule, if it is wrong: an unknown check, a repeated id, a bad option, a file over 100 KB or more than 30 rules. Without the file there are no rules and nothing changes. The rules are read once, so restart the server after editing them. Settings and "The rules this factory follows" list them; the audit trail records every check and every decision.

```json
{ "rules": [
  { "id": "no-network", "check": "noNetwork", "onViolation": "fix" },
  { "id": "tests-needed", "check": "testsRequired", "onViolation": "fix" },
  { "id": "keep-out", "check": "forbiddenPaths", "paths": ["**/.env*", "config/*.json"], "onViolation": "block" }
] }
```

| Check | Options | Fails when |
|---|---|---|
| `noNetwork` | none | a line the agents added calls `fetch(`, `XMLHttpRequest`, `WebSocket`, or loads `http`, `https`, `http2`, `net`, `tls`, `dgram` or a known HTTP client library (JavaScript and TypeScript files). |
| `testsRequired` | none | a new function has no changed test file that mentions its name, or code changed and no test file did. |
| `forbiddenPaths` | `paths`: 1 to 20 globs | a changed file matches one. `*` and `?` stay inside a folder, `**` spans folders, a name with no `/` matches at any depth. |
| `forbiddenText` | `text`: 1 to 20 plain strings | a line the agents added contains one (plain text, never a pattern). |
| `maxChangedFiles` | `max`: 1 to 200 | more files changed than `max`. |

Every rule has an `id` (lowercase letters, digits and dashes), a `check`, an optional `description`, and `onViolation`: `"fix"` (the default) or `"block"`. The checks run after the tester passes and before the security review and the gate, over the files the item changed, and report the rule, the file and the line. They are deterministic: the same files always give the same answer, and a model never decides. The rules file is treated as untrusted input: there are no regular expressions or code in it, every size is bounded, and the checks only read files the agents already wrote inside the allowed paths.

- `fix`: the violation goes back to the coder as a fix attempt, counted with the test fix attempts against `maxFixes`; the tests, the rules and the review then run again. A `fix` rule still broken when the attempts run out escalates to a policy pause.
- `block`: the item stops at a **policy pause** (a gate of kind `policy`) without asking the coder. It lists the rule, file and line. **Override** lets it go on to the review and the usual approval gate, and **Stop** ends the item as rejected. Either choice is recorded in the audit trail; the `A` shortcut never answers it, and the `auto` approvals setting does not skip it.

The check is a `policy` event (`status` `passed` or `violated`, the number of rules, and the violations); recordings made before it existed replay unchanged. Limits: the rules apply to the items the pipeline builds, not to the merge of two conflicting items, and the checks read text, so they are a guard rail and not a proof (a call built from pieces of text will not be seen by `noNetwork`).

The page explains the active rules in "The rules this factory follows" (recorded runs show the defaults). Not configurable yet: the list of stages itself. Adding or removing a stage also needs an avatar, a caption and test hooks, so it is a follow-up on issue #17.

### Six tabs: Intro, Set up, Run, Results, Audit trail and Settings

The page opens on **Intro**: what a software factory is, with links to learn more, and six ideas to look for (one agent one job, parallel lanes, self-correction, a person decides, conflicts, rules). **Set up** holds the factory's rules, Meet the team and the requests. **Run** holds the work items and the approval queue. **Results** holds what shipped, the delivery numbers, a comparison of rule sets, cost per item and the Save this run and Copy replay link buttons. **Audit trail** lists every action, item by item. **Settings** is where you configure the factory (below). Pressing **Run pipeline** switches to Run by itself, a **See the results** button appears on Run when every item has finished, and **Reset** goes back to Set up. While you are on another tab, the Run tab shows a badge with how many items wait for your approval. The tabs work with the keyboard (left and right arrows, Home and End), error messages show above all of them, and presenter steps switch to the right tab on their own.

## Four small additions for demos

- **Clarifier (off by default).** Switch on the clarifier agent in Settings and a vague request pauses for one or two short questions before planning. In live mode the planner reads your answers; skipping carries on with the original request. Try the recorded example: scenario "One vague request that asks a question". In a recording the plan is already written, so the answer goes into the audit trail only.
- **Break the next run (presenter mode).** In `?present=1`, the bar has a "Break the next run" list: a test the agent cannot fix, a serious security finding, or a deploy that gets rejected. It hits the first item of the next recorded run, once. A tour step can arm one with `"inject": "tests"`, `"security"` or `"reject"`. Live runs are not supported yet and say so.
- **Rollback drill.** A shipped item shows "Something broke: roll back" (recorded runs). It adds a revert item built from the shipped change turned inside out, which runs through the same checks and waits for your approval. Results shows the time to restore, and the audit trail links the revert to the item it undoes. The deploy is simulated.
- **Narrator.** Tick "Narrator" in the header for one plain sentence per moment that matters, written in `web/web/i18n/en.json (keys `narrator.*`)` so you can edit or translate it. "Read aloud" uses your browser's speech. Both are off by default and remembered. The strip is not a live region, so screen readers are not told twice.

## Settings: configure each agent

The **Settings** tab edits the factory's rules (fix attempts, security strictness, approvals, items at once) and, for each of the agents (planner, coder, fixer, security fixer, merger, comparer, security reviewer and intake):

- **Model**, from a short list (`MODELS` in `web/settings.js`, with illustrative prices you should replace with your own rates). Cost on Results uses the price of the model each call used.
- **Extra instructions**, up to 2000 characters, added after the built-in prompt. The built-in prompt states the reply format the pipeline parses, and the format is restated after your text, so extra instructions cannot break it.
- **Longest reply** in tokens (256 to 8192).
- **Run this agent**, for the two optional agents only: switch off the comparer (no early overlap warning) or the security reviewer (that step is skipped, and the page says so). Required agents cannot be switched off.

Settings sit in titled sections (Factory rules, Pull requests, one per agent). **Find a setting** filters them as you type (names, help text, section titles; Escape clears it) and a status line says how many match. Every changed field is marked "Changed from default" and has a **Reset** button that puts just that setting back (focus stays on the field). At the top, a line says how many settings differ and a list shows each one with its value and its default, with a Show button that jumps to the field. The logic (what differs, what a search matches) is in `web/settings-view.js`, with the visible strings in its `STRINGS` object. Save, Discard changes and Reset to defaults work as they say; the saved format and the API are unchanged. The unit tests are in `web/test/settings-view.test.js`. Errors appear next to the field, are announced to screen readers and move focus to the first one; Save is never disabled. You can download the settings as `factory.config.json` and load one from a file (it is checked, and applied to the form only until you press Save). The Meet the team cards and the rules panel show each agent's model and whether it has extra instructions.

Saving writes `factory.config.json` (git-ignored; see `factory.config.example.json`) in one step, through a temporary file, and applies to the next run. A run already going keeps its settings, so saving is refused while one is in progress. On the recorded demo there is no server, so the tab is read-only and shows the defaults. The same checks run in the page and on the server (`web/settings.js`).

How it is kept safe: the server only accepts a change from this machine (loopback address and a local `Host` header), only from this page (the `Origin` must be the server itself, which stops other websites and DNS rebinding), only as JSON, and refuses text that looks like an API key or a home-folder path. The API key never goes through the page: it stays in `ANTHROPIC_API_KEY` in your shell. `GET /api/settings` and `PUT /api/settings` are the API.

## Local models

Can the factory run on a local model such as Ollama? The review in `docs/local-models.md` measured four small models: they handle the light agents (reviewer, comparer, intake, planner) but not the coder or fixer yet, so the recommendation is a hybrid once providers can be chosen per agent. The measuring scripts are in `server/bench/` and are not part of the running server.

## Pull request output (optional)

By default the deployer's last step is simulated. In Live mode you can switch on **Pull requests** in Settings (or `pullRequest` in `factory.config.json`) and, after a person approves an item, the deployer opens a real pull request on a sandbox repository instead:

1. It creates a branch (`factory/<short-name>-<id>`) from the base branch.
2. It commits the files the item changed (only under `src/` and `test/`).
3. It opens a pull request with the request, the plan, the files, the test result and the security findings, and adds a comment with the review results.

It **never merges**: there is no merge code, no auto-merge and no delete. A person reviews the pull request on GitHub and merges or closes it. The item's card on Results links to it.

Setup:

- Make a **throwaway repository** that holds a copy of `sample-app/` (so `src/orders.js` and `test/` exist at its root). Everything the factory commits goes there, so do not point it at a repository you care about.
- Create a fine-grained GitHub token limited to that one repository, with **Contents: read and write** and **Pull requests: read and write**.
- Export it in the shell that starts the server: `export FACTORY_GITHUB_TOKEN=...`. It is read only from the environment. The page and the settings file never take a token, and saving a run or the audit trail is refused if it contains one.
- In Settings, turn on Pull requests and enter `owner/name` and the base branch. With pull requests on and no token, runs are refused up front with a clear message.

The Audit trail shows the deployer's result, and the rules panel says where pull requests go. Requests to GitHub send a generic user agent and nothing about you.

## Saving and loading runs

When a run has finished, **Save this run** (under "What this means for you") downloads every item as one JSON file, and **Save this item's recording** in an item's result area downloads just that item (a plain recording that also works with `?rec=<url>`). In Recorded mode, **Load a saved run** opens such a file and adds it to the Scenario list, so you can replay it. Live runs are also kept in your browser (the newest five) and appear in the Scenario list as "Saved run". Nothing leaves your machine. Before anything is written, the page refuses to save text that looks like an API key, the key variable, or a home folder path. Limits: replaying a run you stopped or merged ends the same way it did, and a run bigger than about 500 KB is not kept in the browser list.

## Cost and delivery numbers

Under "What this means for you" the page shows four more figures once items finish: **average time from request to shipped** (time spent working, not waiting for you), **the share of finished items stopped before deploy** (the change failure rate in the DORA research linked on the page), **average wait for your approval**, and an **estimated model cost**. In Live mode the cost comes from the token counts the model API returns for every call. The rates in `web/metrics.js` ($3 in / $15 out per million tokens) are an illustrative assumption, not a quote: put your own contract rates there. Recorded runs include sample token counts, and the page says so. Per-lane token totals are on each lane's events as `usage` entries.

The Results tab also has a **cost and time table with one row per item** (outcome, active time, tokens, estimated cost) and a **manual-effort comparison**: type how long one item takes by hand (default 180 minutes, `DEFAULT_MANUAL_MINUTES` in `web/metrics.js`) and the page compares that with the factory's time and cost for the items that shipped. It is labelled as an estimate.

The Results tab opens with **What shipped**: how many items shipped, each item's outcome with the reason when one stopped (for example the security finding that blocked it), and a table of the files the shipped items changed. A file touched by more than one shipped item is flagged.

The **Scenario** menu includes *One request the tester cannot fix*: a loyalty-discount request whose tests keep failing. The coder tries twice (the `maxFixes` rule), then the factory stops and says a person needs to look at it, while the other item ships. It shows the factory fails safely.

The **Audit trail** tab (after Results) lists every action item by item: which agent did what, when a person approved or rejected, conflicts and early warnings, and the rules in force. Download it as JSON (with the rules) or CSV. Like saved runs, a download is refused if it contains a key or a home-folder path.

**Tamper-evident download.** Each entry in the JSON carries `prev` (the hash of the entry before it) and `hash`, and the file ends with a `finalHash`. Check a file with `npm run verify-audit <file>`: it prints `ok`, or the first entry that was changed, added, removed or reordered, or says entries were cut from the end. For a signature, set `AUDIT_SIGNING_KEY` in your shell and run `npm run sign-audit <file>`; `verify-audit` then checks it when the same variable is set. The key is read only from the environment, never from a file. The hashes use SHA-256 and the signature is HMAC-SHA-256, both from Web Crypto (browser) and Node's built-in `crypto`.

*What this proves:* that the entries in the file are the ones that were exported, in that order, with none edited, added or removed since. With a signature, it also proves the file was sealed by someone holding the key. *What it does not prove:* that the recorded events really happened (a run can be made up before export), who exported the file, or when. Without a signature anyone can rewrite the whole file and recompute every hash, and the shared key means any holder can sign. The CSV download is not chained. This is not a legal record or a compliance certificate.

**Compare two sets of rules** (on Results) replays the run under two presets, Strict, Balanced and Fast, and shows, per item, whether it would still ship and how many approvals and fixes it would need. It reuses the events the run recorded, so it is an estimate: the agents are not run again, and the number of items run at once is not compared.

## Languages (English and Spanish)

The header has a **Language** selector. The whole interface switches live, with no reload: static text, tabs, tables, the narrator, captions, the guided tour, presenter steps, settings, status badges, notifications, screen-reader announcements and aria-labels. The choice is remembered in `localStorage` (`sf-lang`) and `<html lang>` follows it. **The default is English** whatever the browser's language is, until the person picks another. Read-aloud speaks in the chosen language when the browser has a voice for it.

- Messages live in `web/i18n/en.json` and `web/i18n/es.json` (flat `"key": "text"`, `{name}` marks a value). `web/i18n.js` has `t(key, params)`; static HTML uses `data-i18n`, `data-i18n-html` and `data-i18n-attr="attr=key"`.
- To add a language: copy `en.json`, translate it, import it in `web/i18n.js` and add it to `LANGUAGES`. `npm test` checks that every language has the same keys, no empty values and the same `{placeholders}`, and that every key used in `index.html` and `web/*.js` exists.
- Presenter steps: English text stays in `web/presenter/steps.json` (a test keeps it equal to `en.json`); other languages come from `presenter.step.*` keys.
- Not translated on purpose: agent prompts and model output, recorded run content (item titles, logs, diffs, test output), the sample requests prefilled in live mode, server messages, settings/recording validation messages, and `factory.config.json` keys.

## Keyboard and screen readers

Everything is reachable with the keyboard. When you approve, reject or settle a conflict, focus stays in the "Waiting for you" list (on the same button if it is still there, otherwise the next one) and moves to the work items when the list is empty, so you never lose your place. A hidden live region announces what needs attention in short sentences ("Discount code needs your approval", "Two items conflict", "Discount code shipped"), and choosing an agent or a stage reads out what it does. Stage buttons read as "Coder done", work items are labelled groups, and decorative characters are hidden from assistive technology. The audit and what it fixed are in `docs/accessibility.md`, and axe runs in the browser tests on every push.

**Shortcuts for presenters.** Press `?` for the list. Single keys, which do nothing while you type in a field or hold Ctrl, Cmd or Alt: `A` approves and `X` rejects the first item waiting for you, `S` starts the run, `1` to `6` switch tab, `M` mutes. There is no pause key because a recorded run cannot be paused.

**First-run tour.** On a first visit a short dialog walks through the four main areas: the request, the pipeline, the approval gate and the results. It is skippable (Skip tour, Done or Escape), it is shown once (the browser remembers it in `localStorage` under `sf-tour`), and the **Tour** button in the header replays it. Focus moves into the dialog and returns to where it was, each step is announced, and the highlight on the page only pulses when Animations are on. The tour stays out of presenter (`?present=1`) and hands-free (`auto=1`) pages, and `?tour=0` turns it off. The wording is in one object (`TOUR` in `web/tour.js`); the e2e config pre-dismisses it for every test except `e2e/tour.spec.js`.

**Timeline scrubber.** Once an item has finished (a recording, or a live run that ended), a slider appears under its pipeline. Drag it, or use the arrow keys, Page Up and Page Down, Home and End, to move through the item's events. The pipeline, status and result panel then show the state at that point, exactly as a replay showed it then (the page runs the same reducer over the events up to that point; a unit test checks this for every point of every recording). The slider is a native range input: its spoken value names the position and the event ("Event 12 of 39: Tester failed"), and "Back to the end" returns to the finished item. The code is in `web/scrubber.js`, and its words are in one `TEXT` object there.

**Printing.** The Results and Audit trail tabs have a "Print this page" button. Printing hides the header, tabs and buttons and always uses light colours, even when your screen is in dark mode.

**Read aloud.** The narrator can speak its sentences with the browser's own voices. The option appears only when the browser has a voice: Edge reports none at load and about 180 a moment later, so the page waits for that. Checked for real in Edge only (speech starts and ends, voices arrive late). Chrome, Safari and Firefox are not tried yet; the code allows for known differences (it keeps a reference to the utterance, resumes a paused engine, stops on page close) but treat them as untested.

The page follows your system setting for light or dark mode, and respects reduced motion, more contrast and forced colours. All colours come from a few tokens at the top of `web/styles.css`; a theme only changes `--blue`, `--dark` and `--coral-dark`, and the rest is derived, so branding works in both modes. A "Skip to content" link appears on the first Tab.

## Reading the code changes

The coder's output is shown as a readable diff: one card per file with its name (and a "new file" badge), green added lines and red removed lines with `+`/`-` gutters (so color is not the only signal), light JavaScript highlighting, and line numbers for new files. Long lines scroll inside the card, which is keyboard focusable, and screen readers hear "added:" and "removed:" before each line. The conflict card shows each side's changed lines highlighted the same way. The parser and highlighter are in `web/diff.js` (no libraries) and tested, including that file content can never inject markup.

## Parallel lanes

A factory works on many things at once, so the page shows one lane per work item, all moving together. Each lane has its own agents, tests, self-fix loop and approval. A shared **Waiting for you** queue collects the approvals, and a summary strip shows how many items shipped, how many stopped, and how long the batch took in parallel compared with one after another.

- **Recorded** plays three items together: a discount code (with a failing test the agent fixes), a clean order-cancellation run, and one that stops at a security finding. Stopping one item never stops the others. The items are listed in `web/recordings/batch.json`.
- **Live** takes one request per line in the box (up to 4). One line runs a single pipeline. Two to four lines run together through `POST /api/batch`, and each lane's approval goes to `POST /api/approve` with its lane number.
- Each lane works in its own isolated copy of the sample app, so the lanes never step on each other. A real team would also need a way to merge the lanes' changes. That isn't part of this demo.
- Running several requests at once means several model calls at once. Mind your rate limits and costs.

The deploy stage is simulated. Nothing is sent to a cloud account.

## Board view

On the Run tab, the **Lanes | Board** switch changes how the same work items are drawn. Lanes stay the default; the choice is remembered in the browser. The board has one column per stage (Request, Planner, Coder, Tester, Security, Approval), then Shipped and Stopped. Each item is a card with its title, the same status badge the lane shows, the time it has spent in its column and, when the run reports usage, its tokens and cost.

- **The board is a second renderer of the same state.** Nothing new is stored: `web/board.js` works out each card from the item's reduced event state, and `web/board-ui.js` draws it. With the timeline scrubber the board shows the scrubbed point. A test replays every recording and checks that the card and the lane badge agree at every event.
- **Which column** (first match wins): outcome deployed or merged goes to Shipped; rejected, stopped or failed goes to Stopped; waiting at the approval gate goes to Approval; otherwise the stage that is running (the later one when two are, as when the coder fixes after a failed test run); otherwise the furthest stage that has started; an item that has not started, or is being asked clarifying questions, sits in Request. The rule is documented above `columnOf` in `web/board.js`. Time in the column counts from the event that moved the card there, to the newest event.
- **Cards that need you** (approval, a question) have a thick amber outline and the "needs you" badge, with Approve and Reject buttons that call the same handlers as the queue. The **Open** button shows that item's lane (log, diff, test results, scrubber) under the board; **Back to the board** returns focus to the card. The A and X shortcuts and the approval queue work as before.
- **Accessibility.** Each column is a labelled list ("Approval, 2 items"). A move into a stage column is announced once, batched into one sentence for a burst (moves into Approval, Shipped and Stopped are already announced by the alerts). The Animations switch applies to the cards too.
- **Empty columns are slim.** A column with no cards shrinks to its title and count, so the columns that have cards get the room, and the board scrolls to the first column with cards (for example Approval while items wait for you) unless you have scrolled it yourself.
- **Small screens.** The columns scroll sideways inside the board; the page itself does not.

After merging this, run the **Update visual baselines** workflow once: `e2e/visual.spec.js` has new board screenshots (light, dark, desktop and mobile) whose Linux baselines are generated by CI, not committed from a laptop.

## Run the recorded demo

```bash
python3 -m http.server -d web 8080
# open http://localhost:8080
```

## Run live mode

You need Node 22 or newer and an Anthropic API key. Set the key in your shell, never in a file in this repo:

```bash
export ANTHROPIC_API_KEY=...   # your key
npm start
# open http://127.0.0.1:8787 and choose Live
```

If the key is missing, the Live option explains what to do and Recorded keeps working.

### Local-only mode

Start the server with `npm start -- --local-only` (or set `FACTORY_LOCAL_ONLY=1`) and use the `ollama` provider. In this mode the server ignores `ANTHROPIC_API_KEY` and every other hosted credential, refuses any provider that is not local (Anthropic, Bedrock, Azure OpenAI, OpenAI-compatible) with a clear message instead of falling back to it, turns pull request output off whatever the settings say (`FACTORY_GITHUB_TOKEN` is ignored and the Settings tab cannot switch it on), and checks every model request against a loopback-only rule (`127.0.0.1`, `localhost`, `[::1]`). If the local model fails, the run fails; it never tries a hosted provider. The page shows a notice while the mode is on.

What is proven: `server/test/local-only.test.js` runs a full pipeline with a fake fetch that records every URL, with hosted keys and pull requests switched on, and fails on any non-loopback URL; it also checks that each hosted provider is refused without any request being made. What is not proven: that your browser loads nothing from outside, that Ollama itself never downloads anything, and that code the model writes cannot use the network (live mode is not container isolation, see #6).

### Model providers

The server talks to the model through a provider (`server/providers/`). Anthropic is the default, so nothing changes unless you add a `provider` block to `factory.config.json`:

| Provider `type` | Credential (environment variable, never a file) | Notes |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY`, or the variable you name in `apiKeyEnv` | The default. |
| `ollama` | none (runs on this computer; address from `OLLAMA_HOST`, default `127.0.0.1:11434`) | Local models through Ollama. Needs `model`. Calls never leave the machine. |
| `bedrock` | Standard AWS variables: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (plus `AWS_SESSION_TOKEN` if you have one), or `AWS_BEARER_TOKEN_BEDROCK` with `"auth": "api-key"` | Amazon Bedrock through the Converse API. Needs `region` and `model`. |
| `azure-openai` | `AZURE_OPENAI_API_KEY`, or the variable you name in `apiKeyEnv` | Azure OpenAI deployments. Needs `endpoint`, `deployment` and `apiVersion`. |
| `openai-compatible` | `OPENAI_API_KEY`, or the variable you name in `apiKeyEnv` | OpenAI, gateways and many local servers that speak the OpenAI chat completions format. Needs `baseUrl` and `model`. |

```json
{ "provider": { "type": "anthropic", "apiKeyEnv": "MY_TEAM_KEY" } }
```

An OpenAI-compatible server needs the address (without `/chat/completions`) and the model name:

```json
{ "provider": { "type": "openai-compatible", "baseUrl": "https://api.openai.com/v1", "model": "gpt-4o-mini" } }
```

`baseUrl` must be `https://`; plain `http://` is accepted only for `localhost`, `127.0.0.1` and `[::1]`, so a key is never sent unencrypted. It may not contain a user name, password, query or fragment, and redirects are refused so the key cannot be forwarded elsewhere. `model` is used by every agent whose model is left at the default. While a provider other than Anthropic is active, the model setting of every agent shows that model and offers no other, because the Claude names would be refused (choosing a model or provider per agent is #40). Newer OpenAI models reject `max_tokens`; set `"tokenLimitParam": "max_completion_tokens"` for those. The key is always required: a local server that needs none can be given any placeholder value. Models without a price in the model list show "price unknown" instead of a cost.

An Azure OpenAI deployment needs the resource address, the deployment name (it stands in for the model) and the API version:

```json
{ "provider": { "type": "azure-openai", "endpoint": "https://my-resource.openai.azure.com", "deployment": "my-gpt-deployment", "apiVersion": "2024-10-21" } }
```

The same address rules apply (`https://`, no credentials, no query, no redirects), and `tokenLimitParam` works the same way. By default the key from `AZURE_OPENAI_API_KEY` is sent in the `api-key` header. To use a Microsoft Entra access token instead, add `"auth": "bearer"` and put the token in the variable named by `apiKeyEnv`. The server does not fetch or refresh tokens: you supply a current one, for example from `az account get-access-token --resource https://cognitiveservices.azure.com`. Use a deployment whose API version supports chat completions; a wrong deployment or version comes back as an HTTP 404 in the run, with no further detail by design.

A local model through [Ollama](https://ollama.com) needs only the model name, which must already be pulled:

```json
{ "provider": { "type": "ollama", "model": "qwen2.5-coder:7b" } }
```

There is no key and no `apiKeyEnv`. The address is read from the `OLLAMA_HOST` environment variable (default `127.0.0.1:11434`) and only a loopback address over plain http is accepted: `127.0.0.1`, `localhost` or `[::1]`, with no user name, password or path. The config file and the page can never supply an address, so nothing can point the server at another machine. Optional `numCtx` (2048 to 131072, default 8192) sets the context size explicitly, because a context that is too small silently cuts off a prompt that holds a whole file. Agents whose prompt demands a JSON object are asked for JSON-only output. Plain messages say when Ollama is not running, when the model is not installed (with the `ollama pull` command to run), when the machine has too little memory, and when the model takes too long (10 minutes). The Settings tab lists the models installed in Ollama (`GET /api/tags`) next to the model field. Models are local, so they have no per-token price and the cost view shows "price unknown" until #55.

Read `docs/local-models.md` before choosing a model: the four small models measured there handled the light agents (reviewer, comparer, intake, planner) but none could write code that passes the tests, so a fully local pipeline is not recommended yet. Choosing a provider per agent comes with #40.

Amazon Bedrock needs the region and a model id (or inference profile id) that your account has been given access to in the Bedrock console:

```json
{ "provider": { "type": "bedrock", "region": "us-east-1", "model": "us.anthropic.claude-3-5-haiku-20241022-v1:0" } }
```

Requests go to `https://bedrock-runtime.{region}.amazonaws.com/model/{model}/converse`; the address is built only from the region, so credentials can only go to Bedrock. By default each request is signed with AWS Signature Version 4 using the variables above. The signing is a small module in this repository, `server/providers/sigv4.js`, tested against AWS's published signing test suite, so the project needs no AWS SDK (decision D1 in #74). The consequence: **profiles, SSO and `aws login` are not read directly.** Turn them into variables first, in the terminal that starts the server:

```
eval "$(aws configure export-credentials --profile my-profile --format env)"
```

These credentials expire, so repeat this and restart the server when they do. Alternatively create a Bedrock API key in the console, export it as `AWS_BEARER_TOKEN_BEDROCK` and add `"auth": "api-key"`: it is sent as a bearer token and nothing is signed. The config file never holds a credential, `apiKeyEnv` is not used for this provider, and a missing variable is named at start-up. Errors show only the HTTP status: 403 usually means the credentials, the model access or the region are wrong, 400 or 404 a model id that is not available in that region, and 429 a quota.

To smoke-test a hosted provider by hand, export the key, start the server, open Live mode and run the sample request, then check that `GET /api/status` shows `ready: true` and the usage events name your provider and model.

`apiKeyEnv` is optional and holds the *name* of the variable, never the key. A key written into the file is refused and the message does not repeat it. A missing variable is named in the start-up line and in the answer to a Live run. `GET /api/status` reports the active `provider` (type, model, what it can do, whether it is ready and the variable name), never a credential. Every usage event records the provider, and a model with no price in the model list shows "price unknown" instead of a cost.

Each provider says what it can do (`replyFormat`, `jsonMode`, `local`) and must pass the shared contract suite in `server/test/provider-contract.js`. GitHub Models is not offered: GitHub retired it on July 30, 2026. GitHub Copilot is a separate service and is not a general model API, so there is no Copilot provider and no unofficial endpoint is used.

**Good to know:** in Live mode the agents write code and tests, and the demo runs those tests on your machine with your user's permissions. The tests run in a throwaway folder with a minimal environment (the API key is not passed to them), but they are not isolated in a container. Use it for your own requests on a laptop you trust, not with untrusted input.

### Start from a ticket (Live mode)

In Live mode, **Start from a ticket** (under the requests) takes pasted ticket text, up to 6000 characters, and the intake agent rewrites it as one request with 2 to 6 acceptance criteria. It is added to the list as a single line, so the planner sees the criteria, and you can edit it before running. The ticket is treated as data, not instructions, and the model's answer is checked and length-limited before it reaches the list. The factory does not open web addresses, so paste the text itself. The endpoint is `POST /api/intake`.

## Use your own project

> **Read this first.** Live mode runs code that a model wrote, on your computer, with your user's permissions, and now it does so on *your* project. The tests run in a throwaway copy with a minimal environment (no API key, no token) and a 30 second limit, but they are **not isolated in a container**: model-written code can still read files your user can read and use your network. Use a project you can afford to break, on a laptop with nothing private on it, and keep container isolation (#6) in mind before anything more serious. The file list and the contents of a few key files are sent to the model provider, so do not point this at code you may not share with it.

By default the agents change the sample orders API. To use a different project, start the server with your folder and the command that runs its tests. These are chosen by whoever starts the server, never by the browser:

```bash
# a Python project
npm start -- --app ~/code/my-service --test-command "python3 -m unittest discover -s tests" --writable app/,tests/

# a plain script project, with two files shown to the model first
npm start -- --app ~/code/greeter --test-command "node tests/run.mjs" --writable lib/,tests/ --key-files lib/greet.mjs
```

| Option | What it does |
|---|---|
| `--app <folder>` | The project. Required, together with `--test-command`. |
| `--test-command "<command>"` | Run inside the copy, from its top folder, split into words and started directly (**not through a shell**, so no pipes, `&&` or globbing by the shell). Exit code 0 means pass. TAP, pytest and Python unittest output is also read for counts. |
| `--writable a/,b/,file.py` | The only paths the agents may create or change: folders (ending in `/`) or single files. Default `src/,test/`. The project root, `.git`, `node_modules`, `..` and absolute paths are never allowed, nor are files that look like credentials (`.env`, `*.pem`, `id_rsa`, and so on). |
| `--key-files a.py,b.py` | Files shown to the model first. Up to 8. README and manifests such as `package.json` or `pyproject.toml` are added automatically, then writable files, smallest first. |
| `--deps <folder>` | A dependency folder inside the project, such as `node_modules` or `.venv`, that the tests need. It is left out of the normal copy and made available in each sandbox, by default as a symbolic link to your folder. Agents can never write to it, but a test could write through the link, so use `--deps-mode copy` for code you do not trust. Install the packages first; the folder must exist. |
| `--deps-mode link\|copy` | `link` (default) or `copy` the dependency folder into each sandbox. |
| `--pass-env LANG,TZ` | Names of extra environment variables to pass to the tests (up to 20). Without this option the tests see only `PATH`, `HOME` and `PYTHONDONTWRITEBYTECODE`. Names that look like keys, tokens or passwords (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `AUTH`, `AWS_*`, `GITHUB_*`, `ANTHROPIC_*`, `OPENAI_*`, and so on) are refused at start-up. |
| `--write-back patch\|branch` | What an approved item can be given back as. `patch` (default) offers a git-format patch to download; nothing is written to your folder. `branch` also allows a new `factory/...` branch in your git repository, after you confirm in the page. See below. |

You can put the same settings in `factory.project.json` next to `factory.config.json` (`app`, `testCommand`, `writable`, `keyFiles`, `deps`, `depsMode`, `passEnv`, `writeBack`; it is not committed, and a flag wins over the file). At start-up the server also runs your tests once on an untouched copy and prints `BASELINE FAILS` with the output if they already fail, because every run would then fail too. The server prints the project, the command and the paths when it starts, and the page shows a "Your project" note in Live mode. The recorded demo always shows the sample app.

What the factory does with your folder:

- **Copy.** Each run starts from a fresh copy that leaves out `.git`, `node_modules`, anything in the top-level `.gitignore`, symbolic links and credential-looking files. A project of more than 2000 files or 20 MB (after those exclusions) is refused at start-up and at every run, so a mistyped folder such as your home directory fails fast. Your original folder is never written to by a run. Approved changes are not applied to it; give them back as a patch or a branch (next section), or use the pull request output.
- **Writing back.** On Results, an approved item offers **Download patch**: a `git diff` that applies cleanly with `git apply` in your original folder (it is made against your files as they are now, so each item's patch stands alone). With `--write-back branch` it also offers **Write to a new branch**, which asks first and then creates `factory/<title>-<id>` from `HEAD` with git plumbing and a temporary index. Your working tree, current branch, index and uncommitted work are never touched, nothing is checked out or committed on an existing branch, and nothing is pushed. The branch holds only the approved files on top of `HEAD` (not your uncommitted edits). Both use the writable list and the secret check, and a branch needs a git repository with at least one commit.
- **What the model sees.** A file list (up to 200 lines) and key files, at most 6000 characters each and 24,000 in total. Binary files, credential-looking files and any file in which the secret check finds a key are never included. The prompts name the project, the test command and the writable paths, so they no longer talk about the orders API.
- **Checks.** Every path an agent returns must be inside the writable list, or the run stops as failed. The same list applies to the merge agent and to pull requests.

Not covered yet: the tests of a project that needs more than `PATH` and `HOME` (for example a database or installed packages outside the folder) will fail, because the environment is deliberately minimal (`PYTHONDONTWRITEBYTECODE` is also set). Dependencies must already be installed on the machine, as the copy leaves `node_modules` out. Only the top-level `.gitignore` is read.

## Record a new run

```bash
export ANTHROPIC_API_KEY=...
node scripts/record.js
```

This runs the real pipeline on the canned request and saves it to `web/recordings/discount-code.json`. To use it in the demo, point an entry in `web/recordings/batch.json` at `discount-code.json` (for example in place of `fixture.json`). `?rec=recordings/discount-code.json` on the page URL plays just that recording as a single lane.

## Tests

**Browser tests.** `npm run test:e2e` drives the page in real browsers, using only the recorded scenarios, so no API key is needed. **Tested browsers:** Chromium (desktop 1100px and mobile 420px), Firefox and WebKit (Safari's engine), both at desktop width. First run `npx playwright install chromium firefox webkit`, or point at a browser you already have with `PW_CHANNEL=chrome npm run test:e2e` (or `msedge`) for the Chromium projects; run one browser with `--project=firefox` or `--project=webkit`. They cover first load, running and approving, the security self-fix lane, the conflict scenario, Reset, Animations off, a blocked sprite image, and the switches. In CI they run as a separate `e2e` job that uploads the report and screenshots, and they do not block the deploy yet. Playwright is a dev-only dependency; the app itself still has none.

**Visual regression.** `e2e/visual.spec.js` takes full-page screenshots (`toHaveScreenshot`) of the Intro, Set up and Settings screens at 1100, 420 and 320px wide, each in light and dark. Animations and transitions are off, and the tab badge is masked. Baselines are PNGs in `e2e/__screenshots__/`, named with the platform. Only the Linux ones, made on GitHub Actions so fonts match CI, are committed; macOS/Windows baselines are git-ignored. When your platform has no baselines (for example a Mac), the spec skips instead of failing.
- Check: `npm run test:visual` (runs in the `e2e` CI job too). A layout change fails with expected, actual and diff images in `playwright-report/` and `test-results/`, which CI uploads.
- Update after an intended change: run the **Update visual baselines** workflow (Actions tab, `workflow_dispatch`) on your branch. It regenerates the Linux screenshots and commits them to that branch; review the changed PNGs in the pull request diff like any other change. Locally, `npm run test:visual:update` writes baselines for your own platform, which is handy to try the spec but is not committed.
- Port 4173 busy? Set `PW_PORT=4290` for any e2e command.

**Unit and server tests.**

```bash
npm test          # player, UI state, sandbox, pipeline, server, recordings
npm run sample:test   # the sample orders app the agents work on
```

## How it fits together

- `web/` — the page. It turns streams of events (stage changes, logs, outputs, the approval gate, metrics), one stream per lane, into the lane board.
- `server/` — live mode: agents, the pipeline, a sandbox that applies the coder's files and runs the tests, and a small server that runs one request or a batch and streams events to the page.
- `sample-app/` — the small orders API the agents change.
- `scripts/record.js` — captures a live run as a recording.
- `docs/` — the designs and implementation plans.


## Theme for a client

`web/theme.json` sets the page's name, tagline, logo, colours and the live-mode sample requests (up to four). It ships with the default values, so you only change what you need:

```json
{
  "name": "Acme Orders",
  "tagline": "Ship faster, safely.",
  "logo": "assets/acme-logo.svg",
  "colors": { "primary": "#0B5FA5", "dark": "#0A2A4A", "accent": "#C41E3A" },
  "requests": ["Add refunds: POST /orders/:id/refund returns 404 for an unknown order."]
}
```

Put the logo file in `web/assets/`. Colours must be hex and readable on white (contrast 4.5:1 or better); a value that is not is ignored, the default is kept, and the page says so. The logo must be a file under `assets/`, never a web address.
