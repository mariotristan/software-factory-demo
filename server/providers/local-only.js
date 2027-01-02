import { ProviderConfigError } from './common.js';

// Local-only mode: nothing this server sends may leave this computer. Two independent guards back that up:
//   1. a provider that is not marked `local` is refused when it is built (no key is read, no request is made), and
//   2. every request a provider makes goes through loopbackFetch, which refuses any address that is not this computer.
// Messages never repeat an address, a key or anything else taken from a request.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const isLoopbackUrl = (value) => {
  let url;
  try { url = new URL(typeof value === 'string' ? value : value?.url ?? String(value)); } catch { return false; }
  return (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname);
};

// Start-up option: the --local-only flag or FACTORY_LOCAL_ONLY set to 1 or true. Never read from the page.
export const localOnlyRequested = (argv = [], env = process.env) => argv.includes('--local-only') || /^(1|true)$/i.test(env.FACTORY_LOCAL_ONLY ?? '');

export const refusedHosted = () => new ProviderConfigError('Local-only mode is on, so hosted model providers are refused. Use the "ollama" provider, or start the server without --local-only.');

export function loopbackFetch(fetchFn = fetch) {
  return async (url, init) => {
    if (!isLoopbackUrl(url)) throw new Error('Local-only mode refused a request to an address that is not on this computer.');
    return fetchFn(url, init);
  };
}
