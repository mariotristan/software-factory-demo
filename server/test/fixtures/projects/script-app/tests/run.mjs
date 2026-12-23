import assert from 'node:assert/strict';
import { greet } from '../lib/greet.mjs';
import { readdirSync } from 'node:fs';

assert.equal(greet('Ana'), 'Hello, Ana!');
// every other *.check.mjs file the agents add is run too
for (const f of readdirSync(new URL('.', import.meta.url)).filter((n) => n.endsWith('.check.mjs'))) await import(new URL(f, import.meta.url));
console.log('script tests ok');
