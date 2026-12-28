import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { signRequest, canonicalPath } from '../providers/sigv4.js';

// AWS's published SigV4 test suite (server/test/fixtures/sigv4, with its licence). Each case has the request (.req),
// the expected canonical request (.creq), string to sign (.sts) and Authorization header (.authz). The suite signs
// with the example credentials below, region us-east-1 and service "service".
const DIR = new URL('./fixtures/sigv4/', import.meta.url);
const CREDS = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service' };

function parseRequest(text) {
  const [head, ...rest] = text.split('\n\n');
  const lines = head.split('\n');
  const [method, path] = lines.shift().split(' ');
  const headers = [];
  for (const line of lines) {
    if (/^\s/.test(line)) headers[headers.length - 1][1] += `\n${line}`; // a folded continuation of the previous header
    else { const i = line.indexOf(':'); headers.push([line.slice(0, i), line.slice(i + 1)]); }
  }
  return { method, path, headers, body: rest.join('\n\n') };
}

const cases = readdirSync(DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

test('the test suite is present', () => assert.ok(cases.length >= 15, `found ${cases.length} cases`));

for (const name of cases) {
  test(`SigV4 test suite: ${name}`, () => {
    const read = (ext) => readFileSync(new URL(`${name}/${name}.${ext}`, DIR), 'utf8');
    const req = parseRequest(read('req'));
    const host = req.headers.find(([k]) => k.toLowerCase() === 'host')[1];
    const date = req.headers.find(([k]) => k.toLowerCase() === 'x-amz-date')[1];
    // host and x-amz-date are added by the signer; every other header is signed as given (repeats stay in order)
    const others = req.headers.filter(([k]) => !['host', 'x-amz-date'].includes(k.toLowerCase()));
    const headers = {};
    for (const [k, v] of others) headers[k] = [...(headers[k] ?? []), v]; // repeats stay in order, as a list
    // this case is signed with a session token, whose value is in the expected canonical request
    const sessionToken = name === 'get-vanilla-with-session-token' ? read('creq').match(/x-amz-security-token:(.*)/)[1] : undefined;
    const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`;
    const out = signRequest({ method: req.method, url: `https://${host.trim()}${req.path}`, headers, body: req.body, ...CREDS, sessionToken, now: new Date(iso) });
    assert.equal(out.canonicalRequest, read('creq'));
    assert.equal(out.stringToSign, read('sts'));
    const expected = read('authz');
    assert.equal(out.headers.authorization, expected);
  });
}

test('a path written as it goes on the wire is encoded once more (a model id with a colon)', () => {
  assert.equal(canonicalPath('/model/anthropic.claude-3-sonnet-20240229-v1%3A0/converse'), '/model/anthropic.claude-3-sonnet-20240229-v1%253A0/converse');
  assert.equal(canonicalPath('/example space/'), '/example%20space/');
  assert.equal(canonicalPath('//a//b'), '/a/b');
});

test('a session token is sent and signed, and no secret appears in what comes back', () => {
  const out = signRequest({ method: 'POST', url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/m/converse', headers: { 'content-type': 'application/json' }, body: '{}', region: 'us-east-1', service: 'bedrock', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'SECRET-ACCESS-KEY', sessionToken: 'TOKEN-VALUE', now: new Date('2026-12-27T12:00:00Z') });
  assert.equal(out.headers['x-amz-security-token'], 'TOKEN-VALUE');
  assert.match(out.headers.authorization, /SignedHeaders=content-type;host;x-amz-date;x-amz-security-token,/);
  assert.equal(out.headers['x-amz-date'], '20261227T120000Z');
  assert.ok(!JSON.stringify(out).includes('SECRET-ACCESS-KEY'));
});
