# Local models and Ollama: review

Issue #39. This is a review, not a feature. It answers whether the factory can run on a local model, measures it, and recommends what to do.

**Recommendation: supported with limits, and not yet as a full local pipeline.** Small local models are good enough for the light agents (reviewer, comparer, intake, planner, clarifier). None of the four models I tried could write code that passes the tests, so the coder and fixer still need a hosted model. The honest near-term shape is a **hybrid**: local for the light agents, hosted for the coder and fixer. That depends on #40 (a different provider per agent) and #27 (the provider interface).

## How this was measured

- **Machine:** Apple M4 Pro, 48 GB memory, Ollama 0.40, one machine, one run per case, `temperature` 0, `maxTokens` 4096 (the product default).
- **Models:** `qwen2.5-coder:7b`, `qwen2.5-coder:14b`, `llama3.1:8b`, `gemma3:4b` (all default quantisation, pulled from the Ollama library).
- **Code:** the real agent prompts (`server/prompts.js`) and the real agent functions (`server/agents.js`), run through a prototype client (`server/bench/ollama.js`). Nothing is sent anywhere except to the local Ollama address.
- **Samples are small** (21 calls per model and mode, 4 items end to end). Read the numbers as a first look, not a benchmark. Rates like "3/4" can easily move with another run.
- **Reproduce:**
  - `node server/bench/contract.mjs <model> [--api native|openai] [--no-json]`
  - `node server/bench/e2e.mjs <model>`
  - `node server/bench/blocks.mjs <model>`

## 1. How do we talk to Ollama?

Use the **native `/api/chat`** endpoint.

