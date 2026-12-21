import test from 'node:test';
import assert from 'node:assert/strict';
import { toTeam } from '../panel.js';

test('going back to the team clears the selection and stops auto-follow from reselecting', () => {
  assert.deepEqual(toTeam(), { selected: null, intro: null, pinned: true });
});
