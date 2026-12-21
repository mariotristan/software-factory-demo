import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_THEME, contrast, validateTheme } from '../theme.js';

test('contrast follows the WCAG formula', () => {
  assert.equal(contrast('#000000', '#ffffff').toFixed(1), '21.0');
  assert.equal(contrast('#ffffff', '#ffffff'), 1);
  assert.ok(contrast('#0C62FB', '#ffffff') >= 4.5, 'the default blue passes on white');
});

test('an empty or missing theme gives the defaults', () => {
  assert.deepEqual(validateTheme(undefined).theme, DEFAULT_THEME);
  assert.deepEqual(validateTheme({}).theme, DEFAULT_THEME);
  assert.deepEqual(validateTheme({}).problems, []);
});

test('a good theme is accepted and merged over the defaults', () => {
  const { theme, problems } = validateTheme({ name: 'Acme Orders', tagline: 'Ship faster.', colors: { primary: '#0B5FA5', dark: '#0A2A4A' }, logo: 'assets/acme.svg', requests: ['Add refunds.', 'Add gift cards.'] });
  assert.deepEqual(problems, []);
  assert.equal(theme.name, 'Acme Orders');
  assert.equal(theme.colors.primary, '#0B5FA5');
  assert.equal(theme.colors.accent, DEFAULT_THEME.colors.accent, 'untouched colours keep their default');
  assert.equal(theme.logo, 'assets/acme.svg');
  assert.deepEqual(theme.requests, ['Add refunds.', 'Add gift cards.']);
});

test('a colour that is not readable on white is refused, with a reason, and the default is kept', () => {
  const { theme, problems } = validateTheme({ colors: { primary: '#ffee00', dark: 'red' } });
  assert.equal(theme.colors.primary, DEFAULT_THEME.colors.primary);
  assert.equal(theme.colors.dark, DEFAULT_THEME.colors.dark);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /primary.*contrast/i);
  assert.match(problems[1], /dark.*hex/i);
});

test('logos must be a relative image file in the page folder', () => {
  for (const bad of ['https://evil.example/x.svg', '//evil.example/x.svg', 'javascript:alert(1)', '../x.svg', 'assets/x.exe', '/etc/passwd', 'data:image/svg+xml,<svg/>', 'assets/a b.svg']) {
    const { theme, problems } = validateTheme({ logo: bad });
    assert.equal(theme.logo, DEFAULT_THEME.logo, bad);
    assert.equal(problems.length, 1, bad);
  }
});

test('text is length-limited and requests are capped at four', () => {
  const { theme, problems } = validateTheme({ name: 'x'.repeat(61), tagline: 'y'.repeat(201), requests: ['a', 'b', 'c', 'd', 'e', 7, ''] });
  assert.equal(theme.name, DEFAULT_THEME.name);
  assert.equal(theme.tagline, DEFAULT_THEME.tagline);
  assert.deepEqual(theme.requests, ['a', 'b', 'c', 'd']);
  assert.ok(problems.length >= 2);
});

test('anything that is not an object is ignored', () => {
  for (const v of [null, 5, 'x', []]) assert.deepEqual(validateTheme(v).theme, DEFAULT_THEME);
});

test('the shipped web/theme.json is valid and is the default theme', () => {
  const file = JSON.parse(readFileSync(new URL('../theme.json', import.meta.url), 'utf8'));
  const { theme, problems } = validateTheme(file);
  assert.deepEqual(problems, []);
  assert.deepEqual(theme, DEFAULT_THEME);
});