| Setting in the agent settings | Native `/api/chat` | OpenAI-compatible `/v1/chat/completions` |
|---|---|---|
| `model` | `model` | `model` |
| `maxTokens` | `options.num_predict` | `max_tokens` |
| `temperature` | `options.temperature` | `temperature` |
| JSON-only replies | `format: "json"` | `response_format: {type: "json_object"}` |
| token usage | `prompt_eval_count`, `eval_count` | `usage.prompt_tokens`, `usage.completion_tokens` |
| context size | `options.num_ctx` (set to 8192) | not settable in the request (from Ollama's documentation; not tested here) |

Both worked and gave the same contract results on `qwen2.5-coder:7b` (21 of 21 replies parsed either way; the OpenAI-compatible run was an earlier pass with `maxTokens` 2048, the rest used 4096). The native endpoint wins because the context size is explicit. A too-small context would silently cut off a prompt that contains a whole source file. The OpenAI-compatible endpoint is still useful as the one shape shared with #27's other providers.

## 2. Do local models follow the output contracts?

Replies that parsed, out of the calls made, with JSON mode on (`format: "json"`). The number in brackets is how many were *right*, which is a stricter test than parsing.

| Agent (calls) | qwen2.5-coder 7b | qwen2.5-coder 14b | llama3.1 8b | gemma3 4b |
|---|---|---|---|---|
| planner (3) | 3 | 3 | 3 | 3 |
| coder (3) | 3 (**0** pass tests) | 3 (**0**) | 3 (**0**) | 2 (**0**) |
| fixer (2) | 2 (**0** fixed) | 2 (**0**) | 2 (**0**) | 2 (**0**) |
| merger (1) | 1 | 1 | 1 | 1 |
| reviewer (4) | 4 (4 right) | 3 (3 right) | 4 (4 right) | 4 (3 right) |
| comparer (2) | 2 (2 right) | 2 (2 right) | 2 (2 right) | 2 (2 right) |
| clarifier (4) | 4 (2 right) | 4 (3 right) | 4 (2 right) | 4 (2 right) |
| intake (2) | 2 | 2 | 2 | 2 |
| **All** | **21 / 21** | **20 / 21** | **21 / 21** | **20 / 21** |

How "right" was decided: the reviewer must flag three diffs with a real problem (a negative quantity lowering the total, `eval` on request data, a hard-coded secret) and stay quiet on a clean one. The comparer must see overlap in two shipping-fee plans and none in two unrelated ones. The clarifier must ask about a vague request ("Add a discount.") and not about a clear one. The coder and fixer are scored by running the tests they write in the real sandbox.

**Does JSON mode help?** Not measurably. Without it the totals were 21, 21, 20 and 19 of 21 (same order as the table), so at most one call in a model-run changed, in either direction (`qwen2.5-coder:14b` was one worse *with* JSON mode). It is cheap and harmless, so the prototype turns it on for any agent whose prompt demands a JSON object.

**Parsing is the wrong thing to measure for the coder.** Every coder reply was valid JSON and every one produced code that failed its tests. I looked at why, and found two causes:

1. **Escaping inside JSON.** The contract asks for the whole file as a JSON string. Both qwen models copied `/^\/orders\/([^/]+)$/` into the string with a single backslash, so it decoded to `/^/orders/([^/]+)$/`, which is a syntax error. Hosted models double the backslash correctly. Any code with a backslash is at risk.
2. **Wrong test framework.** The prompt says to use `node:test`, but the qwen models wrote `describe(...)` / `it(...)` without importing them, so the test file crashes with `describe is not defined`.

I tried a **file-block reply format** (`=== FILE: path ===` … `=== END FILE ===`, no escaping) for the coder, with up to two fix rounds (`server/bench/blocks.mjs`):

| | parsed | tests pass first try | pass within 2 fixes |
|---|---|---|---|
| qwen2.5-coder 7b | 3/3 | 0/3 | 0/3 |
| qwen2.5-coder 14b | 3/3 | 0/3 | 0/3 |
| llama3.1 8b | 2/3 | 0/3 | 0/3 |
| gemma3 4b | 3/3 | 2/3 | 2/3 |

So the block format removes cause 1 (and is why `gemma3:4b`, the smallest model, went from 0 to 2 of 3), but cause 2 remains, and the qwen fixers did not repair it even though the error was in the output they were given. A better format is necessary, and not sufficient.

**Now in the product (#52).** A provider's `replyFormat` capability chooses how the coder, fixer, security fixer and merger reply. Ollama uses `blocks`; every other provider keeps `json`, so hosted prompts are unchanged. The parser is `server/file-blocks.js`: markers must be alone on their line, a block ends at the last `=== END FILE ===` line before the next header (so code that contains the marker stays whole), one markdown fence around a file is removed, and paths go through the same `assertSafePath` check as before. The block prompts also state the `node:test` imports firmly. The one retry from #53 works for both formats. The table above comes from the prototype; it has not been re-run with the shipped prompts (that needs a local Ollama machine: `node server/bench/blocks.mjs <model>`).

**Smallest model that passes:** none of the four, for the coder and fixer. For the reviewer, comparer, planner and intake, all four were fine, including the 4B one.

**One more finding:** the clarifier (#47) asks questions about clear requests on every small model (only 2 of 4 right on three of them). It needs a stricter prompt or a "when in doubt, do not ask" rule before it is used with a local model.

## 3. Quality and speed

**End to end:** the four requests from the recorded demo, run one after another through the real pipeline, approving everything that reached the gate, default rules (two fix attempts).

| Model | Shipped | Time for all four | Output tokens | How it stopped |
|---|---|---|---|---|
| qwen2.5-coder 7b | 0 / 4 | 3 min 18 s | 7,743 | tests still failing after the fixes (4) |
| gemma3 4b | 0 / 4 | 3 min 2 s | 11,568 | tests (3), invalid JSON in the fix (1) |
| llama3.1 8b | 0 / 4 | 7 min | 16,182 | tests (2), invalid JSON in the fix (2) |
| qwen2.5-coder 14b | 0 / 4 | 8 min 3 s | 11,087 | tests (3), invalid JSON in the fix (1) |

The self-fix loop is **not useful with these models**: it ran out of attempts every time. The security reviewer is fine on its own: it found all three planted problems on three of four models, and the fourth model missed one.

**Speed** (one prompt, 300 output tokens, same machine):

| | GPU (default) | CPU only (`num_gpu: 0`) |
|---|---|---|
| qwen2.5-coder 7b | 52 tokens/s out, 349 in | 42 out, 119 in |
| gemma3 4b | 77 out, 288 in | 62 out, 199 in |

An M4 Pro has fast memory, so CPU-only is far better here than on a typical Intel laptop. **I could not measure other hardware.** A four-item batch ran one item at a time; I did not test running items in parallel on one model (`OLLAMA_NUM_PARALLEL`).

## 4. Settings

- **Model names.** The allow-list in `web/settings.js` is a fixed set of hosted model IDs, with prices. Local names vary by machine, so this needs a **provider per agent** (#40) and a free-text model name for the `ollama` provider, checked against `^[A-Za-z0-9._:/-]{1,100}$` and, where possible, against Ollama's installed list (`GET /api/tags`).
- **The address.** Read `OLLAMA_HOST` from the environment, default `127.0.0.1:11434`. Accept only `127.0.0.1`, `localhost` and `::1` over plain `http`. The page can never send an address. The prototype enforces this and its tests try five bad addresses (`example.com`, a LAN address, `https`, `127.0.0.1.evil.com`, a URL with a user name).
- **Cost display.** A local call has no per-token price. Results should show the token count and "local, no per-token cost", never a made-up dollar figure.

## 5. Failure modes

Checked against a real Ollama, except where noted. Each gives one plain sentence, not a stack trace:

| Situation | Message |
|---|---|
| Ollama not running | "Ollama is not running. Start it with: ollama serve" (tested with a closed port) |
| Model not pulled | "The model "x" is not installed. Run: ollama pull x" (tested live) |
| Request too slow | "The local model took too long to answer." (tested live with a 50 ms limit) |
| Out of memory | "needs more memory than this machine has free. Try a smaller model." (matched by message text in a unit test only; I did not trigger a real one) |

## 6. Privacy claim: "nothing leaves your machine"

Reading the code, the only places that call a hosted service are `server/llm.js` (`api.anthropic.com`, used when `ANTHROPIC_API_KEY` is set) and `server/github.js` (`api.github.com`, only when pull request output is switched on). The page loads no outside scripts, fonts or images; the links on the Intro tab are plain links the visitor chooses to open. So a local-only setup *could* make that claim true, but **I checked this by reading, not by watching the network**, and nothing today would stop a later change from adding a hosted call. Before the claim is made on the page, it needs a "local only" mode with an automated test that fails if the server makes any non-loopback request (see the follow-ups).

## What was built

Only the measurement tools. A prototype client (`server/bench/ollama.js`, with tests) and three scripts. **None of it is wired into the server.** The real implementation belongs with the provider interface in #27.

## Follow-ups

| Issue | Size |
|---|---|
| A reply format for the coder, fixer and merger that does not need JSON escaping, plus a firmer "use `node:test`" instruction | M |
| Retry once when a reply does not parse, feeding the parse error back to the model | S |
| Ollama as the first provider behind #27's interface: native API, loopback-only `OLLAMA_HOST`, installed-model list, plain failure messages | M |
| Cost display for local models ("local, no per-token cost") | S |
| A "local only" mode that refuses hosted providers and pull request output, with a test that fails on any non-loopback request | M |
| Repeat this benchmark with larger models (for example a 32B coder) and on other hardware, with more cases per agent | S |

Related: #26 (agent settings), #27 (providers), #40 (a provider per agent), #6 (isolation).
