import { createChatCompletionsProvider, OPENAI_COMPATIBLE_CAPABILITIES } from './openai-compatible.js';

export const AZURE_OPENAI_CAPABILITIES = OPENAI_COMPATIBLE_CAPABILITIES;
export const AUTH_SCHEMES = ['api-key', 'bearer'];

// Azure OpenAI speaks the same chat completions format as 27b; only the address and the credential header differ.
// The address is {endpoint}/openai/deployments/{deployment}/chat/completions?api-version={apiVersion}. `auth` says how
// the credential is sent: 'api-key' (an Azure OpenAI key) or 'bearer' (a Microsoft Entra access token). Either way it
// is read from an environment variable by the caller. The deployment name stands in for the model.
export function createAzureOpenAiProvider({ apiKey, endpoint, deployment, apiVersion, auth = 'api-key', tokenLimitParam, fetchFn = fetch }) {
  const url = `${endpoint.replace(/\/+$/, '')}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
  return createChatCompletionsProvider({
    id: 'azure-openai', url,
    headers: auth === 'bearer' ? { authorization: `Bearer ${apiKey}` } : { 'api-key': apiKey },
    model: deployment, tokenLimitParam, fetchFn,
  });
}
