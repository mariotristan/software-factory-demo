import { apiError, unreadableReply, capabilities } from './common.js';

export const ANTHROPIC_MODEL = 'claude-sonnet-5-5';
export const ANTHROPIC_CAPABILITIES = capabilities({ replyFormat: 'json', jsonMode: false, local: false });
const DEFAULT_BASE_URL = 'https://api.anthropic.com';

// `baseUrl` exists so tests can point the provider at a fake server. It is not a setting: factory.config.json cannot
// change it, so a key can only ever be sent to Anthropic.
export function createAnthropicProvider({ apiKey, fetchFn = fetch, baseUrl = DEFAULT_BASE_URL }) {
  return {
    id: 'anthropic',
    defaultModel: ANTHROPIC_MODEL,
    capabilities: ANTHROPIC_CAPABILITIES,
    async complete(system, user, { signal, onUsage, model, maxTokens, temperature } = {}) {
      const res = await fetchFn(`${baseUrl}/v1/messages`, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: model ?? ANTHROPIC_MODEL,
          max_tokens: maxTokens ?? 4096,
          ...(typeof temperature === 'number' ? { temperature } : {}),
          system,
          messages: [{ role: 'user', content: user }],
        }),
      });
      if (!res.ok) throw apiError(res.status);
      let data;
      try { data = await res.json(); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw unreadableReply();
      }
      if (!Array.isArray(data?.content)) throw unreadableReply();
      if (onUsage && Number.isFinite(data.usage?.input_tokens) && Number.isFinite(data.usage?.output_tokens)) {
        onUsage({ inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens });
      }
      return data.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    },
  };
}
