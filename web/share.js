// Share a run as a link: the run is compressed into the part of the address after "#". That part is never
// sent to a server, so the link works on any static copy of this page, with no key and no back end.
export const MAX_LINK_CHARS = 60000;

const toB64Url = (bytes) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64Url = (text) => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

const MAX_RUN_BYTES = 2_000_000; // the same limit as opening a saved file; stops a tiny link that unpacks to something huge

async function pipe(bytes, stream, max = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel(); throw new Error('too big'); }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export async function encodeRun(bundle) {
  const json = new TextEncoder().encode(JSON.stringify(bundle));
  return toB64Url(await pipe(json, new CompressionStream('gzip')));
}

export async function decodeRun(text) {
  const bad = () => new Error('This link does not contain a run the factory can open.');
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) throw bad();
  try {
    const json = await pipe(fromB64Url(text), new DecompressionStream('gzip'), MAX_RUN_BYTES);
    return JSON.parse(new TextDecoder().decode(json));
  } catch { throw bad(); }
}

export async function shareUrl(bundle, pageUrl) {
  const text = await encodeRun(bundle);
  if (text.length > MAX_LINK_CHARS) throw new Error('This run is too large for a link. Use "Save this run" and send the file instead.');
  const base = String(pageUrl).split('#')[0].split('?')[0];
  return `${base}#run=${text}`;
}

export const runFromHash = (hash) => /^#run=([A-Za-z0-9_-]+)$/.exec(hash ?? '')?.[1] ?? null;
