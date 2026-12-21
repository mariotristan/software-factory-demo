import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avatarPosition, avatarHtml, STAGE_NAMES, TEAM } from '../avatars.js';
import { STAGE_IDS } from '../state.js';

test('avatarPosition maps each stage to its tile', () => {
  assert.deepEqual(avatarPosition('requirement'), { x: '0%', y: '0%' });
  assert.deepEqual(avatarPosition('planner'), { x: '50%', y: '0%' });
  assert.deepEqual(avatarPosition('coder'), { x: '100%', y: '0%' });
  assert.deepEqual(avatarPosition('tester'), { x: '0%', y: '100%' });
  assert.deepEqual(avatarPosition('security'), { x: '50%', y: '100%' });
  assert.deepEqual(avatarPosition('deployer'), { x: '100%', y: '100%' });
});

test('avatarPosition returns null for an unknown stage', () => {
  for (const s of ['nope', '', undefined, '__proto__', 'constructor']) assert.equal(avatarPosition(s), null, String(s));
});

test('avatarHtml is decorative and carries the position', () => {
  const html = avatarHtml('coder', 'sm');
  assert.match(html, /aria-hidden="true"/);
  assert.match(html, /class="avatar sm"/);
  assert.match(html, /background-position:100% 0%/);
});

test('avatarHtml returns an empty string for an unknown stage', () => assert.equal(avatarHtml('nope', 'sm'), ''));

test('avatarHtml never injects the class name unescaped', () => {
  const html = avatarHtml('coder', '"><script>alert(1)</script>');
  assert.equal(html.includes('<script'), false);
  assert.match(html, /^<span class="avatar [^"]*" style="[^"]*" aria-hidden="true"><\/span>$/, 'still a single well-formed tag');
});

test('TEAM lists the six stages in pipeline order with a name and a role', () => {
  assert.deepEqual(TEAM.map((t) => t.stage), STAGE_IDS);
  for (const t of TEAM) {
    assert.ok(t.name.length > 0 && t.role.length > 10, t.stage);
  }
});

test('STAGE_NAMES covers every stage id', () => {
  for (const id of STAGE_IDS) assert.ok(STAGE_NAMES[id], id);
  assert.equal(STAGE_NAMES.requirement, 'Request');
});

import { statSync } from 'node:fs';

test('the sprite sheet is small enough for a fast first load', () => {
  const size = statSync(new URL('../assets/ai-agent-sprites.webp', import.meta.url)).size;
  assert.ok(size < 60_000, `sprite sheet is ${size} bytes`);
});
