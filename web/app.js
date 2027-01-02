import { loadRecording, replay, loadScenario, replayAll } from './player.js';
import { requestText, STAGE_IDS, initialBatch, addLane, reduceBatch, batchSummary, splitRequirements, blockedLanes, corrections, unfinishedLanes } from './state.js';
import { toTeam } from './panel.js';
import { narrationFor, narratorLines } from './narrator.js';
import { t, getLang, setLang, onLangChange, savedLang, LANGUAGES, speechLang, localeTag } from './i18n.js';
import { createSpeaker } from './speech.js';
import { laneStatus } from './status.js';
import { shortcutFor, firstWaiting, SHORTCUTS } from './shortcuts.js';
import { INJECTIONS, injectFailure } from './inject.js';
import { canRollback, revertEvents, revertTitle } from './rollback.js';
import { diffHtml } from './diff.js';
import { initSettings } from './settings-ui.js';
import { DEFAULT_SETTINGS, describeAgents, describePullRequest, teamNote, setActiveProvider } from './settings.js';
import { validateTheme, applyTheme, DEFAULT_THEME } from './theme.js';
import { shareUrl, decodeRun, runFromHash } from './share.js';
import { PRESETS, compare } from './whatif.js';
import { auditEntries, auditCsv, auditBundle } from './audit.js';
import { sealAudit } from './chain.js';
import { shippedSummary, rollbackRows } from './summary.js';
import { deliveryMetrics, PRICES, itemCosts, manualComparison, formatUsd, costText } from './metrics.js';
import { laneRecording, scenarioBundle, findSecrets, parseBundle, saveRun, listRuns } from './export.js';
import { clampVolume, isMuteKey, createNotifier, soundDefault, announcementFor, cueFor, notificationFor, titleFor, createSound, canNotify, showNotification } from './alerts.js';
import { typedSlice, parseTestSummary, progressFraction } from './motion.js';
import { captionFor, STAGE_INFO } from './captions.js';
import { DEFAULT_POLICY, describePolicy } from './policy.js';
import { initTabs, badgeText } from './tabs.js';
import { gateText, budgetSentence, policySentences } from './gates.js';
import { describeRules } from './rules.js';
import { mountScrubber, stateAt } from './scrubber.js';
import { mountBoard } from './board-ui.js';
import { initPresenter } from './presenter-ui.js';
import { initTour } from './tour-ui.js';
import { avatarHtml, avatarPosition, STAGE_NAMES, TEAM } from './avatars.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const SINGLE_RECORDING = params.get('rec'); // ?rec=<url> plays one recording as a single lane
const SCENARIOS = {
  three: 'recordings/batch.json',
  conflict: 'recordings/conflict-batch.json',
  drill: 'recordings/failure-drill.json',
  clarify: 'recordings/clarify-batch.json',
};
let loadedRun = null; // a run opened from a file: { lanes, conflicts }
const store = (() => { try { return localStorage; } catch { return null; } })();
setLang(savedLang(store)); // English unless the person chose another language; also sets <html lang> and fills the static text

function refreshScenarioOptions() {
  const sel = $('scenario');
  const keep = sel.value;
  sel.querySelectorAll('option[data-extra]').forEach((o) => o.remove());
  const add = (value, label) => { const o = new Option(label, value); o.dataset.extra = '1'; sel.add(o); };
  for (const r of listRuns(store)) add(`saved:${r.id}`, t('app.savedRun', { date: new Date(r.savedAt).toLocaleString(localeTag()), count: r.bundle.lanes.length }));
  if (loadedRun) add('file', t('app.loadedFile', { count: loadedRun.lanes.length }));
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : 'three';
}

// The recorded scenario currently selected: a built-in one, a saved run, or a loaded file.
async function loadSelected() {
  const v = $('scenario').value;
  if (v === 'file' && loadedRun) return loadedRun;
  if (v.startsWith('saved:')) {
    const r = listRuns(store).find((x) => `saved:${x.id}` === v);
    if (r) return parseBundle(r.bundle);
  }
  return loadScenario(manifestUrl());
}

function download(name, data, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 1)], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const SECRET_KEYS = { 'an API key': 'secret.apiKey', 'the API key variable': 'secret.apiKeyVar', 'a GitHub token': 'secret.ghToken', 'a home folder path': 'secret.homePath' };
const secretName = (what) => (SECRET_KEYS[what] ? t(SECRET_KEYS[what]) : what);

// Refuses to write anything that looks like a key or a home folder path.
function saveFile(name, data) {
  const found = findSecrets(JSON.stringify(data));
  if (found.length) { showMessage(t('app.notSaved', { what: secretName(found[0]) })); return; }
  download(name, data);
}

const manifestUrl = () => SCENARIOS[$('scenario').value] ?? SCENARIOS.three;
let recordedWarnings = []; // early heads-ups the scenario declares; shown once both plans are done
let recordedConflicts = []; // clashes the loaded recorded scenario declares; announced once both lanes wait
const MAX_LANES = 4;
let LIVE_PREFILL = [
  'Add a discount code endpoint: POST /orders/:id/discount with {"code": "SAVE10"} applies 10% off; unknown codes return 400.',
  'Add order cancellation: POST /orders/:id/cancel marks the order cancelled; cancelling an unknown order returns 404.',
  'Reject empty orders: POST /orders with an empty items list returns 400.',
].join('\n');

let batch = initialBatch([]);
let lanes = []; // DOM handles, one per lane: { el, items, token, fill, status, title }
const tabs = initTabs();
let running = false;
let mode = 'recorded';
let runMode = 'recorded'; // the mode the current run started in; approvals follow this, not the radio
let liveAvailable = false;
let liveTagged = false; // live batches tag events with `run`; a single live run does not
let follow = 0; // lane whose stage changes the detail panel follows
let selected = null; // { lane, stage }
let captionHead = null; // which heading the caption currently shows ('intro' | 'live')
let intro = null; // stage whose "Meet the team" card was clicked (only used while nothing is selected)
let pinned = false; // the user clicked a chip: stop auto-following
let abort = null;
let recordedItems = null; // {title, text} for the scenario currently selected (reset when it changes)
let shipTargets = []; // what the server can give an approved item back as: 'patch', and 'branch' when the operator allowed it
const shipNotes = new Map(); // lane -> the last result or error text of a write-back
let ownProject = null; // set from /api/status when the server was started on the operator's own project (live mode only)
let armed = 'none'; // a failure the presenter armed for the next recorded run
let injectedReject = null; // the item whose deploy approval will come back as "no"
const recordedAnswered = new Set(); // recorded lanes whose recording already holds the answer (a saved live run): no need to ask again
const clarifyDraft = new Map(); // `${lane}:${question}` -> what the person has typed so far
const heldGates = new Map(); // lane -> resolve (recorded mode: replay is held at the approval gate)
const heldLanes = new Set(); // live lanes the presenter asked to pause before their next stage
const dropped = new Set(); // recorded lanes the presenter rejected: ignore their remaining events
let baseTitle = document.title; // the theme may rename the page
let currentTheme = DEFAULT_THEME;
const sound = createSound();
const notifier = createNotifier({ send: (n) => showNotification(n) }); // a burst becomes one notification
let soundOn = true;
let notifyOn = false;
let motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
const startedAt = new Map(); // `${lane}:${stage}:log|out:${i}` -> performance.now() when it arrived
let raf = 0;
let lastPanelHtml = '';
let lastQueueHtml = '';
let captionShown = null;

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const stageChipText = (st) => t(`stagechip.${st}`);
const shorten = (s, n = 64) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function showMessage(text) {
  $('message').hidden = !text;
  $('message').textContent = text || '';
}

const speedFactor = () => Number($('speed').value) || 1;
const cps = () => (motion ? 90 * speedFactor() : 0);
const elapsed = (id) => (startedAt.has(id) ? performance.now() - startedAt.get(id) : Infinity);

