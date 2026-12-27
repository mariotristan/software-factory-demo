import { apiError, unreadableReply, capabilities } from './common.js';

// Any server that speaks the OpenAI "chat completions" wire format: OpenAI itself, gateways, and many local servers.
// jsonMode is false because this provider does not send `response_format`; not every compatible server accepts it.
export const OPENAI_COMPATIBLE_CAPABILITIES = capabilities({ replyFormat: 'json', jsonMode: false, local: false });
export const TOKEN_LIMIT_PARAMS = ['max_tokens', 'max_completion_tokens'];

// The reply text is a string, or (on some servers) a list of parts. Anything else is not a usable reply.
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('');
  return null;
}

// `baseUrl` is the part before `/chat/completions`, for example https://api.openai.com/v1. The key goes only to that
// address; redirects are refused so it cannot be forwarded elsewhere. `tokenLimitParam` exists because newer OpenAI
// models want `max_completion_tokens` where most compatible servers only know `max_tokens`.
export function createOpenAiCompatibleProvider({ apiKey, baseUrl, model, tokenLimitParam = 'max_tokens', fetchFn = fetch }) {
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  return {
    id: 'openai-compatible',
    defaultModel: model,
    capabilities: OPENAI_COMPATIBLE_CAPABILITIES,
    async complete(system, user, { signal, onUsage, model: askedModel, maxTokens, temperature } = {}) {
      const res = await fetchFn(url, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: askedModel ?? model,
          [tokenLimitParam]: maxTokens ?? 4096,
          ...(typeof temperature === 'number' ? { temperature } : {}),
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      });
      if (!res.ok) throw apiError(res.status);
      let data;
      try { data = await res.json(); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw unreadableReply();
      }
      const text = textOf(data?.choices?.[0]?.message?.content);
      if (text === null) throw unreadableReply();
      const u = data.usage;
      if (onUsage && Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens)) {
        onUsage({ inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens });
      }
      return text;
    },
  };
}
