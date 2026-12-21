export const MODEL = 'claude-sonnet-5-5';

export function createLlm(apiKey, fetchFn = fetch) {
  return {
    async complete(system, user, { signal } = {}) {
      const res = await fetchFn('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 4096,
          system,
          messages: [{ role: 'user', content: user }],
        }),
      });
      if (!res.ok) throw new Error(`Model API error (HTTP ${res.status})`);
      const data = await res.json();
      return data.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    },
  };
}
