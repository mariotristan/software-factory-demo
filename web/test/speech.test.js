import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickVoice, createSpeaker } from '../speech.js';

const v = (name, lang, localService = false) => ({ name, lang, localService });

test('pickVoice prefers the same language and region, and a local voice on a tie', () => {
  const voices = [v('a', 'en-GB'), v('b', 'en-US'), v('c', 'es-ES'), v('d', 'en-US', true)];
  assert.equal(pickVoice(voices, 'en-US').name, 'd');
  assert.equal(pickVoice(voices, 'en').name, 'd'); // same language, local first
  assert.equal(pickVoice(voices, 'es').name, 'c');
});

test('pickVoice returns null when no voice fits, so the browser default is used', () => {
  assert.equal(pickVoice([v('a', 'fr-FR')], 'en'), null);
  assert.equal(pickVoice([], 'en'), null);
  assert.equal(pickVoice(undefined, 'en'), null);
});

function fakeSynth({ voices = [], paused = false } = {}) {
  const calls = [];
  const listeners = {};
  return {
    calls, paused, voices,
    getVoices() { return this.voices; },
    cancel() { calls.push('cancel'); },
    resume() { calls.push('resume'); this.paused = false; },
    speak(u) { calls.push(`speak:${u.text}`); this.last = u; },
    addEventListener(name, fn) { listeners[name] = fn; },
    fire(name) { listeners[name]?.(); },
  };
}
class FakeUtterance { constructor(text) { this.text = text; } }

test('speak cancels earlier speech, sets language, rate and a matching voice', () => {
  const synth = fakeSynth({ voices: [v('x', 'en-US', true)] });
  const s = createSpeaker(synth, FakeUtterance, { lang: 'en' });
  assert.equal(s.speak('Hello', { rate: 2 }), true);
  assert.deepEqual(synth.calls, ['cancel', 'speak:Hello']);
  assert.equal(synth.last.lang, 'en');
  assert.equal(synth.last.rate, 1.6); // capped
  assert.equal(synth.last.voice.name, 'x');
});

test('speak resumes a browser stuck in the paused state', () => {
  const synth = fakeSynth({ paused: true });
  createSpeaker(synth, FakeUtterance).speak('Hi');
  assert.deepEqual(synth.calls, ['cancel', 'resume', 'speak:Hi']);
});

test('speak ignores empty text and an unsupported browser', () => {
  const synth = fakeSynth();
  assert.equal(createSpeaker(synth, FakeUtterance).speak(''), false);
  const none = createSpeaker(undefined, undefined);
  assert.equal(none.supported, false);
  assert.equal(none.speak('Hi'), false);
  assert.equal(none.ready(), false);
  none.stop(); // does nothing, does not throw
});

test('voices that arrive late (voiceschanged) are reported to the caller', () => {
  const synth = fakeSynth();
  const s = createSpeaker(synth, FakeUtterance);
  const seen = [];
  s.onVoices((ready) => seen.push(ready));
  synth.voices = [v('x', 'en-US')];
  synth.fire('voiceschanged');
  assert.deepEqual(seen, [false, true]);
});
