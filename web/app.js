import { loadRecording, replay } from './player.js';
import { STAGE_IDS, initialState, reduce } from './state.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const RECORDING_URL = params.get('rec') || 'recordings/fixture.json';

let state = initialState();
let running = false;
let selected = null;
let abort = null;
let gateResolver = null;
let currentMode = 'recorded';

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const STATUS_TEXT = { idle: 'waiting', running: 'working…', done: 'done', failed: 'failed', waiting: 'needs you' };

function showMessage(text) {
  $('message').hidden = !text;
  $('message').textContent = text || '';
}

function renderOutput(o) {
  if (o.kind === 'diff') {
    const lines = o.content.split('\n').map((l) => {
      const cls = l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '';
      return `<span class="${cls}">${esc(l) || ' '}</span>`;
    });
    return `<div><span class="kind">diff</span><pre>${lines.join('')}</pre></div>`;
  }
  return `<div><span class="kind">${esc(o.kind)}</span><pre>${esc(o.content)}</pre></div>`;
}

function render() {
  $('timeline').innerHTML = STAGE_IDS.map((id) => {
    const st = state.stages[id].status;
    const cls = [st, id === selected ? 'selected' : ''].join(' ');
    return `<li class="${cls}"><button data-stage="${id}"><span class="name">${id}</span><span class="st">${STATUS_TEXT[st]}</span></button></li>`;
  }).join('');

  const s = selected && state.stages[selected];
  if (s) {
    $('panel-title').textContent = `${selected[0].toUpperCase()}${selected.slice(1)} agent`;
    const logs = s.logs.length ? `<ul class="log">${s.logs.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '';
    const outs = s.outputs.map(renderOutput).join('');
    $('panel-body').innerHTML = logs + outs || '<p class="muted">Nothing yet.</p>';
  }
  if (state.outcome) {
    const text = { deployed: 'Deployed to staging.', rejected: 'You stopped the deploy. Nothing shipped.', failed: 'The run stopped before deploy. Nothing shipped.' }[state.outcome];
    $('panel-body').insertAdjacentHTML('beforeend', `<p class="outcome">${text}</p>`);
  }
  $('gate').hidden = state.gate !== 'waiting';
  $('m-cycle').textContent = state.metrics ? state.metrics.cycleSeconds : '—';
  $('m-checks').textContent = state.metrics ? `${state.metrics.checksPassed}/${state.metrics.checksTotal}` : '—';
  $('run').disabled = running;
  if (state.error) showMessage(`Something went wrong: ${state.error}`);
}

function apply(e) {
  state = reduce(state, e);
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
$('live-label').classList.add('disabled');
$('live-label').title = 'Live mode runs locally';
fetch('/api/status').then((r) => (r.ok ? r.json() : null)).then((s) => {
  if (!s) return;
  $('live-radio').disabled = false;
  $('live-label').classList.remove('disabled');
  $('live-label').title = s.live ? 'Real agents, real tests' : 'Needs ANTHROPIC_API_KEY on the server';
}).catch(() => {});
render();
