import { loadRecording, replay } from './player.js';
import { STAGE_IDS, initialState, reduce } from './state.js';
import { typedSlice, parseTestSummary, progressFraction } from './motion.js';
import { captionFor } from './captions.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const RECORDING_URL = params.get('rec') || 'recordings/fixture.json';

let state = initialState();
let running = false;
let selected = null;
let abort = null;
let gateResolver = null;
let currentMode = 'recorded';
let motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const startedAt = new Map(); // item id -> performance.now() when it arrived, drives typing and ticking
let raf = 0;
let captionShown = null;
let lastPanelHtml = '';

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const STATUS_TEXT = { idle: 'waiting', running: 'working…', done: 'done', failed: 'failed', waiting: 'needs you' };

function showMessage(text) {
  $('message').hidden = !text;
  $('message').textContent = text || '';
}

const speedFactor = () => Number($('speed').value) || 1;
const cps = () => (motion ? 90 * speedFactor() : 0);
const elapsed = (id) => (startedAt.has(id) ? performance.now() - startedAt.get(id) : Infinity);

// Returns { html, animating } for one output block; `id` keys its start time.
function renderOutput(o, id) {
  if (o.kind === 'tests') {
    const sum = parseTestSummary(o.content);
    if (sum) {
      const total = sum.passed + sum.failed;
      const shown = typedSlice('.'.repeat(total), elapsed(id), (motion ? 7 : 0) * speedFactor()).length;
      const ticks = Array.from({ length: total }, (_, k) => {
        const kind = k >= shown ? 'pending' : k < sum.passed ? 'pass' : 'fail';
        return `<span class="tick ${kind}"></span>`;
      }).join('');
      return { html: `<div><span class="kind">tests</span><div class="ticks" aria-label="${esc(o.content)}">${ticks}</div><pre>${esc(o.content)}</pre></div>`, animating: shown < total };
    }
  }
  const text = typedSlice(o.content, elapsed(id), cps());
  const animating = text.length < o.content.length;
  const caret = animating ? '<span class="caret"></span>' : '';
  if (o.kind === 'diff') {
    const lines = text.split('\n').map((l) => {
      const c = l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '';
      return `<span class="${c}">${esc(l) || ' '}</span>`;
    });
    return { html: `<div><span class="kind">diff</span><pre>${lines.join('')}${caret}</pre></div>`, animating };
  }
  return { html: `<div><span class="kind">${esc(o.kind)}</span><pre>${esc(text)}${caret}</pre></div>`, animating };
}

const items = {}; // stage id -> <li>
function buildTimeline() {
  $('timeline').innerHTML = STAGE_IDS.map((id) =>
    `<li data-id="${id}"><button data-stage="${id}"><span class="name">${id}</span><span class="st"></span></button></li>`).join('');
  for (const li of $('timeline').children) items[li.dataset.id] = li;
}

function placeToken() {
  const token = $('token');
  const statuses = STAGE_IDS.map((id) => state.stages[id].status);
  const started = statuses.some((s) => s !== 'idle') || state.outcome;
  if (!started) { token.classList.add('idle'); return; }
  let at = statuses.findIndex((s) => s === 'running' || s === 'waiting');
  if (at < 0) at = Math.max(0, statuses.lastIndexOf('done'));
  const li = items[STAGE_IDS[at]];
  const x = li.offsetLeft + li.offsetWidth / 2 - token.offsetWidth / 2;
  const y = li.offsetTop - token.offsetHeight - 10;
  const first = token.classList.contains('idle');
  if (first) token.style.transition = 'none';
  token.style.transform = `translate(${x}px, ${y}px)`;
  const fixing = !state.outcome && statuses[STAGE_IDS.indexOf('coder')] === 'running' && statuses[STAGE_IDS.indexOf('tester')] === 'failed';
  token.textContent = { deployed: 'Shipped', rejected: 'Stopped', failed: 'Stopped' }[state.outcome] || (fixing ? 'Fixing' : 'Request');
  token.classList.toggle('fixing', fixing);
  token.classList.toggle('shipped', state.outcome === 'deployed');
  token.classList.toggle('stopped', state.outcome === 'rejected' || state.outcome === 'failed');
  if (first) { void token.offsetWidth; token.style.transition = ''; token.classList.remove('idle'); }
}

function renderCaption() {
  const info = selected ? captionFor(state.stages, selected) : null;
  $('caption').hidden = !info;
  if (info && captionShown !== info) {
    $('caption').innerHTML = `<p><strong>What's happening.</strong> ${esc(info.what)}</p><p><strong>Why it matters.</strong> ${esc(info.why)}</p>`;
  }
  captionShown = info;
}

