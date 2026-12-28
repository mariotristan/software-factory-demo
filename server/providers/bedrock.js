import { apiError, unreadableReply, capabilities, ProviderConfigError } from './common.js';
import { signRequest } from './sigv4.js';

export const BEDROCK_CAPABILITIES = capabilities({ replyFormat: 'json', jsonMode: false, local: false });
export const AUTH_MODES = ['sigv4', 'api-key'];
// A region such as us-east-1, eu-central-2 or us-gov-west-1. The address is built from it, so it is checked strictly.
export const REGION = /^(us|eu|ap|ca|sa|me|af|il|mx)(-[a-z]+)+-\d$/;
// A model id or inference profile id (anthropic.claude-3-5-haiku-20241022-v1:0, us.amazon.nova-lite-v1:0) or an ARN.
export const MODEL_ID = /^[A-Za-z0-9._:/-]{1,2048}$/;

// The credentials come from the standard AWS variables, never from a file in the repo or from the page. `sigv4`
// signs each request with an access key; `api-key` sends a Bedrock API key as a bearer token. Profiles and SSO are not
// read: turn them into variables with the AWS CLI (see the README). Names of variables only, never values, in messages.
export function credentialsFromEnv(auth, env) {
  if (auth === 'api-key') {
    if (!env.AWS_BEARER_TOKEN_BEDROCK) throw new ProviderConfigError('Live mode needs the environment variable AWS_BEARER_TOKEN_BEDROCK (provider "bedrock", auth "api-key").', { missingEnv: 'AWS_BEARER_TOKEN_BEDROCK' });
    return { mode: 'api-key', token: env.AWS_BEARER_TOKEN_BEDROCK };
  }
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) {
    if (!env[name]) throw new ProviderConfigError('Live mode needs the environment variables AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (provider "bedrock"). AWS_SESSION_TOKEN is used too when set.', { missingEnv: name });
  }
  return { mode: 'sigv4', accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || undefined };
}

// Calls the Converse API: POST https://bedrock-runtime.{region}.amazonaws.com/model/{model}/converse. The address is built
// from the region only, so the credentials can only go to Bedrock. `baseUrl` and `now` exist so tests can use a fake
// server and a fixed clock; they are not settings.
export function createBedrockProvider({ region, model, credentials, fetchFn = fetch, baseUrl = `https://bedrock-runtime.${region}.amazonaws.com`, now = () => new Date() }) {
  return {
    id: 'bedrock',
    defaultModel: model,
    capabilities: BEDROCK_CAPABILITIES,
    async complete(system, user, { signal, onUsage, model: askedModel, maxTokens, temperature } = {}) {
      const url = `${baseUrl}/model/${encodeURIComponent(askedModel ?? model)}/converse`;
      const body = JSON.stringify({
        system: [{ text: system }],
        messages: [{ role: 'user', content: [{ text: user }] }],
        inferenceConfig: { maxTokens: maxTokens ?? 4096, ...(typeof temperature === 'number' ? { temperature } : {}) },
      });
      const base = { 'content-type': 'application/json' };
      const headers = credentials.mode === 'api-key'
        ? { ...base, authorization: `Bearer ${credentials.token}` }
        : signRequest({ method: 'POST', url, headers: base, body, region, service: 'bedrock', ...credentials, now: now() }).headers;
      const res = await fetchFn(url, { method: 'POST', signal, redirect: 'error', headers, body });
      if (!res.ok) throw apiError(res.status);
      let data;
      try { data = await res.json(); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        throw unreadableReply();
      }
      const blocks = data?.output?.message?.content;
      if (!Array.isArray(blocks)) throw unreadableReply();
      const u = data.usage;
      if (onUsage && Number.isFinite(u?.inputTokens) && Number.isFinite(u?.outputTokens)) onUsage({ inputTokens: u.inputTokens, outputTokens: u.outputTokens });
      return blocks.filter((b) => typeof b?.text === 'string').map((b) => b.text).join('');
    },
  };
}
