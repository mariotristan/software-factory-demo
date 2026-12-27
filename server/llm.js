// Kept so existing imports keep working (scripts/record.js, tests). The Anthropic client now lives in
// server/providers/anthropic.js; new code should use createProvider from server/providers/index.js.
import { createAnthropicProvider, ANTHROPIC_MODEL } from './providers/anthropic.js';

export const MODEL = ANTHROPIC_MODEL;

export function createLlm(apiKey, fetchFn = fetch) {
  return createAnthropicProvider({ apiKey, fetchFn });
}
