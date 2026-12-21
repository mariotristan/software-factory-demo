export const MODEL = 'claude-sonnet-5-5';

export function createLlm(apiKey, fetchFn = fetch) {
  return {
    async complete(system, user, { signal, onUsage, model, maxTokens, temperature } = {}) {
      const res = await fetchFn('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: model ?? MODEL,
          max_tokens: maxTokens ?? 4096,
          ...(typeof temperature === 'number' ? { temperature } : {}),
          system,
          messages: [{ role: 'user', content: user }],
        }),
      });
      if (!res.ok) throw new Error(`Model API error (HTTP ${res.status})`);
      const data = await res.json();
      if (onUsage && Number.isFinite(data.usage?.input_tokens) && Number.isFinite(data.usage?.output_tokens)) {
        onUsage({ inputTokens: data.usage.input_tokens, outputTokens: data.usage.output_tokens });
      }
      return data.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    },
  };
}
