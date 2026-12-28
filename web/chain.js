// Hash chain over audit entries. Shared by the browser (export) and Node (scripts/verify-audit.js).
// Uses Web Crypto, which exists in both, so there is no build step and no dependency.
// Generic: an entry is any JSON object; its type does not matter.
export const GENESIS = '0'.repeat(64);
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// JSON with sorted keys, so the same entry always hashes the same.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const hashEntry = (prev, entry) => sha256(`${prev}\n${canonical(entry)}`);

// Adds prev and hash to every entry. Returns { entries, finalHash }.
export async function chainEntries(rows) {
  const entries = [];
  let prev = GENESIS;
  for (const row of rows) {
    const { prev: _p, hash: _h, ...body } = row;
    const hash = await hashEntry(prev, body);
    entries.push({ ...body, prev, hash });
    prev = hash;
  }
  return { entries, finalHash: prev };
}

async function hmac(key, text) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(text)));
}

// Optional: HMAC-SHA-256 of the final hash with a key the caller read from the environment.
export async function signBundle(bundle, key) {
  if (!key) throw new Error('A signing key is required');
  return { ...bundle, signature: { algorithm: 'HMAC-SHA-256', value: await hmac(key, bundle.finalHash) } };
}

// A bundle with its entries chained and its final hash recorded.
export async function sealAudit(bundle) {
  return { ...bundle, ...(await chainEntries(bundle.entries)) };
}

// Returns { ok, message, index?, signed? }. index is the 1-based position of the first bad entry.
export async function verifyAudit(bundle, key) {
  const bad = (index, message) => ({ ok: false, index, message });
  if (!bundle || bundle.format !== 'software-factory-audit' || !Array.isArray(bundle.entries)) return { ok: false, message: 'Not an audit trail file.' };
  if (typeof bundle.finalHash !== 'string') return { ok: false, message: 'The file has no final hash, so it was not sealed.' };
  let prev = GENESIS;
  for (const [i, e] of bundle.entries.entries()) {
    const n = i + 1;
    if (!e || typeof e !== 'object' || typeof e.hash !== 'string' || typeof e.prev !== 'string') return bad(n, `Entry ${n} has no hash: it was added or changed.`);
    if (e.prev !== prev) return bad(n, `Entry ${n} does not follow the one before it: an entry was removed, added or reordered here.`);
    const { prev: p, hash, ...body } = e;
    if (hash !== await hashEntry(p, body)) return bad(n, `Entry ${n} was changed (its content does not match its hash).`);
    prev = hash;
  }
  if (prev !== bundle.finalHash) return bad(bundle.entries.length + 1, `The trail ends after entry ${bundle.entries.length} but the final hash says more came after it: entries were removed from the end.`);
  const sig = bundle.signature;
  if (key) {
    if (!sig) return { ok: false, message: 'A signing key is set but the file is not signed.' };
    if (sig.value !== await hmac(key, bundle.finalHash)) return { ok: false, message: 'The signature does not match: wrong key, or the final hash was replaced.' };
    return { ok: true, signed: true, message: `ok: ${bundle.entries.length} entries, chain intact, signature valid.` };
  }
  return { ok: true, signed: false, message: `ok: ${bundle.entries.length} entries, chain intact.${sig ? ' The file is signed; set AUDIT_SIGNING_KEY to check the signature.' : ''}` };
}
