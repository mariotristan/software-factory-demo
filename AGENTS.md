# Instructions for coding agents

These instructions apply throughout this repository. Preserve existing user changes and keep changes focused on the requested task.

## Project shape

- `web/` is the browser app: plain HTML, CSS, and JavaScript ES modules, with no build step.
- `server/` is the Node.js 22+ server and live pipeline.
- `sample-app/` is the sample project the agents modify.
- `e2e/` contains Playwright browser tests; `web/test/` and `server/test/` contain Node test-runner tests.
- Read [docs/development-strategy.md](docs/development-strategy.md) for backlog dependencies, package briefs, and repository-specific workflow details. Follow it when working on those packages.
- Do not add runtime dependencies without recording and explaining the decision.

## Implementation rules

- Inspect the relevant code and tests before editing. Make the smallest change that fully addresses the request; follow existing patterns and update directly related documentation.
- Write or update focused tests for behavior changes. Keep `npm test` passing.
- The event schema drives recorded replay, the timeline scrubber, lane view, board view, and audit trail. When changing events or state reduction, keep all those consumers consistent and test the affected behavior.
- For interactive app UI, put visible strings through `web/i18n.js` and keep `web/i18n/en.json` and `web/i18n/es.json` keys and placeholders in sync. Keep prompts, model output, and recorded content in English. Static documentation pages may use their established page language.
- Accessibility is part of completion: preserve keyboard operation, labels, and reliable announcements; avoid relying on color alone; check both English and Spanish where relevant; and prevent page-level horizontal scrolling at 320px.
- Do not add unrelated fixes or reformat unrelated code.

## Security and privacy

- Treat requests, project files, and model-generated content as untrusted input. Preserve path allow-lists, validation, and secret checks; do not broaden file or command access as a shortcut.
- Never put credentials in source, documentation, saved runs, logs, exports, or browser settings. Credentials belong in environment variables; tests should use fake providers or local mock servers.
- Live mode executes model-written code and tests on the host. Its throwaway project copy is not container isolation. Do not run live work against a real project, use real credentials, or make external changes unless the user explicitly asks.
- Never name or identify the user's current employer in any commit, pull request, issue, source code, documentation, or public-facing message. Treat that identity as confidential; do not infer or disclose it. Do not include client company names in code, docs, commits, pull requests, or issues.

## Tests and verification

- `npm test` runs the web and server unit tests.
- `npm run sample:test` runs the sample app tests.
- `npm run test:e2e` runs the Playwright browser suite. For a focused run, use `PW_PORT=<free-port> npx playwright test <spec> --project=desktop --project=mobile`; run new browser coverage in Firefox and WebKit as well.
- Choose a free `PW_PORT`; another process may be serving stale code. Never stop a process you did not start.
- Use auto-retrying Playwright `expect` assertions for asynchronous state. Do not assume which approval item appears first or assert on transient announcer text.
- Visual baselines are Linux screenshots generated in GitHub Actions, not on a developer's Mac or Windows machine. For a visual change, regenerate and inspect the expected baselines on a branch with the **Update visual baselines** workflow before merging. Confirm unrelated screens did not change.

## Collaboration and Git

- Before starting repository work, list the current open issues with `gh issue list --repo mariotristan/software-factory-demo --state open`, then identify and read any issue that matches the requested work. Treat its acceptance criteria and dependencies as current source of truth; do not rely on a stale backlog snapshot.
- If a matching issue conflicts with the user's request or has unmet dependencies, stop and clarify before implementation. If no issue matches, proceed from the user's request; do not create an issue unless asked.
- Keep parallel work to at most three streams and give each stream distinct files. Coordinate before concurrent edits to hot spots: `server/pipeline.js`, `web/settings.js`, `web/app.js`, `web/i18n/en.json`, `web/i18n/es.json`, `web/styles.css`, and `README.md`.
- Verify any agent's report against the actual files and tests; do not rely on an unverified summary.
- Deliver every repository change through a pull request. Use a task-specific branch and open a PR against `main`; never commit or push directly to `main`.
- Include the related issue link, change summary, relevant test results, and any required visual-baseline evidence in the PR description. Keep separate packages in separate PRs when practical. Close an issue only after all its acceptance criteria are met.
- Do not merge a PR unless the user explicitly asks. If branch push or PR creation is unavailable, explain the blocker rather than bypassing the PR workflow.