// ---------- board view ----------
// The Board is a second drawing of the same batch (see board.js). The choice is remembered.
let view = (() => { try { return localStorage.getItem('sf-view') === 'board' ? 'board' : 'lanes'; } catch { return 'lanes'; } })();
let openedLane = null; // in the board view: the item whose lane is shown below the board
const boardUi = mountBoard($('board'), {
  announce: (text) => announce(text),
  onDecide: (lane, approved) => decideFromCard(lane, approved),
  onOpen: (lane) => openCard(lane),
});
function decideFromCard(lane, approved) {
  if (approved && blockedLanes(batch).has(lane)) { announce(t('announce.resolveFirst')); return; }
  decide(lane, approved);
}
// The stage a card opens on: the furthest one that has started.
const stageToOpen = (state) => [...STAGE_IDS].reverse().find((id) => state.stages[id].status !== 'idle') ?? 'requirement';
function openCard(lane) {
  if (!batch.lanes[lane]) return;
  openedLane = lane;
  selected = { lane, stage: stageToOpen(batch.lanes[lane].state) };
  intro = null; follow = lane; pinned = true; lastPanelHtml = '';
  render();
  $('lanes').focus();
}
function closeCard() {
  const lane = openedLane;
  openedLane = null;
  ({ selected, intro, pinned } = toTeam());
  render();
  const again = $('board').querySelector(`button[data-act=open][data-lane="${lane}"]`);
  (again || $('board').querySelector('.board-cols')).focus();
}
function setView(next, { focus = false } = {}) {
  view = next;
  try { localStorage.setItem('sf-view', view); } catch { /* storage blocked */ }
  if (view === 'lanes') openedLane = null;
  render();
  if (focus) $(`view-${view}`).focus();
}
// What the board draws: each item as it is now, or as the scrubber has it (the same scrub index viewOf uses).
function renderBoard() {
  const board = view === 'board';
  $('board').hidden = !board;
  $('lanes').hidden = board && openedLane === null;
  document.body.dataset.view = view;
  for (const b of document.querySelectorAll('.view-switch button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  if (openedLane !== null && !batch.lanes[openedLane]) openedLane = null;
  lanes.forEach((lane, i) => lane.el.classList.toggle('opened', i === openedLane));
  $('board-open').hidden = openedLane === null;
  if (openedLane !== null) $('board-open-title').textContent = t('board.opened', { title: batch.lanes[openedLane].title });
  const scrubbing = lanes.some((lane) => lane.scrub.index() !== null);
  const views = batch.lanes.map((real, i) => {
    const n = lanes[i]?.scrub.index() ?? null;
    return n === null ? real : { ...real, state: stateAt(real.events, n), events: real.events.slice(0, n) };
  });
  boardUi.render(views, { blocked: blockedLanes(batch), visible: board, scrubbing });
}
const laneShown = (i) => view !== 'board' || openedLane === i;

// ---------- lanes ----------

function laneHtml(title, i) {
  return `
    <article class="lane" data-lane="${i}" aria-labelledby="lane-title-${i}">
      <header><h3 id="lane-title-${i}">${esc(title)}</h3><span class="lane-status" data-tone="idle">${esc(t('lane.waiting'))}</span></header>
      <p class="lane-warning" hidden></p>
      <div class="lane-controls" hidden>
        <button type="button" data-act="stop" aria-label="${esc(t('lane.stopLabel', { title }))}">${esc(t('lane.stop'))}</button>
        <button type="button" data-act="hold" aria-label="${esc(t('lane.holdLabel', { title }))}" aria-pressed="false">${esc(t('lane.hold'))}</button>
      </div>
      <p class="lane-rollback" hidden><button type="button" data-act="rollback" aria-label="${esc(t('lane.rollbackLabel', { title }))}">${esc(t('lane.rollback'))}</button></p>
      <div class="flow">
        <div class="track" aria-hidden="true"><div class="track-fill"></div></div>
        <div class="token idle" aria-hidden="true">${esc(t('lane.token.request'))}</div>
        <ol class="timeline" aria-label="${esc(t('lane.stagesLabel', { title }))}">${STAGE_IDS.map((id) =>
          `<li data-id="${id}"><button data-stage="${id}">${avatarHtml(id, 'sm')}<span class="name">${STAGE_NAMES[id]}</span> <span class="st"></span></button></li>`).join('')}</ol>
      </div>
      <div class="scrubber" hidden></div>
      <section class="lane-detail" role="region" hidden></section>
    </article>`;
}
const laneHandles = (el) => ({
  el,
  items: Object.fromEntries([...el.querySelectorAll('li')].map((li) => [li.dataset.id, li])),
  token: el.querySelector('.token'),
  fill: el.querySelector('.track-fill'),
  status: el.querySelector('.lane-status'),
  warning: el.querySelector('.lane-warning'),
  controls: el.querySelector('.lane-controls'),
  rollback: el.querySelector('.lane-rollback'),
  detail: el.querySelector('.lane-detail'),
  scrub: mountScrubber(el.querySelector('.scrubber'), () => render()),
});

function buildLanes(titles) {
  batch = initialBatch(titles);
  $('lanes').innerHTML = titles.map(laneHtml).join('');
  lanes = [...$('lanes').children].map(laneHandles);
}

function placeToken(lane, state) {
  if (!laneShown(lanes.indexOf(lane))) return; // a hidden lane has no size to measure; it is placed when opened
  const { token, items } = lane;
  const statuses = STAGE_IDS.map((id) => state.stages[id].status);
  const started = statuses.some((s) => s !== 'idle') || state.outcome;
  if (!started) { token.classList.add('idle'); return; }
  let at = statuses.findIndex((s) => s === 'running' || s === 'waiting');
  if (at < 0) {
    const failedAt = statuses.indexOf('failed');
    at = state.outcome === 'rejected' || state.outcome === 'merged' ? STAGE_IDS.indexOf('deployer') : failedAt >= 0 ? failedAt : Math.max(0, statuses.lastIndexOf('done'));
  }
  const li = items[STAGE_IDS[at]];
  // When the chips wrap onto several rows (narrow screens), sit on the target chip's top edge so
  // the token never covers another chip's label; otherwise float above the chip.
  const wrapped = items.deployer.offsetTop > items.requirement.offsetTop + 4;
  const x = wrapped ? li.offsetLeft + li.offsetWidth - token.offsetWidth - 6 : li.offsetLeft + li.offsetWidth / 2 - token.offsetWidth / 2;
  const y = wrapped ? li.offsetTop - token.offsetHeight / 2 : li.offsetTop - token.offsetHeight - 10;
  const first = token.classList.contains('idle');
  if (first) token.style.transition = 'none';
  token.style.transform = `translate(${x}px, ${y}px)`;
  const fixing = !state.outcome && statuses[STAGE_IDS.indexOf('coder')] === 'running' && statuses[STAGE_IDS.indexOf('tester')] === 'failed';
  token.textContent = { deployed: t('lane.token.shipped'), merged: t('lane.token.merged'), rejected: t('lane.token.stopped'), failed: t('lane.token.stopped') }[state.outcome] || (fixing ? t('lane.token.fixing') : t('lane.token.request'));
  token.classList.toggle('fixing', fixing);
  token.classList.toggle('shipped', state.outcome === 'deployed' || state.outcome === 'merged');
  token.classList.toggle('stopped', ['rejected', 'failed', 'stopped'].includes(state.outcome));
  if (first) { void token.offsetWidth; token.style.transition = ''; token.classList.remove('idle'); }
}

// What a lane shows: its real state, or the state at the point the timeline scrubber is on.
const viewOf = (real, lane) => (lane.scrub.index() === null ? real : { ...real, state: stateAt(real.events, lane.scrub.index()) });

function renderLanes() {
  batch.lanes.forEach((real, i) => {
    const lane = lanes[i];
    if (!lane) return;
    lane.scrub.update(real.events, real.title, Boolean(real.state.outcome)); // a finished item can be stepped through
    const l = viewOf(real, lane); // the state at the scrubbed point, or the real one
    for (const id of STAGE_IDS) {
      const st = l.state.stages[id].status;
      const isSel = selected && selected.lane === i && selected.stage === id;
      lane.items[id].className = [st, isSel ? 'selected' : ''].join(' ').trim();
      lane.items[id].querySelector('.st').textContent = stageChipText(st);
      const chip = lane.items[id].querySelector('button');
      chip.setAttribute('aria-pressed', String(Boolean(isSel)));
    }
    lane.fill.style.width = `${progressFraction(STAGE_IDS.map((id) => l.state.stages[id].status)) * 100}%`;
    const status = laneStatus(l.state, STAGE_IDS);
    lane.status.textContent = status.label;
    lane.status.dataset.tone = status.tone;
    lane.el.classList.toggle('needs-you', status.tone === 'attention'); // the whole card stands out while it waits for the person
    // Stop and Hold are offered while the item is still going. Hold needs the live server.
    lane.controls.hidden = Boolean(real.state.outcome) || l.events.length === 0;
    lane.rollback.hidden = !canRollback(batch, i, runMode);
    lane.controls.querySelector('[data-act=hold]').hidden = runMode !== 'live';
    const holdBtn = lane.controls.querySelector('[data-act=hold]');
    lane.controls.querySelector('[data-act=stop]').setAttribute('aria-label', t('lane.stopLabel', { title: l.title }));
    const isHeld = heldLanes.has(i);
    holdBtn.textContent = t(isHeld ? 'lane.resume' : 'lane.hold');
    holdBtn.setAttribute('aria-label', t(isHeld ? 'lane.resumeLabel' : 'lane.holdLabel', { title: l.title }));
    holdBtn.setAttribute('aria-pressed', String(isHeld));
    const heads = (batch.warnings ?? []).filter((w) => w.runs.includes(i));
    lane.warning.hidden = heads.length === 0;
    lane.warning.textContent = heads.map((w) => {
      const other = batch.lanes[w.runs.find((r) => r !== i)]?.title ?? t('lane.anotherItem');
      return t('lane.headsUp', { other, reason: w.reason }).trim();
    }).join(' ');
    lane.el.classList.toggle('shipped', l.state.outcome === 'deployed' || l.state.outcome === 'merged');
    lane.el.classList.toggle('stopped', ['rejected', 'failed', 'stopped'].includes(l.state.outcome));
    placeToken(lane, l.state);
  });
}

// ---------- detail panel ----------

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
      return { html: `<div><span class="kind">tests</span><div class="ticks" role="img" aria-label="${esc(o.content)}">${ticks}</div><pre>${esc(o.content)}</pre></div>`, animating: shown < total };
    }
  }
  const text = typedSlice(o.content, elapsed(id), cps());
  const animating = text.length < o.content.length;
  const caret = animating ? '<span class="caret"></span>' : '';
  if (o.kind === 'diff') {
    return { html: `<div><span class="kind">diff</span><div class="diff">${diffHtml(text)}${caret}</div></div>`, animating };
  }
  return { html: `<div><span class="kind">${esc(o.kind)}</span><pre>${esc(text)}${caret}</pre></div>`, animating };
}

const panelTitle = (stage) => (stage === 'requirement' ? t('panel.request') : t(`agent.long.${stage}`));

function setPanelAvatar(stage) {
  const pos = stage && avatarPosition(stage);
  $('panel-avatar').hidden = !pos;
  if (pos) $('panel-avatar').style.backgroundPosition = `${pos.x} ${pos.y}`;
}

function teamHtml() {
  return `<p class="muted">${t('panel.teamIntro')}</p>
    <div class="team">${TEAM.map((m) => `<button class="team-card" data-stage="${m.stage}">${avatarHtml(m.stage, 'md')}<span class="tn">${esc(m.name)}</span><span class="tr">${esc(m.role)}</span>${teamNote(m.stage, agents) ? `<span class="tm">${esc(teamNote(m.stage, agents))}</span>` : ''}</button>`).join('')}</div>`;
}

function renderIntro() {
  $('to-team').hidden = true;
  const info = intro ? STAGE_INFO[intro] : null;
  $('caption').hidden = !info;
  if (info && (captionShown !== info || captionHead !== 'intro')) {
    $('caption').innerHTML = `<p><strong>${esc(t('caption.whatIDo'))}</strong> ${esc(info.what)}</p><p><strong>${esc(t('caption.whyMatters'))}</strong> ${esc(info.why)}</p>`;
  }
  captionShown = info; captionHead = 'intro';
  setPanelAvatar(intro);
  $('panel-title').textContent = intro ? panelTitle(intro) : t('panel.team');
  const html = intro
    ? `<button class="back" data-act="back">${esc(t('panel.backToTeam'))}</button><p class="muted">${t('panel.pressRun')}</p>`
    : teamHtml();
  if (html !== lastPanelHtml) { $('panel-body').innerHTML = html; lastPanelHtml = html; }
  return false;
}

