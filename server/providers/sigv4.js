// AWS Signature Version 4, for the one provider that needs it (Bedrock). Decision D1 on #74: a small tested module
// instead of the AWS SDK, so the runtime stays dependency-free. It is tested against AWS's published test suite
// (server/test/fixtures/sigv4). It signs one request; it does not read profiles, files or the network.
import { createHash, createHmac } from 'node:crypto';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

// RFC 3986: everything except A-Z a-z 0-9 - _ . ~ is percent-encoded (encodeURIComponent leaves ! ' ( ) * alone).
const encode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// For services other than S3 the path is encoded once more, so "%3A" on the wire is "%253A" in the canonical request.
export function canonicalPath(pathname) {
  const merged = pathname.replace(/\/{2,}/g, '/') || '/';
  return merged.split('/').map(encode).join('/');
}

export function canonicalQuery(searchParams) {
  return [...searchParams.entries()].map(([k, v]) => [encode(k), encode(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
}

// Returns the headers to send: the ones given, plus host, x-amz-date, x-amz-security-token (when there is a session
// token) and authorization. `headers` are signed as given (a list of values is a repeated header), so send exactly these.
export function signRequest({ method, url, headers = {}, body = '', region, service, accessKeyId, secretAccessKey, sessionToken, now = new Date() }) {
  const u = new URL(url);
  // The path exactly as written in `url` (the URL parser would percent-encode it first, and it is encoded here).
  const rawPath = url.match(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i)?.[1] || '/';
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, ''); // 20150830T123600Z
  const dateStamp = amzDate.slice(0, 8);
  const all = { ...headers, host: u.host, 'x-amz-date': amzDate, ...(sessionToken ? { 'x-amz-security-token': sessionToken } : {}) };
  // Names lower-cased and sorted; values trimmed with runs of spaces collapsed; repeated names joined with a comma.
  const grouped = new Map();
  for (const [k, v] of Object.entries(all)) {
    const name = k.toLowerCase();
    grouped.set(name, [...(grouped.get(name) ?? []), ...[].concat(v).map((x) => String(x).trim().replace(/\s+/g, ' '))]); // a list is a repeated header
  }
  const names = [...grouped.keys()].sort();
  const canonicalHeaders = names.map((n) => `${n}:${grouped.get(n).join(',')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [method.toUpperCase(), canonicalPath(rawPath), canonicalQuery(u.searchParams), canonicalHeaders, signedHeaders, sha256(body)].join('\n');
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(stringToSign).digest('hex');
  return {
    headers: { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` },
    canonicalRequest,
    stringToSign,
  };
}
