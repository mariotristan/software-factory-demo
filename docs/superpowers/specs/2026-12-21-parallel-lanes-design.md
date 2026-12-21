# Parallel lanes: Design

Date: 2026-12-21
Status: Approved by Mario
Builds on: `2026-12-20-software-factory-demo-design.md`

## Intent and why
A factory runs many work items at the same time. The demo currently shows one request moving through the pipeline, which reads as a single assembly line, not a factory. Add parallel development, in the real pipeline and in the demo, so clients see several items moving at once, each with its own agents, tests, fix loop and approval.

## Goals
- Real: run up to 4 requests concurrently. Each run keeps its own sandbox, fix loop and approval gate. One run failing or being rejected never stops the others.
- Demo: a board with one lane per work item, all moving at once, a shared "waiting for you" approval queue, and a summary of items shipped, items stopped, and time in parallel versus one after another.
- Recorded demo plays three items together: (1) the discount code, with the failing test and fix; (2) a clean run; (3) one that stops at a security finding.
- Live mode: one request per line in the request box. One line uses the existing single run; two to four lines use the new batch route.

## Non-goals
- Splitting one request across several parallel coders.
- Merging the lanes' code changes. Each item works in its own isolated copy of the sample app. (Real teams would merge; say so in the docs, do not build it.)
- Queueing beyond the cap. More than 4 requests is a 400, not a queue.

## Anti-goals
- Breaking the existing single-run route, its tests, or the recorded single-recording behaviour.
- A summary that claims a speed-up it did not measure.

## Constraints
- Never mention any company or brand name anywhere (code, docs, copy, commits, issues).
- All git work as `mariotristan` (mariotristan@gmail.com). Push to `main` deploys Pages after CI passes.
- No npm runtime dependencies, no build step. Node 22 and 24 must both pass `npm test`.
- Keep the earlier constraints: API key only via `ANTHROPIC_API_KEY` on the server, JSON-only POSTs, no `.env` access.
- Animations stay switchable and honour reduced motion.

## Approaches considered
1. Items in parallel, one lane each (chosen): matches how a factory works and reuses the existing pipeline unchanged.
2. Split one request across parallel coders: more complex (needs a task splitter and a merge step) and harder to follow on screen.
3. A queue with a worker pool: closer to production, but hides the parallelism the demo is meant to show.

## Decisions (as approved)
- Add `POST /api/batch` with `{requirements: string[]}` (1-4 items, each 1-2000 characters). The single `POST /api/run` stays as is.
- Every event on the batch stream carries `run` (integer lane index). Single-run events have no `run`.
- `POST /api/approve` accepts an optional `run`. With no `run`, it resolves the only waiting gate (existing behaviour).
- One batch or run at a time overall (the existing 409 stays). The cap is 4 runs per batch.
- A disconnect rejects every waiting gate, aborts in-flight model calls, and frees the slot immediately (same rules as the single run).
- The summary is computed in the page from each lane's own events, not sent by the server. Active time per lane is the last event's `at` minus time spent waiting at the approval gate. Parallel time is the longest lane; one-after-another time is the sum.
- The recorded batch is described by a manifest, `web/recordings/batch.json`: an array of `{title, url}`. The existing `?rec=` single-recording parameter keeps working and shows one lane.
- Live mode prefill: three requests, one per line (discount code, order cancellation, reject empty orders).

## Left to the builder
Lane layout and styling within the existing look, exact wording of captions, how the shared approval queue is arranged, and the content of the two new hand-written recordings (within the descriptions above).
