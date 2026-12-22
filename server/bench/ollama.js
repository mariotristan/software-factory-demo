// A prototype of a local-model client, for the review in docs/local-models.md. It is NOT wired into the server:
// the real implementation belongs with the provider interface of #27. It has the same shape as createLlm in ../llm.js.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

// The address comes from the environment (OLLAMA_HOST), never from the page, and only a loopback address is accepted,
// so nothing the page sends can point the server at another machine.
export function ollamaBase(env = process.env) {
  const raw = (env.OLLAMA_HOST || '127.0.0.1:11434').trim();
  const url = new URL(/^https?:\/\//.test(raw) ? raw : `http://${raw}`);
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) throw new Error('OLLAMA_HOST must be a local address (127.0.0.1, localhost or ::1).');
  return `http://${url.host}`;
}

// Plain-language messages for the ways a local model fails.
export function explain(status, body, model) {
  const text = String(body ?? '');
  if (status === 404 || /not found/i.test(text)) return `The model "${model}" is not installed. Run: ollama pull ${model}`;
  if (/out of memory|requires more system memory|memory layout/i.test(text)) return `The model "${model}" needs more memory than this machine has free. Try a smaller model.`;
  return `The local model returned an error (HTTP ${status}).`;
}

// api: 'native' (Ollama's /api/chat) or 'openai' (its OpenAI-compatible /v1/chat/completions).
// json: ask for JSON-only output when the prompt says the reply must be a JSON object.
export function createOllamaLlm({ base = ollamaBase(), api = 'native', json = true, numCtx = 8192, timeoutMs = 600000, fetchFn = fetch } = {}) {
  return {
    async complete(system, user, { signal, onUsage, model, maxTokens, temperature } = {}) {
      const wantsJson = json && /Reply with ONLY a JSON object/.test(system);
      const timeout = AbortSignal.timeout(timeoutMs);
      const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
      let res;
      try {
        res = api === 'native'
          ? await fetchFn(`${base}/api/chat`, { method: 'POST', signal: sig, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, stream: false, ...(wantsJson ? { format: 'json' } : {}), options: { num_ctx: numCtx, num_predict: maxTokens ?? 4096, ...(typeof temperature === 'number' ? { temperature } : {}) } }) })
          : await fetchFn(`${base}/v1/chat/completions`, { method: 'POST', signal: sig, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, max_tokens: maxTokens ?? 4096, ...(typeof temperature === 'number' ? { temperature } : {}), ...(wantsJson ? { response_format: { type: 'json_object' } } : {}) }) });
      } catch (err) {
        if (err.name === 'TimeoutError') throw new Error('The local model took too long to answer.');
        if (err.name === 'AbortError') throw err;
        throw new Error('Ollama is not running. Start it with: ollama serve');
      }
      if (!res.ok) throw new Error(explain(res.status, await res.text().catch(() => ''), model));
      const data = await res.json();
      const text = api === 'native' ? data.message?.content : data.choices?.[0]?.message?.content;
      const usage = api === 'native' ? { inputTokens: data.prompt_eval_count, outputTokens: data.eval_count } : { inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens };
      if (onUsage && Number.isFinite(usage.inputTokens) && Number.isFinite(usage.outputTokens)) onUsage(usage);
      return String(text ?? '');
    },
  };
}
