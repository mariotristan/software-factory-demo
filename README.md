# Software factory demo

A short, interactive demo of an AI-agent pipeline: a plain-English request goes in, and a team of agents plans it, writes the code, runs the tests, reviews it for security problems, and—once a person approves—deploys it to staging.

It runs in two modes from the same screen:

- **Recorded** (default): replays a captured run. It works offline, needs no keys, and can't fail mid-demo. This is the mode published on GitHub Pages.
- **Live**: real Claude-powered agents work on a small sample orders API, and the tests really run. It runs locally and needs an API key.

The page is animated for learning: a request token travels between stages, agent output types out, test results tick in as squares, and each stage has a plain-language caption (what is happening and why it matters). The sample recording includes a failing test that the coding agent reads and fixes. In Live mode the same loop runs for real: if the tests fail, the coder gets the failure output and tries again, up to two times, before the run stops. Use the **Animations** switch to turn the motion off. It starts off automatically if your system asks for reduced motion.

The deploy stage is simulated. Nothing is sent to a cloud account.

## Run the recorded demo

```bash
python3 -m http.server -d web 8080
# open http://localhost:8080
```

## Run live mode

You need Node 20 or newer and an Anthropic API key. Set the key in your shell, never in a file in this repo:

```bash
export ANTHROPIC_API_KEY=...   # your key
npm start
# open http://127.0.0.1:8787 and choose Live
```

If the key is missing, the Live option explains what to do and Recorded keeps working.

**Good to know:** in Live mode the agents write code and tests, and the demo runs those tests on your machine with your user's permissions. The tests run in a throwaway folder with a minimal environment (the API key is not passed to them), but they are not isolated in a container. Use it for your own requests on a laptop you trust, not with untrusted input.

## Record a new run

```bash
export ANTHROPIC_API_KEY=...
node scripts/record.js
```

This runs the real pipeline on the canned request and saves it to `web/recordings/discount-code.json`. To make it the default replay, change `RECORDING_URL` in `web/app.js`.

## Tests

```bash
npm test          # player, UI state, sandbox, pipeline, server, recordings
npm run sample:test   # the sample orders app the agents work on
```

## How it fits together

- `web/` — the page. It turns a stream of events (stage changes, logs, outputs, the approval gate, metrics) into the pipeline view.
- `server/` — live mode: agents, the pipeline, a sandbox that applies the coder's files and runs the tests, and a small server that streams events to the page.
- `sample-app/` — the small orders API the agents change.
- `scripts/record.js` — captures a live run as a recording.
- `docs/` — the design and the implementation plan.