// The "Meet the team" panel only introduces the agents. What an agent did for one item is shown inside that item.
function renderPanel() {
  return renderIntro();
}

const lastDetail = [];

// Shows the clicked stage's result inside its own item, under the timeline.
function renderLaneDetail(i) {
  const lane = lanes[i];
  const l = lane && batch.lanes[i] && viewOf(batch.lanes[i], lane);
  if (!lane || !l) return false;
  if (!selected || selected.lane !== i) {
    if (!lane.detail.hidden) { lane.detail.hidden = true; lane.detail.innerHTML = ''; lastDetail[i] = ''; }
    return false;
  }
  const stage = selected.stage;
  const info = captionFor(l.state.stages, stage);
  const key = `${i}:${stage}`;
  const s = l.state.stages[stage];
  let animating = false;
  const logs = s.logs.map((line, k) => {
    const text = typedSlice(line, elapsed(`${key}:log:${k}`), cps());
    if (text.length < line.length) animating = true;
    return `<li>${esc(text)}${text.length < line.length ? '<span class="caret"></span>' : ''}</li>`;
  });
  const outs = s.outputs.map((o, k) => {
    const r = renderOutput(o, `${key}:out:${k}`);
    if (r.animating) animating = true;
    return r.html;
  });
  let body = (logs.length ? `<ul class="log">${logs.join('')}</ul>` : '') + outs.join('') || `<p class="muted">${esc(t('detail.nothing'))}</p>`;
  if (l.state.outcome) {
    const text = t(`detail.${l.state.outcome}`);
    body += `<p class="outcome">${text}</p><p><button data-save-lane="${i}">${esc(t('detail.saveItem'))}</button></p>`;
  }
  const caption = info ? `<div class="caption bubble"><p><strong>${esc(t('caption.whatsHappening'))}</strong> ${esc(info.what)}</p><p><strong>${esc(t('caption.whyMatters'))}</strong> ${esc(info.why)}</p></div>` : '';
  const html = `<div class="detail-head"><h4 id="lane-detail-title-${i}">${esc(panelTitle(stage))}</h4><button type="button" data-close-detail aria-label="${esc(t('detail.closeLabel', { panel: panelTitle(stage), title: l.title }))}">${esc(t('detail.close'))}</button></div>${caption}${body}`;
  if (lane.detail.hidden || html !== lastDetail[i]) {
    lane.detail.hidden = false;
    lane.detail.setAttribute('aria-labelledby', `lane-detail-title-${i}`);
    lane.detail.innerHTML = html;
    lastDetail[i] = html;
  }
  return animating;
}

// ---------- approval queue and summary ----------

function conflictCardsHtml() {
  const blocked = blockedLanes(batch);
  const visible = (c) => (c.status === 'open' || c.status === 'merging')
    && (c.shipped !== null && c.shipped !== undefined ? blocked.has(c.runs.find((r) => r !== c.shipped)) : c.runs.every((r) => blocked.has(r)));
  return batch.conflicts.filter(visible).map((c) => {
    const [a, b] = c.runs;
    if (c.shipped !== null && c.shipped !== undefined) {
      const waiting = c.runs.find((r) => r !== c.shipped);
      const d = c.details.find((x) => x.run === waiting);
      const merging = c.status === 'merging';
      return `<li class="conflict" data-runs="${a},${b}"><p class="who"><strong>${esc(t('conf.shippedWho'))}</strong> ${esc(t('conf.shippedBody', { waiting: batch.lanes[waiting].title, shipped: batch.lanes[c.shipped].title, files: c.files.join(', ') || t('conf.sameCode') }))} ${merging ? t('conf.rebasing') : esc(t('conf.rebaseAsk'))}</p>
        ${c.note ? `<p class="note">${esc(t('conf.rebaseFail', { note: c.note }))}</p>` : ''}
        ${d ? `<div class="sides"><div class="side"><h4>${esc(t('conf.waitingSuffix', { title: batch.lanes[waiting].title }))}</h4>${diffHtml(d.snippet, { snippet: true })}</div></div>` : ''}
        ${merging ? '' : `<p class="merge-row">${mode === 'live' ? `<button class="primary" data-act="rebase" data-runs="${a},${b}" aria-label="${esc(t('conf.rebuildLabel'))}">${esc(t('conf.rebuild'))}</button> ` : ''}<button data-act="reject-conflict" data-lane="${waiting}" aria-label="${esc(t('conf.rejectLabel', { title: batch.lanes[waiting].title }))}">${esc(t('conf.rejectChange'))}</button></p>`}</li>`;
    }
    const merging = c.status === 'merging';
    const side = (run) => {
      const d = c.details.find((x) => x.run === run);
      return `<div class="side"><h4>${esc(batch.lanes[run].title)}</h4>${d ? diffHtml(d.snippet, { snippet: true }) : ''}
        ${merging ? '' : `<button data-act="keep" data-runs="${a},${b}" data-keep="${run}" aria-label="${esc(t('conf.keepLabel', { title: batch.lanes[run].title }))}">${esc(t('conf.keep'))}</button>`}</div>`;
    };
    const hasMerge = !SINGLE_RECORDING && (mode === 'live' || recordedConflicts.some((k) => k.runs[0] === a && k.runs[1] === b && k.merge));
    const mergeBtn = hasMerge && !merging
      ? `<button class="primary" data-act="merge" data-runs="${a},${b}" aria-label="${esc(t('conf.askMergeLabel'))}">${esc(t('conf.askMerge'))}</button>` : '';
    return `<li class="conflict" data-runs="${a},${b}"><p class="who"><strong>${esc(t('conf.who'))}</strong> ${esc(t('conf.body', { files: c.files.join(', ') || t('conf.sameCode') }))} ${merging ? t('conf.merging') : esc(t('conf.keepOrMerge'))}</p>
      ${c.note ? `<p class="note">${esc(t('conf.mergeFail', { note: c.note }))}</p>` : ''}
      <div class="sides">${side(a)}${side(b)}</div>${mergeBtn ? `<p class="merge-row">${mergeBtn}</p>` : ''}</li>`;
  }).join('');
}

let rules = []; // the server's policy rules (factory.rules.json), from /api/status
let policy = DEFAULT_POLICY; // replaced by the server's when it answers /api/status
let agents = DEFAULT_SETTINGS.agents; // the per-agent settings (the defaults until the server answers)
let pullRequest = DEFAULT_SETTINGS.pullRequest;
function renderPolicy() {
  const ruleLines = describeRules(rules);
  $('settings-rules-list').innerHTML = (ruleLines.length ? ruleLines : [t('rules.none')]).map((line) => `<li>${esc(line)}</li>`).join('');
  $('policy-list').innerHTML = [...describePolicy(policy), ...describeRules(rules), describePullRequest(pullRequest), ...describeAgents(agents)].filter(Boolean).map((line) => `<li>${esc(line)}</li>`).join('');
}

// A question card for each item the clarifier is asking about. Typed text is kept outside the HTML, so a redraw never loses it.
function questionCardsHtml(asking) {
  return asking.map(({ l, i }) => {
    const qs = l.state.clarify.questions;
    return `<li class="clarify" data-lane="${i}"><span class="who">${esc(t(qs.length === 1 ? 'q.has.one' : 'q.has.other', { title: l.title }))}</span>
      ${runMode === 'live' ? '' : `<p class="muted">${esc(t('q.recording'))}</p>`}
      ${qs.map((q, k) => `<div class="field"><label for="cq-${i}-${k}">${esc(q)}</label><input type="text" id="cq-${i}-${k}" data-q="${k}" data-key="${i}:${k}" maxlength="500" autocomplete="off"></div>`).join('')}
      <p class="merge-row"><button class="primary" data-act="answer" aria-label="${esc(t('q.sendLabel', { title: l.title }))}">${esc(t('q.send'))}</button> <button data-act="skip-questions" aria-label="${esc(t('q.skipLabel', { title: l.title }))}">${esc(t('q.skip'))}</button></p></li>`;
  }).join('');
}

