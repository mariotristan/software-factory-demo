// Read-aloud for the narrator. Browsers differ a lot here, so the rules are kept in one small, tested place.
//  - Chromium-based browsers report no voices at first and announce them later (a `voiceschanged` event);
//    checked in Edge: 0 voices at load, 180 a moment later. So "no voices yet" must not hide the option for good.
//  - Some browsers drop an utterance that nothing refers to, so the current one is kept in a variable.
//  - A browser stuck in the paused state says nothing until it is resumed.

// The voice that best matches the page language: same language and region, then same language, else the browser default.
export function pickVoice(voices, lang) {
  const list = Array.from(voices || []);
  if (!list.length) return null;
  const want = String(lang || '').toLowerCase();
  const base = want.split('-')[0];
  const score = (v) => {
    const l = String(v.lang || '').toLowerCase().replace('_', '-');
    return (l === want ? 4 : base && l.split('-')[0] === base ? 2 : 0) + (v.localService ? 1 : 0);
  };
  const best = [...list].sort((a, b) => score(b) - score(a))[0];
  return score(best) >= 2 ? best : null; // no voice for this language: let the browser choose
}

// `synth` is window.speechSynthesis and `Utterance` is SpeechSynthesisUtterance (both passed in so tests can fake them).
export function createSpeaker(synth, Utterance, { lang = 'en' } = {}) {
  let current = null;
  const supported = Boolean(synth && Utterance);
  return {
    supported,
    // The language to speak in (a BCP 47 tag such as es-ES); takes effect from the next sentence.
    setLang(next) { if (next) lang = next; },
    get lang() { return lang; },
    // True once the browser has at least one voice to read with.
    ready: () => supported && synth.getVoices().length > 0,
    speak(text, { rate = 1 } = {}) {
      if (!supported || !text) return false;
      synth.cancel();
      if (synth.paused) synth.resume();
      const u = new Utterance(text);
      u.rate = Math.min(1.6, Math.max(0.5, rate));
      u.lang = lang;
      const voice = pickVoice(synth.getVoices(), lang);
      if (voice) u.voice = voice;
      u.onend = u.onerror = () => { if (current === u) current = null; };
      current = u; // keep a reference until it has finished
      synth.speak(u);
      return true;
    },
    stop() {
      current = null;
      if (supported) synth.cancel();
    },
    // Calls `fn` now and again whenever the browser reports its voices (they often arrive late).
    onVoices(fn) {
      if (!supported) return;
      fn(this.ready());
      synth.addEventListener?.('voiceschanged', () => fn(this.ready()));
    },
  };
}
