// Usage: npm run verify-audit <file>        checks the hash chain (and the signature if AUDIT_SIGNING_KEY is set)
//        npm run sign-audit <file>          adds a signature using AUDIT_SIGNING_KEY (never read from a file)
import { readFile, writeFile } from 'node:fs/promises';
import { verifyAudit, signBundle } from '../web/chain.js';

const sign = process.argv[2] === '--sign';
const file = process.argv[sign ? 3 : 2];
const key = process.env.AUDIT_SIGNING_KEY || '';
if (!file) { console.error('Usage: npm run verify-audit <file>'); process.exit(2); }
let bundle;
try { bundle = JSON.parse(await readFile(file, 'utf8')); } catch (e) { console.error(`Cannot read ${file}: ${e.message}`); process.exit(2); }
if (sign) {
  if (!key) { console.error('Set AUDIT_SIGNING_KEY in the environment to sign.'); process.exit(2); }
  const r = await verifyAudit(bundle);
  if (!r.ok) { console.error(`Not signed: ${r.message}`); process.exit(1); }
  await writeFile(file, `${JSON.stringify(await signBundle(bundle, key), null, 2)}\n`);
  console.log(`Signed ${file}.`);
} else {
  const r = await verifyAudit(bundle, key);
  (r.ok ? console.log : console.error)(r.message);
  process.exit(r.ok ? 0 : 1);
}
