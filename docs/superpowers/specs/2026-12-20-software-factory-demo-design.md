# Software Factory Demo: Design

Date: 2026-12-20
Status: Approved by Mario

## Intent and why
A client-facing demo showing AI agents taking a requirement to a tested, reviewed and deployed change. It must be reliable enough to present to clients and real enough to prove the point. Audience: client stakeholders (executives through engineering leaders).

## Goals
- Visualize a pipeline: Requirement -> Planner -> Coder -> Tester -> Security reviewer -> Deployer.
- Each stage is an agent card with status, streaming log and output (plan, diff, test results, findings, deploy summary).
- A human approval gate before deploy (governance and guardrails story).
- Two modes in one UI: Recorded (default, offline, cannot fail) and Live (real Claude calls).
- A "what this means for you" strip with metrics (cycle time, checks passed).

## Non-goals
- Real AWS deployment (deploy stage is simulated).
- Multi-user support, auth, persistence.

## Anti-goals
- A demo that breaks on stage. Recorded mode must always work.
- API keys in the browser or committed to git.

## Constraints
- Blue-led visual style with plain, warm copy. Never mention any company or brand name in code, docs, UI copy or commit messages.
- Recorded mode hostable as static files on GitHub Pages.
- Live mode runs locally only; API key via environment variable. Never read or write `.env` files.
- All git work uses the GitHub identity `mariotristan` (git user.name/remote/account).

## Approaches considered
1. Scripted simulation only: fastest and safest, but not credible to sharp clients.
2. Live agents only: most convincing, but fragile on stage and needs a key.
3. Hybrid (chosen): same UI, toggle between recorded and live. Costs slightly more than 1 and keeps reliability.

## Decisions (Mario's, as approved)
- Hybrid approach.
- Single-page frontend in plain HTML/CSS/JS, no build step (builder's call).
- Small Node server for live mode holding the API key (builder's call).
- Recorded run stored as JSON, captured from a real live run so it is authentic.
- Sample app: small orders API; canned requirement "add a discount code endpoint". Tests really run in live mode.
- Layout: pipeline timeline on top, agent panel in the middle, impact strip below.
- Location: `~/code/personal/software-factory-demo`; recorded mode deployed to GitHub Pages.

## Left to the builder
- Exact visual design within the style above, event schema for the run JSON, prompts for each agent, test runner details, model choice (default to latest Sonnet-class model).