function render() {
  for (const id of STAGE_IDS) {
    const st = state.stages[id].status;
    items[id].className = [st, id === selected ? 'selected' : ''].join(' ').trim();
    items[id].querySelector('.st').textContent = STATUS_TEXT[st];
  }
  $('track-fill').style.width = `${progressFraction(STAGE_IDS.map((id) => state.stages[id].status)) * 100}%`;
  placeToken();
  renderCaption();

  let animating = false;
  const s = selected && state.stages[selected];
  if (s) {
    $('panel-title').textContent = `${selected[0].toUpperCase()}${selected.slice(1)} agent`;
    const logs = s.logs.map((l, i) => {
      const text = typedSlice(l, elapsed(`${selected}:log:${i}`), cps());
      if (text.length < l.length) animating = true;
      return `<li>${esc(text)}${text.length < l.length ? '<span class="caret"></span>' : ''}</li>`;
    });
    const outs = s.outputs.map((o, i) => {
      const r = renderOutput(o, `${selected}:out:${i}`);
      if (r.animating) animating = true;
      return r.html;
    });
    let html = (logs.length ? `<ul class="log">${logs.join('')}</ul>` : '') + outs.join('') || '<p class="muted">Nothing yet.</p>';
    if (state.outcome) {
      const text = { deployed: 'Deployed to staging.', rejected: 'You stopped the deploy. Nothing shipped.', failed: 'The run stopped before deploy. Nothing shipped.' }[state.outcome];
      html += `<p class="outcome">${text}</p>`;
    }
    if (html !== lastPanelHtml) { $('panel-body').innerHTML = html; lastPanelHtml = html; }
  }
  $('gate').hidden = state.gate !== 'waiting';
  $('m-cycle').textContent = state.metrics ? state.metrics.cycleSeconds : '—';
  $('m-fixes').textContent = state.metrics ? state.metrics.fixes : '—';
  $('m-checks').textContent = state.metrics ? `${state.metrics.checksPassed}/${state.metrics.checksTotal}` : '—';
  $('run').disabled = running;
  if (state.error) showMessage(`Something went wrong: ${state.error}`);
  if (animating && !raf) raf = requestAnimationFrame(() => { raf = 0; render(); });
}

function apply(e) {
  state = reduce(state, e);
  if (e.type === 'log') startedAt.set(`${e.stage}:log:${state.stages[e.stage].logs.length - 1}`, performance.now());
  if (e.type === 'output') startedAt.set(`${e.stage}:out:${state.stages[e.stage].outputs.length - 1}`, performance.now());
  if (e.type === 'stage' && e.status !== 'idle') selected = e.stage;
  render();
}

function onEvent(e) {
  apply(e);
  if (e.type === 'gate' && e.status === 'waiting') {
    return new Promise((resolve) => { gateResolver = resolve; });
  }
}

function decide(approved) {
  if (currentMode === 'live') {
    fetch('/api/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approved }) })
      .catch((err) => showMessage(`Could not reach the server: ${err.message}`));
    return;
  }
  if (!gateResolver) return;
  const resolve = gateResolver;
  gateResolver = null;
  if (approved) {
    resolve();
  } else {
    abort?.abort();
    apply({ at: 0, type: 'gate', stage: 'deployer', status: 'rejected' });
    apply({ at: 0, type: 'stage', stage: 'deployer', status: 'idle' });
    apply({ at: 0, type: 'end', outcome: 'rejected' });
    resolve();
  }
}

async function runLive(signal) {
  const status = await fetch('/api/status').then((r) => r.json()).catch(() => null);
  if (!status?.live) {
    showMessage('Live mode needs ANTHROPIC_API_KEY on the server. Switch to Recorded.');
    return;
  }
  const res = await fetch('/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requirement: $('requirement').value }),
    signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Server error (HTTP ${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (chunk.startsWith('data: ')) apply(JSON.parse(chunk.slice(6)));
    }
  }
}

async function run() {
  if (running) return;
  running = true;
  showMessage('');
  state = initialState();
  selected = null;
  startedAt.clear();
  lastPanelHtml = '';
  captionShown = null;
  abort = new AbortController();
  render();
  currentMode = document.querySelector('input[name=mode]:checked').value;
  try {
    if (currentMode === 'live') {
      await runLive(abort.signal);
    } else {
      const events = await loadRecording(RECORDING_URL);
      await replay(events, onEvent, { speed: Number($('speed').value), signal: abort.signal });
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    showMessage(err.message);
  } finally {
    running = false;
    gateResolver = null;
    render();
  }
}

function reset() {
  abort?.abort(); // in live mode this drops the connection, which makes the server reject any waiting gate
  if (currentMode !== 'live') decide(true); // release a local replay that is held at the gate
  running = false;
  state = initialState();
  selected = null;
  startedAt.clear();
  lastPanelHtml = '';
  captionShown = null;
  showMessage('');
  $('panel-title').textContent = 'Pick a stage';
  $('panel-body').innerHTML = '<p class="muted">Press <strong>Run pipeline</strong> to start. Each agent reports here as it works.</p>';
  render();
}

$('run').addEventListener('click', run);
$('reset').addEventListener('click', reset);
$('approve').addEventListener('click', () => decide(true));
$('reject').addEventListener('click', () => decide(false));
$('timeline').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-stage]');
  if (b) { selected = b.dataset.stage; render(); }
});
$('motion').checked = motion;
document.body.classList.toggle('no-motion', !motion);
$('motion').addEventListener('change', () => {
  motion = $('motion').checked;
  document.body.classList.toggle('no-motion', !motion);
  render();
});
addEventListener('resize', () => render());
buildTimeline();
$('live-label').classList.add('disabled');
$('live-label').title = 'Live mode runs locally';
fetch('/api/status').then((r) => (r.ok ? r.json() : null)).then((s) => {
  if (!s) return;
  $('live-radio').disabled = false;
  $('live-label').classList.remove('disabled');
  $('live-label').title = s.live ? 'Real agents, real tests' : 'Needs ANTHROPIC_API_KEY on the server';
}).catch(() => {});
render();
