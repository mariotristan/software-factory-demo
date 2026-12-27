// Pieces every provider shares, so all of them fail and describe themselves the same way.

// A problem with the provider settings or the environment (a missing key variable, a bad value). `missingEnv` names
// the variable when that is the problem; it is a variable name, never a value.
export class ProviderConfigError extends Error {
  constructor(message, { missingEnv } = {}) {
    super(message);
    this.name = 'ProviderConfigError';
    if (missingEnv) this.missingEnv = missingEnv;
  }
}

// The one error shape for a failed model call. It carries the HTTP status and nothing else: never a key, a header
// or any part of the response body, because those can end up in logs, saved runs and the page.
export const apiError = (status) => new Error(`Model API error (HTTP ${status})`);
export const unreadableReply = () => new Error('Model API error (unreadable reply)');

export const REPLY_FORMATS = ['json', 'blocks'];

// What a provider can do, read by features that change behaviour per provider:
//   replyFormat: how code-writing agents are asked to reply ('json' today; 'blocks' is added by the file-block format)
//   jsonMode:    the provider can be told to return valid JSON
//   local:       calls stay on this computer and have no per-token price
export const capabilities = ({ replyFormat = 'json', jsonMode = false, local = false } = {}) => Object.freeze({ replyFormat, jsonMode, local });
