import { apiError, unreadableReply, capabilities, ProviderConfigError } from './common.js';

// A model running on this computer through Ollama's native /api/chat. Calls never leave the machine, and there is no key.
// jsonMode is true: the provider asks Ollama for JSON-only output when the prompt demands a JSON object.
export const OLLAMA_CAPABILITIES = capabilities({ replyFormat: 'blocks', jsonMode: true, local: true });
export const DEFAULT_NUM_CTX = 8192; // set explicitly: a too-small context silently cuts off a prompt that holds a whole file
export const NUM_CTX_RANGE = [2048, 131072];
const DEFAULT_TIMEOUT_MS = 600000; // local models can be slow, but not forever
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// The address comes from the environment (OLLAMA_HOST), never from the page or the config file, and only a loopback
// address over plain http is accepted, so nothing the page sends can point the server at another machine. The message
// never repeats the value.
export function ollamaBase(env = process.env) {
  const raw = (env.OLLAMA_HOST || '127.0.0.1:11434').trim();
  const bad = () => new ProviderConfigError('OLLAMA_HOST must be a local address such as 127.0.0.1:11434 (127.0.0.1, localhost or [::1], over plain http, with no user name, password or path).');
  let url;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { throw bad(); }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) throw bad();
  return `http://${url.host}`;
}

// Plain-language messages for the ways a local model fails. None of them repeats anything the server replied.
const notRunning = () => new Error('Ollama is not running. Start it with: ollama serve');
const tooSlow = () => new Error('The local model took too long to answer.');
const notInstalled = (model) => new Error(`The model "${model}" is not installed. Run: ollama pull ${model}`);
const outOfMemory = (model) => new Error(`The model "${model}" needs more memory than this machine has free. Try a smaller model.`);

async function failure(res, model) {
  const text = await res.text().catch(() => '');
  if (res.status === 404 || /not found/i.test(text)) return notInstalled(model);
  if (/out of memory|requires more system memory|memory layout/i.test(text)) return outOfMemory(model);
  return apiError(res.status);
}

const withTimeout = (signal, ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

// `base` comes from ollamaBase(). `model` is the default model for every call that names none.
export function createOllamaProvider({ base, model, numCtx = DEFAULT_NUM_CTX, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = fetch }) {
  return {
    id: 'ollama',
    defaultModel: model,
    capabilities: OLLAMA_CAPABILITIES,
    async complete(system, user, { signal, onUsage, model: askedModel, maxTokens, temperature } = {}) {
      const useModel = askedModel ?? model;
      const wantsJson = /Reply with ONLY a JSON object/.test(system);
      let res;
      try {
        res = await fetchFn(`${base}/api/chat`, {
          method: 'POST',
          signal: withTimeout(signal, timeoutMs),
          redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: useModel,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            stream: false,
            ...(wantsJson ? { format: 'json' } : {}),
            options: { num_ctx: numCtx, num_predict: maxTokens ?? 4096, ...(typeof temperature === 'number' ? { temperature } : {}) },
          }),
        });
      } catch (err) {
        if (err?.name === 'TimeoutError') throw tooSlow();
        if (err?.name === 'AbortError') throw err;
        throw notRunning();
      }
      if (!res.ok) throw await failure(res, useModel);
      let data;
      try { data = await res.json(); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        if (err?.name === 'TimeoutError') throw tooSlow();
        throw unreadableReply();
      }
      if (typeof data?.message?.content !== 'string') throw unreadableReply();
      if (onUsage && Number.isFinite(data.prompt_eval_count) && Number.isFinite(data.eval_count)) {
        onUsage({ inputTokens: data.prompt_eval_count, outputTokens: data.eval_count });
      }
      return data.message.content;
    },
    // The names of the models installed in Ollama (GET /api/tags). Throws the same plain messages as complete().
    async listModels({ signal } = {}) {
      let res;
      try { res = await fetchFn(`${base}/api/tags`, { signal: withTimeout(signal, 5000), redirect: 'error' }); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw err?.name === 'TimeoutError' ? tooSlow() : notRunning();
      }
      if (!res.ok) throw apiError(res.status);
      let data;
      try { data = await res.json(); } catch { throw unreadableReply(); }
      if (!Array.isArray(data?.models)) throw unreadableReply();
      return data.models.map((m) => m?.name).filter((n) => typeof n === 'string');
    },
  };
}