// A gate that is not an approval (see gates.js): the numbers, Continue and Stop, and for a budget gate in live mode a
// new cap for the run. The box keeps what was typed outside the HTML, so a redraw never loses it.
function gatePauseHtml(l, i) {
  const kind = l.state.gateKind;
  const info = l.state.gateInfo ?? {};
  const raise = kind === 'budget' && runMode === 'live'
    ? `<div class="field"><label for="cap-${i}">${esc(gateText(kind, 'raiseLabel'))}</label> <input type="number" id="cap-${i}" data-cap data-key="cap:${i}" data-suggest="${Math.ceil(Math.max(info.cap ?? 0, info.spent ?? 0) * 200) / 100}" min="0.01" step="0.01" inputmode="decimal" aria-describedby="cap-err-${i}">
      <button type="button" data-act="raise" data-floor="${info.cap ?? 0}" aria-label="${esc(t('gate.budget.raiseAria', { title: l.title }))}">${esc(t('gate.budget.raise'))}</button>
      <p class="field-error" id="cap-err-${i}" hidden></p></div>` : '';
  return `<li class="budget" data-lane="${i}" data-gate="${kind}"><span class="who">${esc(l.title)}</span>
    <p class="muted">${esc(kind === 'budget' ? budgetSentence(info, formatUsd) : gateText(kind, 'say', { title: l.title }))}</p>${kind === 'policy' ? `<ul class="policy-violations">${policySentences(info).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${raise}
    <p class="merge-row"><button class="primary" data-act="approve" aria-label="${esc(gateText(kind, 'yesLabel', { title: l.title }))}">${esc(gateText(kind, 'yes'))}</button>
    <button data-act="reject" aria-label="${esc(gateText(kind, 'noLabel', { title: l.title }))}">${esc(gateText(kind, 'no'))}</button></p></li>`;
}

// Sends the answers (or a skip). Live mode tells the server; recorded mode records them here and lets the replay go on.
function answerQuestions(lane, answers) {
  const questions = batch.lanes[lane].state.clarify?.questions ?? [];
  if (runMode === 'live') {
    const body = { ...(liveTagged ? { run: lane } : {}), ...(answers ? { answers } : { skip: true }) };
    fetch('/api/answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then((res) => { if (!res.ok) return res.json().then((b) => showMessage(b.error || t('err.generic'))); return null; })
      .catch((err) => showMessage(t('err.server', { message: err.message })));
    return;
  }
  const release = heldGates.get(lane);
  if (!release) return;
  heldGates.delete(lane);
  const at = batch.lanes[lane].events.at(-1)?.at ?? 0;
  const given = answers && answers.some((a) => a.trim());
  apply(given
    ? { at, type: 'clarify', status: 'answered', answers: questions.map((question, k) => ({ question, answer: answers[k].trim() })), run: lane }
    : { at, type: 'clarify', status: 'skipped', run: lane });
  release();
}

function renderQueue() {
  const blocked = blockedLanes(batch);
  const waiting = batch.lanes.map((l, i) => ({ l, i })).filter(({ l }) => l.state.gate === 'waiting' && !l.state.outcome);
  const asking = batch.lanes.map((l, i) => ({ l, i })).filter(({ l }) => l.state.clarify?.status === 'asking' && !l.state.outcome);
  const html = conflictCardsHtml() + questionCardsHtml(asking) + waiting.map(({ l, i }) => (l.state.gateKind && l.state.gateKind !== 'approval' ? gatePauseHtml(l, i) : `<li data-lane="${i}"><span class="who">${esc(l.title)}</span>${policy.approvals === 2 && runMode === 'live' ? `<span class="muted">${esc(t('queue.approvalOf', { n: (l.state.approvals?.have ?? 0) + 1 }))}</span>` : ''}
      <button class="primary" data-act="approve" ${blocked.has(i) ? `disabled title="${esc(t('queue.resolveFirst'))}"` : ''} aria-label="${esc(t(blocked.has(i) ? 'queue.approveBlockedLabel' : 'queue.approveLabel', { title: l.title }))}">${esc(t('queue.approve'))}</button><button data-act="reject" aria-label="${esc(t('queue.rejectLabel', { title: l.title }))}">${esc(t('queue.reject'))}</button></li>`)).join('');
  $('queue').hidden = waiting.length + asking.length === 0;
  $('queue-note').textContent = waiting.some(({ l }) => !l.state.gateKind || l.state.gateKind === 'approval') ? t('queue.note.ok') : waiting.length ? t(waiting.some(({ l }) => l.state.gateKind === 'budget') ? 'queue.note.budget' : 'queue.note.policy') : t('queue.note.ask');
  $('tab-badge').textContent = badgeText(waiting.length + asking.length);
  document.title = titleFor(baseTitle, waiting.length + asking.length);
  if (html !== lastQueueHtml) {
    // Rebuilding the list would drop keyboard focus. Keep it on the same button if it survives,
    // otherwise move it to the next one, and when the queue is empty to the work items.
    const list = $('queue-list');
    const hadFocus = list.contains(document.activeElement);
    const label = hadFocus ? document.activeElement.getAttribute('aria-label') : null;
    const typing = hadFocus && document.activeElement.matches('input[data-q], input[data-cap]') ? document.activeElement.id : null;
    list.innerHTML = html;
    lastQueueHtml = html;
    for (const input of list.querySelectorAll('input[data-q]')) input.value = clarifyDraft.get(input.dataset.key) ?? '';
    for (const input of list.querySelectorAll('input[data-cap]')) input.value = clarifyDraft.get(input.dataset.key) ?? input.dataset.suggest;
    if (typing) { const again = document.getElementById(typing); if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); return; } }
    if (hadFocus) {
      const same = label && [...list.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label && !b.disabled);
      (same || list.querySelector('button:not([disabled])') || $('lanes')).focus();
    }
  }
}

function renderSummary() {
  $('save-row').hidden = !(batch.lanes.length && batch.lanes.some((l) => l.events.length) && unfinishedLanes(batch).length === 0);
  const total = batch.lanes.length;
  const ended = batch.lanes.filter((l) => l.state.outcome);
  const sum = batchSummary(batch);
  $('see-results-row').hidden = !(total && ended.length === total) || tabs.current() === 'results'; // no need to point at the page you are on
  $('m-shipped').textContent = total && ended.length ? `${sum.shipped}/${total}` : '—';
  $('m-stopped').textContent = total && ended.length ? String(sum.stopped) : '—';
  const times = batchSummary({ lanes: ended }); // times only from lanes that have finished
  $('m-time').textContent = ended.length ? `${times.parallelSeconds}s` : '—';
  $('m-time-note').textContent = ended.length > 1
    ? t('sum.inParallel', { seconds: times.sequentialSeconds })
    : t('sum.timeOne');
  const dm = deliveryMetrics(batch);
  const secs = (v) => (v === null ? '—' : `${v}s`);
  $('m-lead').textContent = secs(dm.leadSeconds);
  $('m-fail').textContent = dm.failureRate === null ? '—' : `${Math.round(dm.failureRate * 100)}%`;
  $('m-wait').textContent = secs(dm.approvalWaitSeconds);
  $('m-cost').textContent = dm.local === 'only' ? t('cost.local') : dm.priceUnknown ? t('cost.priceUnknown') : dm.costUsd === null ? '—' : `$${dm.costUsd < 0.1 ? dm.costUsd.toFixed(3) : dm.costUsd.toFixed(2)}`;
  $('m-cost-note').textContent = dm.local === 'some' ? t('sum.costNoteMixed', { tokens: dm.tokens.toLocaleString(localeTag()) }) : dm.costUsd === null && dm.local !== 'only' ? t('sum.costNote') : t('sum.costNoteTokens', { tokens: dm.tokens.toLocaleString(localeTag()) });
  $('metrics-note').hidden = dm.ended === 0;
  $('metrics-note').textContent = runMode === 'live'
    ? t('sum.noteLive', { input: PRICES.input, output: PRICES.output })
    : t('sum.noteRecorded');
  renderItemCosts();
  renderShipped();
  renderCompare();
  if (tabs.current() === 'audit') renderAudit();
  const fixes = batch.lanes.reduce((n, l) => n + corrections(l.state.metrics), 0);
  $('m-fixes').textContent = ended.length ? String(fixes) : '—';
}

function renderAudit() {
  const rows = auditEntries(batch);
  $('audit-rules').innerHTML = [...describePolicy(policy), ...describeRules(rules)].map((line) => `<li>${esc(line)}</li>`).join('');
  $('audit-empty').hidden = rows.length > 0;
  $('audit-table').hidden = rows.length === 0;
  $('audit-json').disabled = $('audit-csv').disabled = rows.length === 0;
  $('audit-table').querySelector('tbody').innerHTML = rows.map((r) =>
    `<tr><th scope="row">${esc(r.item)}</th><td>${r.seconds}s</td><td>${r.actor === t('agent.person') ? `<span class="pill note">${esc(r.actor)}</span>` : esc(r.actor)}</td><td>${esc(r.action)}</td></tr>`).join('');
}

function whatIfCell(r) {
  if (r.result === 'unfinished') return `<span class="pill wait">${esc(t('wi.notFinished'))}</span>`;
  if (r.result === 'shipped') return `<span class="pill ok">${esc(t('wi.ships'))}</span> <span class="muted">${r.humanApprovals === 0 ? esc(t('wi.noPerson')) : esc(t(r.humanApprovals === 1 ? 'wi.approvals.one' : 'wi.approvals.other', { count: r.humanApprovals }))}${r.fixes ? `, ${esc(t(r.fixes === 1 ? 'wi.fixes.one' : 'wi.fixes.other', { count: r.fixes }))}` : ''}</span>`;
  return `<span class="pill stop">${esc(t('wi.stops'))}</span> <span class="muted">${esc(r.why)}</span>`;
}

function renderCompare() {
  const a = $('compare-a').value; const b = $('compare-b').value;
  const done = batch.lanes.some((l) => l.state.outcome);
  $('compare-empty').hidden = done;
  $('compare-table').hidden = !done;
  $('compare-rules').innerHTML = [a, b].map((k, n) => `<li><strong>${esc(t('wi.rulesLabel', { letter: n ? 'B' : 'A', name: PRESETS[k].label }))}</strong> ${describePolicy(PRESETS[k].policy).map(esc).join(' ')}</li>`).join('');
  $('compare-head-a').textContent = `A: ${PRESETS[a].label}`;
  $('compare-head-b').textContent = `B: ${PRESETS[b].label}`;
  if (!done) return;
  const c = compare(batch, PRESETS[a].policy, PRESETS[b].policy);
  const tbl = $('compare-table');
  tbl.querySelector('tbody').innerHTML = c.rows.map((r) => `<tr${r.differs ? ' class="differs"' : ''}><th scope="row">${esc(r.title)}${r.differs ? ` <span class="pill note">${esc(t('wi.differs'))}</span>` : ''}</th><td>${whatIfCell(r.a)}</td><td>${whatIfCell(r.b)}</td></tr>`).join('');
  const totals = (x) => t('wi.totals', {
    shipped: x.totals.shipped, stopped: x.totals.stopped,
    approvals: t(x.totals.humanApprovals === 1 ? 'wi.humanApprovals.one' : 'wi.humanApprovals.other', { count: x.totals.humanApprovals }),
    fixes: t(x.totals.fixes === 1 ? 'wi.fixes.one' : 'wi.fixes.other', { count: x.totals.fixes }),
  });
  tbl.querySelector('tfoot').innerHTML = `<tr><th scope="row">${esc(t('wi.total'))}</th><td>${esc(totals(c.a))}</td><td>${esc(totals(c.b))}</td></tr>`;
}

function renderShipped() {
  const sum = shippedSummary(batch);
  $('shipped-headline').textContent = sum.headline;
  $('shipped-items').innerHTML = sum.items.map((it) => {
    const ok = it.outcome === 'deployed' || it.outcome === 'merged';
    const label = batch.lanes[sum.items.indexOf(it)]?.revertOf !== undefined && it.outcome === 'deployed' ? t('out.rollbackShipped') : it.outcome ? outcomeLabel(it.outcome) : t('out.notFinished');
    return `<li><span class="pill ${ok ? 'ok' : it.outcome ? 'stop' : 'wait'}">${esc(label)}</span> <strong>${esc(it.title)}</strong>${it.reason ? `<span class="why">${esc(it.reason)}</span>` : ''}${it.link ? `<span class="why"><a href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${esc(t('ship.reviewPr'))}<span class="sr-only">${esc(t('ship.newTab'))}</span></a></span>` : ''}${shipButtons(sum.items.indexOf(it), it, ok)}</li>`;
  }).join('');
  const rb = rollbackRows(batch);
  $('rollbacks').hidden = rb.length === 0;
  $('rollbacks-body').innerHTML = rb.map((r) => `<tr><th scope="row">${esc(r.item)}</th><td>${esc(r.revert)}</td><td>${esc(r.restored ? t('ship.agentWork', { seconds: r.seconds }) : t('ship.inProgress'))}</td></tr>`).join('');
  $('files-empty').hidden = sum.files.length > 0;
  $('shipped-files').hidden = sum.files.length === 0;
  $('shipped-files').querySelector('tbody').innerHTML = sum.files.map((f) =>
    `<tr><th scope="row"><code>${esc(f.path)}</code></th><td>${f.items.map(esc).join(', ')}${f.shared ? ` <span class="pill note">${esc(t('ship.sharedFile'))}</span>` : ''}</td></tr>`).join('');
}

// Give an approved item back to the project (live runs only): a patch to download, or a new branch when the operator allowed it.
function shipButtons(lane, it, ok) {
  if (runMode !== 'live' || !ok || batch.lanes[lane]?.revertOf !== undefined || !shipTargets.length) return '';
  const btn = (target, key) => `<button type="button" data-ship="${target}" data-lane="${lane}" aria-label="${esc(t(`${key}Label`, { title: it.title }))}">${esc(t(key))}</button>`;
  const note = shipNotes.get(lane);
  return `<span class="why ship-actions">${btn('patch', 'ship.patch')}${shipTargets.includes('branch') ? ` ${btn('branch', 'ship.branch')}` : ''}${note ? ` <span class="muted" data-ship-note>${esc(note)}</span>` : ''}</span>`;
}

async function shipItem(lane, target) {
  if (target === 'branch' && !window.confirm(t('ship.confirmBranch'))) return;
  const title = batch.lanes[lane]?.title ?? '';
  let note;
  try {
    const res = await fetch('/api/ship', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target, confirm: target === 'branch', ...(liveTagged ? { run: lane } : {}) }) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? res.statusText);
    if (target === 'patch') {
      const url = URL.createObjectURL(new Blob([body.patch], { type: 'text/x-diff' }));
      const a = document.createElement('a');
      a.href = url; a.download = body.filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      note = t('ship.patchDone', { count: body.files.length });
    } else note = t('ship.branchDone', { branch: body.branch });
  } catch (err) { note = t('ship.failed', { message: err.message }); }
  shipNotes.set(lane, note);
  renderShipped();
  announce(`${title}: ${note}`);
  $('shipped-items').querySelector(`button[data-ship="${target}"][data-lane="${lane}"]`)?.focus();
}
$('shipped-items').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ship]');
  if (b) shipItem(Number(b.dataset.lane), b.dataset.ship);
});

const outcomeLabel = (o) => (['deployed', 'merged', 'rejected', 'failed', 'stopped'].includes(o) ? t(`out.${o}`) : o);
function renderItemCosts() {
  const rows = itemCosts(batch);
  $('item-costs').querySelector('tbody').innerHTML = rows.length
    ? rows.map((r) => `<tr><th scope="row">${esc(r.title)}</th><td>${esc(r.outcome ? outcomeLabel(r.outcome) : t('out.notFinished'))}</td><td>${r.seconds}s</td><td>${r.tokens ? r.tokens.toLocaleString(localeTag()) : '—'}</td><td>${costText(r.costUsd, r.priceUnknown, r.local)}</td></tr>`).join('')
    : `<tr><td colspan="5">${esc(t('cost.nothingRun'))}</td></tr>`;
  const m = manualComparison(batch, $('manual-minutes').value);
  const dm = deliveryMetrics(batch);
  const hours = (min) => (min >= 90 ? t('cost.hours', { value: (Math.round(min / 6) / 10).toLocaleString(localeTag()) }) : t('cost.minutesN', { value: Math.round(min) }));
  $('manual-note').textContent = !m.shipped
    ? t('cost.noneShipped')
    : t(m.shipped === 1 ? 'cost.compare.one' : 'cost.compare.other', { count: m.shipped, manual: hours(m.manualMinutes), seconds: m.factorySeconds, cost: dm.costUsd === null || dm.priceUnknown || dm.local === 'only' ? '' : t('cost.andCost', { cost: formatUsd(dm.costUsd) }) });
}

function render() {
  renderLanes();
  renderBoard();
  let animating = renderPanel();
  for (let i = 0; i < batch.lanes.length; i += 1) animating = renderLaneDetail(i) || animating;
  renderQueue();
  renderSummary();
  $('run').disabled = running;
  document.querySelector('input[name=mode][value=recorded]').disabled = running;
  $('live-radio').disabled = running || !liveAvailable; // the mode cannot change under a run
  const err = batch.lanes.find((l) => l.state.error);
  if (err) showMessage(batch.lanes.length > 1 ? t('err.wentWrongIn', { title: err.title, message: err.state.error }) : t('err.wentWrong', { message: err.state.error }));
  if (animating && !raf) raf = requestAnimationFrame(() => { raf = 0; render(); });
}

// ---------- events ----------

// Writes to the always-present live region. Clearing first makes a repeated sentence announce again.
let announceTimer = 0;
function announce(text) {
  const el = $('announcer');
  el.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { el.textContent = text; }, 60);
}

function alertFor(e, title) {
  const said = announcementFor(e, title);
  if (said) announce(said);
  if (soundOn) { const cue = cueFor(e); if (cue) sound.play(cue); }
  if (notifyOn && (document.hidden || !document.hasFocus()) && Notification.permission === 'granted') {
    const n = notificationFor(e, title);
    if (n) notifier.push({ ...n, kind: e.type === 'gate' ? 'approval' : e.type, item: title });
  }
}

// ---------- narrator: one plain sentence for each moment that matters (off by default) ----------
let narratorOn = false;
let speakOn = false;
const speaker = createSpeaker(globalThis.speechSynthesis, globalThis.SpeechSynthesisUtterance, { lang: speechLang() });
function narrate(text) {
  if (!narratorOn || !text) return;
  $('narrator').hidden = false;
  $('narrator-text').textContent = text;
  if (speakOn) speaker.speak(text, { rate: 0.95 + 0.2 * (speedFactor() - 1) });
}
function clearNarrator() {
  $('narrator').hidden = true;
  $('narrator-text').textContent = '';
  speaker.stop();
}
addEventListener('pagehide', () => speaker.stop()); // never keep talking after the page is gone

function apply(e) {
  if (e.type === 'conflict') {
    batch = reduceBatch(batch, e);
    alertFor(e, '');
    render();
    return;
  }
  const lane = e.run === undefined ? 0 : e.run;
  const before = batch.lanes[lane]?.state;
  batch = reduceBatch(batch, e);
  const l = batch.lanes[lane];
  if (!l) return;
  alertFor(e, l.title);
  narrate(narrationFor(e, { lines: narratorLines(), state: before, title: l.title }));
  if (e.type === 'log') startedAt.set(`${lane}:${e.stage}:log:${l.state.stages[e.stage].logs.length - 1}`, performance.now());
  if (e.type === 'output') startedAt.set(`${lane}:${e.stage}:out:${l.state.stages[e.stage].outputs.length - 1}`, performance.now());
  if (e.type === 'stage' && e.status !== 'idle' && !pinned && lane === follow) selected = { lane, stage: e.stage };
  render();
}

// Recorded mode: an event from a lane the presenter rejected is ignored; a gate holds only its own lane.
function onRecordedEvent(e) {
  if (dropped.has(e.run)) return;
  apply(e);
  if (e.type === 'clarify' && e.status === 'asking' && !recordedAnswered.has(e.run)) {
    return new Promise((resolve) => { heldGates.set(e.run, resolve); }); // wait for the person to answer or skip
  }
  if (e.type === 'stage' && e.stage === 'planner' && e.status === 'done') announceRecordedWarnings();
  if (e.type === 'gate' && e.status === 'waiting') {
    const held = new Promise((resolve) => { heldGates.set(e.run, resolve); });
    if (injectedReject === e.run) setTimeout(() => { if (heldGates.has(e.run)) decide(e.run, false); }, 2500 / speedFactor()); // long enough to see the gate
    announceRecordedConflicts();
    return held;
  }
}

function announceRecordedWarnings() {
  const planned = (i) => batch.lanes[i]?.state.stages.planner.status === 'done';
  for (const w of recordedWarnings) {
    if (!w.runs.every(planned) || batch.warnings.some((k) => k.runs[0] === w.runs[0] && k.runs[1] === w.runs[1])) continue;
    apply({ at: 0, type: 'conflict', status: 'warning', runs: w.runs, reason: w.reason });
  }
}

function announceRecordedConflicts() {
  const waiting = (i) => batch.lanes[i]?.state.gate === 'waiting' && !batch.lanes[i].state.outcome;
  for (const c of recordedConflicts) {
    if (!c.runs.every(waiting) || batch.conflicts.some((k) => k.runs[0] === c.runs[0] && k.runs[1] === c.runs[1])) continue;
    const at = Math.max(...c.runs.map((r) => batch.lanes[r].events.at(-1)?.at ?? 0));
    apply({ at, type: 'conflict', status: 'found', runs: c.runs, files: c.files, details: c.details });
  }
}

// The presenter (or you, live) keeps one of two clashing changes; the other is not shipped.
function resolveConflict(runs, keep) {
  if (keep === 'merge' && runMode !== 'live') { playRecordedMerge(runs); return; }
  if (keep === 'rebase' && runMode !== 'live') return; // only live runs can have shipped work to rebase on
  const drop = runs.find((r) => r !== keep);
  if (runMode === 'live') {
    fetch('/api/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runs, keep }) })
      .catch((err) => showMessage(t('err.server', { message: err.message })));
    return;
  }
  apply({ at: batch.lanes[keep].events.at(-1)?.at ?? 0, type: 'conflict', status: 'resolved', runs, keep });
  decide(drop, false);
}

// Recorded mode: plays the merge the scenario declares (an agent combines both changes, the second item ends merged).
async function playRecordedMerge(runs) {
  const [a, b] = runs;
  const script = recordedConflicts.find((k) => k.runs[0] === a && k.runs[1] === b)?.merge;
  if (!script) return;
  const last = (r) => batch.lanes[r].events.at(-1)?.at ?? 0;
  const signal = abort?.signal;
  apply({ at: Math.max(last(a), last(b)), type: 'conflict', status: 'merging', runs });
  await new Promise((resolve) => setTimeout(resolve, (script.delayMs ?? 2000) / speedFactor()));
  if (signal?.aborted || !running) return;
  apply({ run: a, at: last(a), type: 'log', stage: 'coder', text: script.log });
  apply({ run: a, at: last(a), type: 'output', stage: 'coder', kind: 'diff', content: script.diff });
  apply({ at: Math.max(last(a), last(b)), type: 'conflict', status: 'resolved', runs, keep: 'merged' });
  apply({ run: b, at: last(b), type: 'gate', stage: 'deployer', status: 'merged' });
  apply({ run: b, at: last(b), type: 'stage', stage: 'deployer', status: 'idle' });
  apply({ run: b, at: last(b), type: 'end', outcome: 'merged' });
  dropped.add(b);
  heldGates.get(b)?.();
  heldGates.delete(b);
}

function decide(lane, approved, raiseCap) {
  if (approved && blockedLanes(batch).has(lane)) return; // resolve the conflict first
  if (runMode === 'live') {
    const body = { approved, ...(liveTagged ? { run: lane } : {}), ...(raiseCap !== undefined ? { raiseCap } : {}) };
    fetch('/api/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .catch((err) => showMessage(t('err.server', { message: err.message })));
    return;
  }
  const release = heldGates.get(lane);
  if (!release) return;
  heldGates.delete(lane);
  if (!approved) {
    // Stamp local events with the lane's last real time so the lane's active time stays right.
    const at = batch.lanes[lane].events.at(-1)?.at ?? 0;
    const gate = batch.lanes[lane].events.findLast((e) => e.type === 'gate' && e.status === 'waiting'); // the gate being answered, of any kind
    const stage = gate?.stage ?? 'deployer';
    apply({ at, type: 'gate', ...(gate?.kind ? { kind: gate.kind, decision: 'stop', budget: gate.budget, policy: gate.policy } : {}), stage, status: 'rejected', run: lane });
    apply({ at, type: 'stage', stage, status: 'idle', run: lane });
    apply({ at, type: 'end', outcome: 'rejected', run: lane });
    dropped.add(lane);
  }
  release();
}

async function readStream(res, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    if (signal.aborted) return;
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

async function runLive(signal) {
  const reqs = splitRequirements($('requirement').value);
  if (reqs.length === 0) { showMessage(t('live.addOne')); return; }
  if (reqs.length > MAX_LANES) { showMessage(t('live.max', { max: MAX_LANES })); return; }
  const status = await fetch('/api/status').then((r) => r.json()).catch(() => null);
  if (!status?.live) {
    showMessage(t('live.needsKey'));
    return;
  }
  if (signal.aborted) return; // Reset happened while we waited for the status check
  liveTagged = reqs.length > 1;
  buildLanes(reqs.map((r) => shorten(r)));
  tabs.show('run');
  render();
  const res = await fetch(liveTagged ? '/api/batch' : '/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(liveTagged ? { requirements: reqs } : { requirement: reqs[0] }),
    signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || t('live.serverError', { status: res.status }));
  }
  await readStream(res, signal);
  const lost = unfinishedLanes(batch);
  if (!signal.aborted && lost.length) {
    showMessage(lost.length === 1 ? t('live.lost.one', { title: batch.lanes[lost[0]].title }) : t('live.lost.other', { count: lost.length }));
  }
}

// Failure injection: the presenter arms one for the next run. It applies once, and only to recorded runs.
function setArmed(key) {
  armed = INJECTIONS[key] ? key : 'none';
  $('armed').hidden = armed === 'none';
  $('armed-text').textContent = armed === 'none' ? '' : t('armed.text', { label: INJECTIONS[armed].label.toLowerCase() });
  document.dispatchEvent(new CustomEvent('factory:failure-set', { detail: armed }));
}
document.addEventListener('factory:arm-failure', (ev) => setArmed(ev.detail));

// Rollback drill (recorded runs): "something broke" opens a revert item that goes through the same pipeline.
const rollbacks = new Set(); // abort controllers of the reverts in flight
async function startRollback(i) {
  if (!canRollback(batch, i, runMode)) return;
  const events = revertEvents(batch.lanes[i]);
  const title = revertTitle(batch.lanes[i].title);
  batch = addLane(batch, title, i);
  const n = batch.lanes.length - 1;
  $('lanes').insertAdjacentHTML('beforeend', laneHtml(title, n));
  lanes.push(laneHandles($('lanes').children[n]));
  announce(t('announce.rollbackAdded', { title: batch.lanes[i].title }));
  render();
  lanes[n].el.scrollIntoView?.({ block: 'nearest' });
  const controller = new AbortController();
  rollbacks.add(controller);
  try {
    await replay(events, (e) => onRecordedEvent({ ...e, run: n }), { speed: speedFactor(), signal: controller.signal });
  } finally { rollbacks.delete(controller); }
}

async function runRecorded(signal) {
  const speed = speedFactor();
  if (SINGLE_RECORDING) {
    const events = await loadRecording(SINGLE_RECORDING);
    if (signal.aborted) return;
    buildLanes([t('app.workItem')]);
    tabs.show('run');
    render();
    await replay(events, (e) => onRecordedEvent({ ...e, run: 0 }), { speed, signal });
    return;
  }
  const loaded = await loadSelected();
  if (signal.aborted) return; // Reset happened while the recordings loaded: do not wipe the next run
  recordedConflicts = loaded.conflicts;
  recordedWarnings = loaded.warnings ?? [];
  injectedReject = null;
  if (armed !== 'none') {
    const file = INJECTIONS[armed]?.recording;
    const recordings = file ? { [file]: await loadRecording(`recordings/${file}`) } : {};
    if (signal.aborted) return;
    const out = injectFailure(loaded.lanes, armed, recordings);
    loaded.lanes = out.lanes;
    injectedReject = out.rejectLane;
    if (file) { recordedConflicts = []; recordedWarnings = []; } // the swapped item no longer matches what they describe
    setArmed('none');
  }
  recordedAnswered.clear();
  loaded.lanes.forEach((l, i) => { if (l.events.some((e) => e.type === 'clarify' && e.status !== 'asking')) recordedAnswered.add(i); });
  buildLanes(loaded.lanes.map((l) => l.title));
  tabs.show('run');
  render();
  await replayAll(loaded.lanes.map((l) => l.events), onRecordedEvent, { speed, signal });
}

function clearTransient() {
  for (const c of rollbacks) c.abort();
  rollbacks.clear();
  startedAt.clear();
  heldGates.clear();
  injectedReject = null;
  clarifyDraft.clear();
  dropped.clear();
  heldLanes.clear();
  lastPanelHtml = '';
  lastQueueHtml = '';
  captionShown = null;
  selected = null;
  lastDetail.length = 0;
  intro = null;
  pinned = false;
  follow = 0;
}

async function run() {
  if (running) return;
  running = true;
  showMessage('');
  clearTransient();
  mode = runMode = document.querySelector('input[name=mode]:checked').value;
  abort = new AbortController();
  const signal = abort.signal;
  render();
  try {
    if (mode === 'live' && armed !== 'none') { const note = t('armed.liveNote'); showMessage(note); announce(note); setArmed('none'); }
    await (mode === 'live' ? runLive(signal) : runRecorded(signal));
  } catch (err) {
    if (err.name !== 'AbortError' && !signal.aborted) showMessage(err.message);
  } finally {
    if (abort?.signal === signal) {
      running = false;
      render();
      if (mode === 'live' && !signal.aborted && batch.lanes.some((l) => l.events.length) && unfinishedLanes(batch).length === 0) {
        if (saveRun(store, scenarioBundle(batch))) refreshScenarioOptions();
      }
    }
  }
}

function reset() {
  clearNarrator();
  abort?.abort(); // live: drops the connection, so the server rejects every waiting gate (never an approve)
  for (const release of heldGates.values()) release(); // recorded: free lanes held at a gate so they can stop
  running = false;
  clearTransient();
  showMessage('');
  showIdleLanes();
  tabs.show('setup');
}

// ---------- idle board and mode switching ----------

async function showIdleLanes() {
  let titles = [];
  if (mode === 'live') {
    titles = splitRequirements($('requirement').value).slice(0, MAX_LANES).map((r) => shorten(r));
  } else if (SINGLE_RECORDING) {
    titles = [t('app.workItem')];
  } else {
    recordedItems ??= await loadSelected().then((sc) => sc.lanes.map((l) => ({ title: l.title, text: requestText(l.events) }))).catch(() => []);
    titles = recordedItems.map((i) => i.title);
  }
  if (running) return;
  buildLanes(titles);
  paintRequests(titles.length);
  render();
}

// The note and list on the Set up tab (the titles and request text are the recording's own words).
function paintRequests(count = lanes.length) {
  $('recorded-note').textContent = mode === 'recorded' && count > 1
    ? t('idle.many', { count })
    : mode === 'recorded' ? t('idle.one') : '';
  $('request-list').innerHTML = mode === 'recorded' && !SINGLE_RECORDING
    ? (recordedItems ?? []).map((i) => `<li><strong>${esc(i.title)}</strong>${i.text ? `<p>${esc(i.text)}</p>` : ''}</li>`).join('')
    : '';
}

// Texts that depend on the project the server was started on (live mode).
function paintProject() {
  $('requirement').placeholder = ownProject ? t('live.placeholder', { name: ownProject.name }) : '';
  $('project-note-text').textContent = ownProject ? t('live.projectNote', { name: ownProject.name, files: ownProject.files, command: ownProject.testCommand, writable: ownProject.writable.join(', ') }) : '';
}

function applyMode() {
  mode = document.querySelector('input[name=mode]:checked').value;
  const live = mode === 'live';
  $('requirement').hidden = !live;
  $('req-help').hidden = !live;
  $('recorded-note').hidden = live;
  $('scenario-label').hidden = live;
  $('file-row').hidden = live;
  $('req-label').hidden = !live;
  $('intake').hidden = !live;
  $('request-list').hidden = live;
  if (live && !ownProject && !$('requirement').value) $('requirement').value = LIVE_PREFILL;
  paintProject();
  $('project-note').hidden = !(live && ownProject);
  if (!running) showIdleLanes();
}

// ---------- wiring ----------

$('intake-run').addEventListener('click', async () => {
  const ticket = $('ticket').value.trim();
  const status = (text) => { $('intake-status').textContent = text; };
  if (!ticket) { status(t('intake.paste')); return; }
  const lines = splitRequirements($('requirement').value);
  if (lines.length >= MAX_LANES) { status(t('intake.full', { max: MAX_LANES })); return; }
  $('intake-run').disabled = true;
  status(t('intake.reading'));
  try {
    const res = await fetch('/api/intake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    $('requirement').value = [...lines, data.text].join('\n');
    $('ticket').value = '';
    status(t(data.criteria.length === 1 ? 'intake.added.one' : 'intake.added.other', { title: data.title, count: data.criteria.length }));
    if (!running) showIdleLanes();
  } catch (err) {
    status(t('intake.fail', { message: err.message }));
  } finally {
    $('intake-run').disabled = false;
  }
});
$('run').addEventListener('click', run);
$('reset').addEventListener('click', reset);
$('lanes').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-save-lane]');
  if (b) saveFile(`software-factory-item-${Number(b.dataset.saveLane) + 1}.json`, laneRecording(batch, Number(b.dataset.saveLane)));
});
for (const id of ['compare-a', 'compare-b']) {
  for (const [k, p] of Object.entries(PRESETS)) $(id).add(new Option(p.label, k));
}
$('compare-a').value = 'strict';
$('compare-b').value = 'fast';
$('compare-a').addEventListener('change', renderCompare);
$('compare-b').addEventListener('change', renderCompare);
$('tab-audit').addEventListener('click', renderAudit);
for (const tab of document.querySelectorAll('[role=tab]')) tab.addEventListener('click', renderSummary); // the banner hides on Results
$('audit-json').addEventListener('click', async () => saveFile('software-factory-audit.json', await sealAudit(auditBundle(batch, policy, new Date(), rules))));
$('audit-csv').addEventListener('click', () => {
  const csv = auditCsv(auditEntries(batch));
  const found = findSecrets(csv);
  if (found.length) showMessage(t('audit.notSaved', { what: secretName(found[0]) }));
  else download('software-factory-audit.csv', csv, 'text/csv');
});
$('save-run').addEventListener('click', () => saveFile('software-factory-run.json', scenarioBundle(batch)));
$('copy-link').addEventListener('click', async () => {
  const bundle = scenarioBundle(batch);
  const found = findSecrets(JSON.stringify(bundle));
  if (found.length) { showMessage(t('share.noLink', { what: secretName(found[0]) })); return; }
  try {
    const url = await shareUrl(bundle, location.href);
    try { await navigator.clipboard.writeText(url); showMessage(t('share.copied')); }
    catch { window.prompt(t('share.prompt'), url); }
  } catch (err) { showMessage(err.message); }
});

// A replay link carries the whole run after the # in the address.
async function openSharedRun() {
  const text = runFromHash(location.hash);
  if (!text) return;
  try {
    loadedRun = parseBundle(await decodeRun(text));
  } catch (err) {
    showMessage(err.message);
    return;
  }
  history.replaceState(null, '', location.pathname + location.search);
  refreshScenarioOptions();
  $('scenario').value = 'file';
  recordedItems = null;
  showIdleLanes();
  tabs.show('setup');
  showMessage(t(loadedRun.lanes.length === 1 ? 'share.opened.one' : 'share.opened.other', { count: loadedRun.lanes.length }));
}

$('load-file').addEventListener('change', async () => {
  const file = $('load-file').files[0];
  $('load-file').value = '';
  if (!file || running) return;
  try {
    if (file.size > 2_000_000) throw new Error(t('file.tooLarge'));
    loadedRun = parseBundle(JSON.parse(await file.text()));
  } catch (err) {
    showMessage(err instanceof SyntaxError ? t('file.notJson') : err.message);
    return;
  }
  refreshScenarioOptions();
  $('scenario').value = 'file';
  recordedItems = null;
  showMessage(t('file.loaded', { count: loadedRun.lanes.length }));
  showIdleLanes();
});
refreshScenarioOptions();
$('scenario').addEventListener('change', () => { recordedItems = null; if (!running) showIdleLanes(); });
for (const radio of document.querySelectorAll('input[name=mode]')) radio.addEventListener('change', applyMode);
$('requirement').addEventListener('input', () => { if (!running && mode === 'live') showIdleLanes(); });
$('manual-minutes').addEventListener('input', renderItemCosts);
$('queue-list').addEventListener('input', (ev) => { if (ev.target.matches('input[data-q], input[data-cap]')) clarifyDraft.set(ev.target.dataset.key, ev.target.value); });
$('queue-list').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.matches('input[data-q]')) { ev.preventDefault(); ev.target.closest('li').querySelector('[data-act=answer]').click(); } });
$('queue-list').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-act]');
  if (!btn) return;
  if (btn.dataset.act === 'answer' || btn.dataset.act === 'skip-questions') {
    const card = btn.closest('li');
    const lane = Number(card.dataset.lane);
    answerQuestions(lane, btn.dataset.act === 'answer' ? [...card.querySelectorAll('input[data-q]')].map((i) => i.value) : null);
    return;
  }
  if (btn.dataset.act === 'raise') {
    const card = btn.closest('li');
    const box = card.querySelector('input[data-cap]');
    const error = card.querySelector('.field-error');
    const cap = Number(box.value);
    const ok = box.value.trim() !== '' && Number.isFinite(cap) && cap > Number(btn.dataset.floor) && cap <= 100000;
    box.setAttribute('aria-invalid', String(!ok));
    error.hidden = ok;
    error.textContent = ok ? '' : t('gate.budget.raiseInvalid');
    if (ok) { clarifyDraft.delete(box.dataset.key); decide(Number(card.dataset.lane), true, cap); } else { box.focus(); announce(t('gate.budget.raiseInvalid')); }
    return;
  }
  if (btn.dataset.act === 'reject-conflict') { decide(Number(btn.dataset.lane), false); return; }
  if (['keep', 'merge', 'rebase'].includes(btn.dataset.act)) {
    resolveConflict(btn.dataset.runs.split(',').map(Number), btn.dataset.act === 'keep' ? Number(btn.dataset.keep) : btn.dataset.act);
    return;
  }
  decide(Number(btn.closest('li').dataset.lane), btn.dataset.act === 'approve');
});
$('to-team').addEventListener('click', () => {
  ({ selected, intro, pinned } = toTeam());
  lastPanelHtml = '';
  captionShown = null;
  render();
  $('panel-title').focus?.();
});
function laneCommand(lane, act) {
  if (runMode === 'live') {
    const action = act === 'hold' ? (heldLanes.has(lane) ? 'resume' : 'hold') : 'stop';
    fetch('/api/lane', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ run: lane, action }) })
      .then((res) => {
        if (!res.ok) return res.json().then((b) => showMessage(b.error || t('err.generic')));
        if (action === 'hold') heldLanes.add(lane); else heldLanes.delete(lane);
        render();
      })
      .catch((err) => showMessage(t('err.server', { message: err.message })));
    return;
  }
  if (act !== 'stop' || batch.lanes[lane].state.outcome) return;
  // Recorded mode: end the lane here and ignore the rest of its recording, like Reject does.
  const at = batch.lanes[lane].events.at(-1)?.at ?? 0;
  const busy = STAGE_IDS.find((id) => batch.lanes[lane].state.stages[id].status === 'running');
  if (busy) apply({ at, type: 'stage', stage: busy, status: 'idle', run: lane });
  apply({ at, type: 'end', outcome: 'stopped', run: lane });
  dropped.add(lane);
  const release = heldGates.get(lane);
  heldGates.delete(lane);
  release?.();
  announce(t('announce.stopped', { title: batch.lanes[lane].title }));
}

for (const b of document.querySelectorAll('.view-switch button')) b.addEventListener('click', () => setView(b.dataset.view, { focus: true }));
$('board-close').addEventListener('click', closeCard);
$('lanes').addEventListener('click', (ev) => {
  if (ev.target.closest('button[data-close-detail]')) {
    const lane = Number(ev.target.closest('.lane').dataset.lane);
    ({ selected, intro, pinned } = toTeam());
    render();
    lanes[lane].el.querySelector('button[data-stage]').focus();
    return;
  }
  const ctl = ev.target.closest('button[data-act]');
  if (ctl?.dataset.act === 'rollback') { startRollback(Number(ctl.closest('.lane').dataset.lane)).catch((err) => showMessage(err.message)); return; }
  if (ctl) { laneCommand(Number(ctl.closest('.lane').dataset.lane), ctl.dataset.act); return; }
  const b = ev.target.closest('button[data-stage]');
  if (!b) return;
  const lane = Number(b.closest('.lane').dataset.lane);
  selected = { lane, stage: b.dataset.stage };
  intro = null;
  follow = lane;
  pinned = true;
  lastPanelHtml = '';
  lastDetail.length = 0;
  render();
  const info = captionFor(batch.lanes[lane].state.stages, b.dataset.stage);
  if (info) announce(`${STAGE_NAMES[b.dataset.stage]}. ${info.what}`);
});
$('panel-body').addEventListener('click', (ev) => {
  const card = ev.target.closest('.team-card');
  const back = ev.target.closest('[data-act=back]');
  if (!card && !back) return;
  intro = card ? card.dataset.stage : null;
  lastPanelHtml = '';
  captionShown = null;
  render();
  if (card) announce(`${STAGE_NAMES[card.dataset.stage]}. ${STAGE_INFO[card.dataset.stage].what}`);
});
$('motion').checked = motion;
document.body.classList.toggle('no-motion', !motion);
$('motion').addEventListener('change', () => {
  motion = $('motion').checked;
  document.body.classList.toggle('no-motion', !motion);
  render();
});
addEventListener('resize', () => render());

const savedFlag = (key) => { try { return localStorage.getItem(key) === 'on'; } catch { return false; } };
const saveFlag = (key, on) => { try { localStorage.setItem(key, on ? 'on' : 'off'); } catch { /* storage blocked */ } };
narratorOn = savedFlag('sf-narrator');
speakOn = speaker.supported && savedFlag('sf-narrator-speak');
$('narrator-on').checked = narratorOn;
$('narrator-speak').checked = speakOn;
// Read aloud shows only once the browser has a voice (some report them late, some never do).
speaker.onVoices((ready) => { $('speak-label').hidden = !ready; if (!ready) speaker.stop(); });
$('narrator-on').addEventListener('change', () => { narratorOn = $('narrator-on').checked; saveFlag('sf-narrator', narratorOn); if (!narratorOn) clearNarrator(); });
$('narrator-speak').addEventListener('change', () => { speakOn = $('narrator-speak').checked; saveFlag('sf-narrator-speak', speakOn); if (!speakOn) speaker.stop(); });

let savedSound = null;
try { savedSound = localStorage.getItem('sf-sound'); } catch { /* storage blocked */ }
soundOn = soundDefault({ saved: savedSound, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches });
$('sound').checked = soundOn;
$('sound').addEventListener('change', () => {
  soundOn = $('sound').checked;
  try { localStorage.setItem('sf-sound', soundOn ? 'on' : 'off'); } catch { /* storage blocked */ }
  if (soundOn) { sound.unlock(); sound.play('done'); }
});
$('run').addEventListener('click', () => sound.unlock());
let savedVolume = null;
try { savedVolume = localStorage.getItem('sf-volume'); } catch { /* storage blocked */ }
$('volume').value = String(clampVolume(savedVolume));
sound.setVolume($('volume').value);
$('volume').addEventListener('input', () => {
  sound.setVolume($('volume').value);
  try { localStorage.setItem('sf-volume', $('volume').value); } catch { /* storage blocked */ }
});
$('volume').addEventListener('change', () => { if (soundOn) { sound.unlock(); sound.play('done'); } }); // a sample at the new level
addEventListener('keydown', (ev) => {
  if (!isMuteKey(ev)) return;
  $('sound').checked = !$('sound').checked;
  $('sound').dispatchEvent(new Event('change'));
  announce(t($('sound').checked ? 'announce.soundOn' : 'announce.soundOff'));
});
// ---------- keyboard shortcuts (single keys; never while typing) ----------
function decideFirstWaiting(approved) {
  // The A key only approves an approval. A gate of another kind (a budget pause) needs a deliberate click.
  const i = firstWaiting(approved ? batch.lanes.map((l) => ((l.state.gateKind ?? 'approval') === 'approval' ? l : null)) : batch.lanes);
  if (i < 0) { announce(approved && firstWaiting(batch.lanes) >= 0 ? t('announce.gateNeedsClick') : t('announce.nothingWaiting')); return; }
  if (approved && blockedLanes(batch).has(i)) { announce(t('announce.resolveFirst')); return; }
  decide(i, approved);
}
const paintShortcuts = () => { $('shortcuts-body').innerHTML = SHORTCUTS.map((x) => `<tr><td><kbd>${esc(x.keys)}</kbd></td><td>${esc(x.what)}</td></tr>`).join(''); };
paintShortcuts();
for (const b of document.querySelectorAll('[data-print]')) b.addEventListener('click', () => print());
const helpDialog = $('shortcuts');
const openHelp = () => { if (!helpDialog.open) helpDialog.showModal(); };
$('shortcuts-open').addEventListener('click', openHelp);
$('shortcuts-close').addEventListener('click', () => helpDialog.close());
helpDialog.addEventListener('click', (ev) => { if (ev.target === helpDialog) helpDialog.close(); }); // click on the backdrop
addEventListener('keydown', (ev) => {
  if (helpDialog.open) return; // the dialog handles Escape itself
  const act = shortcutFor(ev);
  if (!act) return;
  if (act.do === 'help') { ev.preventDefault(); openHelp(); }
  else if (act.do === 'approve') decideFirstWaiting(true);
  else if (act.do === 'reject') decideFirstWaiting(false);
  else if (act.do === 'start') { if (!$('run').disabled && !running) $('run').click(); }
  else if (act.do === 'tab') tabs.show(act.tab);
});
let paintNotifyTitle = () => {};
if (!canNotify()) {
  $('notify').disabled = true;
  paintNotifyTitle = () => { $('notify-label').title = t('notify.unsupported'); };
  paintNotifyTitle();
} else {
  const setNotify = (on, note) => { notifyOn = on; $('notify').checked = on; try { localStorage.setItem('sf-notify', on ? 'on' : 'off'); } catch { /* storage blocked */ } if (note) showMessage(note); };
  $('notify').addEventListener('change', async () => {
    if (!$('notify').checked) { setNotify(false); return; }
    let result = Notification.permission;
    if (result === 'default') result = await Notification.requestPermission();
    if (result !== 'granted') {
      setNotify(false, result === 'denied'
        ? t('notify.blocked')
        : t('notify.notAllowed'));
      return;
    }
    setNotify(true, t('notify.on'));
    showNotification({ title: t('notify.sampleTitle'), body: t('notify.sampleBody') });
  });
  let saved = null;
  try { saved = localStorage.getItem('sf-notify'); } catch { /* storage blocked */ }
  if (saved === 'on' && Notification.permission === 'granted') { notifyOn = true; $('notify').checked = true; }
}

let liveKey = null; // whether the server has an API key (known once /api/status answers)
const paintLiveTitle = () => { $('live-label').title = t(!liveAvailable ? 'live.titleLocal' : liveKey ? 'live.titleReady' : 'live.titleNoKey'); };
$('live-label').classList.add('disabled');
paintLiveTitle();
fetch('/api/status').then((r) => (r.ok ? r.json() : null)).then((s) => {
  if (!s) return;
  setActiveProvider(s.provider);
  $('local-only-note').hidden = !s.localOnly;
  if (s.policy) { policy = { ...DEFAULT_POLICY, ...s.policy }; }
  if (Array.isArray(s.rules)) rules = s.rules;
  renderPolicy();
  render();
  shipTargets = s.project?.targets ?? [];
  renderShipped();
  if (s.project?.custom) {
    ownProject = s.project;
    applyMode();
  }
  liveAvailable = true;
  $('live-radio').disabled = running;
  $('live-label').classList.remove('disabled');
  liveKey = Boolean(s.live);
  paintLiveTitle();
}).catch(() => {});
applyMode();
renderPolicy();
const settingsTab = initSettings({
  announce,
  saveFile,
  onSettings: (s) => { policy = { ...DEFAULT_POLICY, ...s.policy }; agents = s.agents; pullRequest = s.pullRequest ?? DEFAULT_SETTINGS.pullRequest; renderPolicy(); render(); },
});
settingsTab.load();
openSharedRun();
// Optional per-client branding (web/theme.json). The file ships with the default values.
fetch('theme.json').then((r) => (r.ok ? r.json() : null)).then((raw) => {
  if (!raw) return;
  const { theme, problems } = validateTheme(raw);
  applyTheme(theme);
  currentTheme = theme;
  applyBrand();
  if (theme.requests.length) {
    LIVE_PREFILL = theme.requests.join('\n');
    if (mode === 'live' && !running && !$('requirement').value) $('requirement').value = LIVE_PREFILL;
  }
  if (problems.length) showMessage(t('theme.ignored', { problem: problems[0] }));
}).catch(() => {});

// ---------- language ----------

// The header and tab title: the client's theme name and tagline when it set its own, else the translated defaults.
function applyBrand() {
  const name = currentTheme.name === DEFAULT_THEME.name ? t('app.name') : currentTheme.name;
  const tagline = currentTheme.tagline === DEFAULT_THEME.tagline ? t('app.tagline') : currentTheme.tagline;
  const brand = document.querySelector('h1 span');
  if (brand) brand.textContent = name;
  const sub = document.querySelector('.sub');
  if (sub) sub.textContent = tagline;
  baseTitle = t('app.title', { name });
  document.title = baseTitle;
}

// Redraws everything that is words, in the language that was just chosen. No reload: the batch, the
// replay and what the person typed stay as they are. (The static text was already filled in by setLang.)
function relocalize() {
  applyBrand();
  speaker.setLang(speechLang());
  refreshScenarioOptions();
  // Preset names in the compare menus.
  for (const id of ['compare-a', 'compare-b']) {
    const keep = $(id).value;
    $(id).innerHTML = '';
    for (const [k, p] of Object.entries(PRESETS)) $(id).add(new Option(p.label, k));
    $(id).value = keep;
  }
  // The lane cards are built from strings, so rebuild them from the batch (their titles are the recording's own words).
  $('lanes').innerHTML = batch.lanes.map((l, i) => laneHtml(l.title, i)).join('');
  lanes = [...$('lanes').children].map(laneHandles);
  lastPanelHtml = ''; lastQueueHtml = ''; captionShown = null; lastDetail.length = 0;
  boardUi.reset();
  paintShortcuts();
  paintProject();
  paintLiveTitle();
  paintNotifyTitle();
  paintRequests();
  renderPolicy();
  if (!$('narrator').hidden) clearNarrator(); // a sentence in the old language would be stale
  render();
}
onLangChange(relocalize);

const langSelect = $('lang');
for (const l of LANGUAGES) langSelect.add(new Option(l.name, l.code));
langSelect.value = getLang();
langSelect.addEventListener('change', () => {
  setLang(langSelect.value, { store });
  announce(t('lang.changed', { language: LANGUAGES.find((l) => l.code === getLang()).name }));
});
applyBrand();

initPresenter({ announce });
initTour({ announce });
