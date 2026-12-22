import { AGENT_NAMES, AGENT_LABELS, OPTIONAL_AGENTS, MODELS, MAX_INSTRUCTIONS, TOKEN_RANGE, DEFAULT_SETTINGS, validateSettings, changedFields, toConfig } from './settings.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));
const idOf = (path) => `f-${path.replace(/\./g, '-')}`;

const RULES = [
  { path: 'maxFixes', label: 'Fix attempts', kind: 'number', min: 0, max: 5, help: 'How many times the coding agent may fix its own work after the tests fail, 0 to 5. At 0 an item stops at the first failure.' },
  { path: 'securityBlocksOn', label: 'Security strictness', kind: 'select', options: [['high', 'Stop for serious (high) findings'], ['medium', 'Stop for medium and serious findings']], help: 'With serious only, a medium finding goes back to the coder once.' },
  { path: 'approvals', label: 'Approvals', kind: 'select', options: [['1', 'One person approves'], ['2', 'Two approvals'], ['auto', 'Automatic when nothing was found']], help: 'Automatic ships a clean item by itself. Anything with a finding still waits for a person.' },
  { path: 'maxParallel', label: 'Items at once', kind: 'number', min: 1, max: 4, help: 'How many items work at the same time, 1 to 4.' },
];

const PULL_REQUEST = [
  { path: 'pullRequest.enabled', label: 'Pull requests', kind: 'check', checkLabel: 'Open a pull request after approval', help: 'Off means the deploy is the simulated one. On, the deployer opens a pull request and never merges it.' },
  { path: 'pullRequest.repo', label: 'Sandbox repository', kind: 'line', help: 'owner/name, for example acme/sandbox. Use a throwaway repository: a branch is created and files are committed to it.' },
  { path: 'pullRequest.base', label: 'Base branch', kind: 'line', help: 'The branch the pull request is opened against, for example main.' },
];

const get = (s, path) => (path.startsWith('agents.') ? path.split('.').slice(1).reduce((o, k) => o[k], s.agents)
  : path.startsWith('pullRequest.') ? s.pullRequest[path.split('.')[1]] : s.policy[path]);
const set = (s, path, v) => {
  if (path.startsWith('pullRequest.')) { s.pullRequest[path.split('.')[1]] = v; return; }
  if (!path.startsWith('agents.')) { s.policy[path] = v; return; }
  const [, name, key] = path.split('.');
  s.agents[name][key] = v;
};

function control(f, value, disabled) {
  const id = idOf(f.path);
  const base = `id="${id}" data-path="${f.path}" aria-describedby="h-${id} e-${id}"${disabled ? ' disabled' : ''}`;
  if (f.kind === 'select') return `<select ${base} class="plain">${f.options.map(([v, l]) => `<option value="${esc(v)}"${String(value) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  if (f.kind === 'number') return `<input type="number" ${base} min="${f.min}" max="${f.max}" step="${f.step ?? 1}" value="${Number.isFinite(value) ? value : ''}">`;
  if (f.kind === 'text') return `<textarea ${base} rows="3">${esc(value)}</textarea>`;
  if (f.kind === 'line') return `<input type="text" ${base} value="${esc(value)}" autocomplete="off" spellcheck="false">`;
  if (f.kind === 'line') return `<input type="text" ${base} value="${esc(value)}" autocomplete="off" spellcheck="false">`;
  return `<label class="check"><input type="checkbox" ${base}${value ? ' checked' : ''}> ${esc(f.checkLabel)}</label>`;
}

function fieldHtml(f, value, disabled) {
  const id = idOf(f.path);
  const label = f.kind === 'check' ? `<span class="field-label">${esc(f.label)}</span>` : `<label for="${id}" class="field-label">${esc(f.label)}</label>`;
  return `<div class="field" data-field="${f.path}">
    <div class="field-head">${label} <span class="pill note changed" hidden>Changed from default</span></div>
    ${control(f, value, disabled)}
    <p class="muted field-help" id="h-${id}">${esc(f.help ?? '')}${f.kind === 'text' ? ` <span class="counter" data-counter="${f.path}"></span>` : ''}</p>
    ${f.kind === 'text' ? '<p class="muted format-note">The built-in reply format is fixed. It always applies after your instructions, so they cannot break how the agent answers.</p>' : ''}
    <p class="field-error" id="e-${id}" hidden></p>
  </div>`;
}

const agentFields = (name) => [
  { path: `agents.${name}.model`, label: 'Model', kind: 'select', options: MODELS.map((m) => [m.id, m.label]), help: '' },
  { path: `agents.${name}.instructions`, label: 'Extra instructions', kind: 'text', help: `Added after the built-in prompt. Up to ${MAX_INSTRUCTIONS} characters.` },
  { path: `agents.${name}.maxTokens`, label: 'Longest reply (tokens)', kind: 'number', min: TOKEN_RANGE[0], max: TOKEN_RANGE[1], step: 128, help: `${TOKEN_RANGE[0]} to ${TOKEN_RANGE[1]}.` },
  ...(OPTIONAL_AGENTS.includes(name) ? [{ path: `agents.${name}.enabled`, label: 'Switch', kind: 'check', checkLabel: 'Run this agent', help: name === 'comparer' ? 'Off means no early overlap warning.' : name === 'clarifier' ? 'On means a vague request pauses for one or two questions before planning. Off by default.' : 'Off means the security review step is skipped.' }] : []),
];

// Builds the Settings tab. `onSettings(settings)` is told about every settings object the page should use
// (the saved ones, or the defaults when there is no server to ask).
export function initSettings({ announce = () => {}, onSettings = () => {}, saveFile, fetchFn = fetch } = {}) {
  const root = document.getElementById('settings-form');
  let saved = clone(DEFAULT_SETTINGS);
  let draft = clone(DEFAULT_SETTINGS);
  let defaults = clone(DEFAULT_SETTINGS);
  let readOnly = true;
  let reason = 'Loading the settings…';
  let tokenNote = 'The GitHub token is never entered here. Set FACTORY_GITHUB_TOKEN in the shell that starts the server, as a fine-grained token limited to the sandbox repository (contents and pull requests: write).';
  const q = (sel) => root.querySelector(sel);
  const note = document.getElementById('settings-note');
  const summary = document.getElementById('settings-summary');
  const problems = document.getElementById('settings-problems');

  function build() {
    const fields = (list) => list.map((f) => fieldHtml(f, get(draft, f.path), readOnly)).join('');
    root.innerHTML = `
      <fieldset class="settings-group"><legend>Factory rules</legend><div class="field-grid">${fields(RULES)}</div></fieldset>
      <fieldset class="settings-group"><legend>Pull requests</legend><div class="field-grid">${fields(PULL_REQUEST)}</div>
        <p class="muted" id="pr-token-note">${esc(tokenNote)}</p></fieldset>
      <div class="agent-grid">${AGENT_NAMES.map((n) => `<fieldset class="settings-group agent"><legend>${esc(AGENT_LABELS[n])}</legend>${fields(agentFields(n))}</fieldset>`).join('')}</div>
      <p class="actions">
        <button type="submit" class="primary" id="settings-save"${readOnly ? ' disabled' : ''}>Save</button>
        <button type="button" id="settings-discard"${readOnly ? ' disabled' : ''}>Discard changes</button>
        <button type="button" id="settings-reset"${readOnly ? ' disabled' : ''}>Reset to defaults</button>
        <button type="button" id="settings-export">Download as factory.config.json</button>
        <label class="file-button${readOnly ? ' disabled' : ''}">Load from a file <input type="file" id="settings-import" accept=".json,application/json"${readOnly ? ' disabled' : ''}></label>
      </p>`;
    refresh();
  }

  function fieldMeta() {
    return [...RULES, ...PULL_REQUEST, ...AGENT_NAMES.flatMap(agentFields)];
  }

  // Updates the "Changed" markers, counters and the summary line from the draft.
  function refresh() {
    const changed = new Set(changedFields(draft));
    const different = (path) => get(draft, path) !== get(defaults, path) || (Number.isNaN(get(draft, path)));
    for (const f of fieldMeta()) {
      const wrap = q(`[data-field="${f.path}"]`);
      if (wrap) wrap.querySelector('.changed').hidden = !(changed.has(f.path) || different(f.path));
    }
    for (const n of AGENT_NAMES) {
      const c = q(`[data-counter="agents.${n}.instructions"]`);
      if (c) c.textContent = `${draft.agents[n].instructions.length} / ${MAX_INSTRUCTIONS}`;
    }
    const n = changedFields(draft).length;
    summary.textContent = n === 0 ? 'No settings differ from the defaults.' : `${n} setting${n === 1 ? '' : 's'} differ${n === 1 ? 's' : ''} from the defaults.`;
  }

  function fill() { // writes the draft into the controls
    for (const f of fieldMeta()) {
      const el = q(`#${idOf(f.path)}`);
      if (!el) continue;
      const v = get(draft, f.path);
      if (f.kind === 'check') el.checked = Boolean(v);
      else el.value = f.kind === 'number' ? (Number.isFinite(v) ? v : '') : String(v);
    }
    clearErrors();
    refresh();
  }

  function clearErrors() {
    problems.hidden = true;
    problems.textContent = '';
    for (const el of root.querySelectorAll('.field-error')) { el.hidden = true; el.textContent = ''; }
    for (const el of root.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
  }

  function showErrors(errors) {
    clearErrors();
    let first = null;
    const loose = [];
    for (const e of errors) {
      const el = root.querySelector(`#${idOf(e.path)}`);
      if (!el) { loose.push(e.message); continue; }
      const msg = root.querySelector(`#e-${idOf(e.path)}`);
      msg.textContent = e.message;
      msg.hidden = false;
      el.setAttribute('aria-invalid', 'true');
      first ??= el;
    }
    const count = errors.length;
    problems.textContent = `${count} problem${count === 1 ? '' : 's'} found, so nothing was saved.${loose.length ? ` ${loose.join(' ')}` : ''}${first ? ' Fix the marked fields and save again.' : ''}`;
    problems.hidden = false;
    announce(problems.textContent);
    first?.focus();
  }

  function readControl(el) {
    const path = el.dataset.path;
    const f = fieldMeta().find((x) => x.path === path);
    if (f.kind === 'check') return el.checked;
    if (f.kind === 'number') return el.value === '' ? NaN : Number(el.value);
    if (path === 'approvals') return el.value === 'auto' ? 'auto' : Number(el.value);
    return el.value;
  }

  root.addEventListener('input', (ev) => {
    const el = ev.target.closest('[data-path]');
    if (!el || readOnly) return;
    set(draft, el.dataset.path, readControl(el));
    const msg = root.querySelector(`#e-${idOf(el.dataset.path)}`);
    if (msg) { msg.hidden = true; el.removeAttribute('aria-invalid'); }
    refresh();
  });
  root.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-path]');
    if (!el || readOnly || el.tagName === 'TEXTAREA') return;
    set(draft, el.dataset.path, readControl(el));
    refresh();
  });

  const validate = () => validateSettings(toConfig(draft));

  root.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (readOnly) return;
    const { errors } = validate();
    if (errors.length) { showErrors(errors); return; }
    try {
      const res = await fetchFn('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(toConfig(draft)) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (Array.isArray(body.errors) && body.errors.length) showErrors(body.errors);
        else { problems.textContent = body.error ?? `The server said HTTP ${res.status}.`; problems.hidden = false; announce(problems.textContent); }
        return;
      }
      saved = clone(body.settings);
      draft = clone(body.settings);
      fill();
      onSettings(saved);
      announce('Settings saved. They apply to the next run.');
      summary.textContent = `Saved. ${summary.textContent}`;
    } catch (err) {
      problems.textContent = `Could not reach the server: ${err.message}`;
      problems.hidden = false;
      announce(problems.textContent);
    }
  });

  root.addEventListener('click', (ev) => {
    const id = ev.target.id;
    if (id === 'settings-discard') { draft = clone(saved); fill(); announce('Changes discarded.'); }
    if (id === 'settings-reset') { draft = clone(defaults); fill(); announce('Every setting is back at its default. Press Save to keep that.'); }
    if (id === 'settings-export') {
      const { errors } = validate();
      if (errors.length) { showErrors(errors); return; }
      saveFile?.('factory.config.json', toConfig(draft));
    }
  });
  root.addEventListener('change', async (ev) => {
    if (ev.target.id !== 'settings-import') return;
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file || readOnly) return;
    let data;
    try {
      if (file.size > 200_000) throw new Error('The file is too large to be a settings file.');
      data = JSON.parse(await file.text());
    } catch (err) {
      problems.textContent = err instanceof SyntaxError ? 'That file is not valid JSON.' : err.message;
      problems.hidden = false;
      announce(problems.textContent);
      return;
    }
    const { settings, errors } = validateSettings(data);
    if (errors.length) { problems.textContent = `That file was not loaded: ${errors[0].message}`; problems.hidden = false; announce(problems.textContent); return; }
    draft = clone(settings);
    fill();
    announce('Loaded from the file. Press Save to keep these settings.');
  });

  async function load() {
    try {
      const res = await fetchFn('/api/settings');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      saved = clone(body.settings);
      draft = clone(body.settings);
      defaults = clone(body.defaults);
      readOnly = !body.canEdit;
      const status = await fetchFn('/api/status').then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (status?.pullRequest) tokenNote += status.pullRequest.ready ? ' The server found FACTORY_GITHUB_TOKEN.' : ' The server did not find FACTORY_GITHUB_TOKEN, so runs are refused while pull requests are on.';
      reason = readOnly ? 'The server has no config file to write, so these settings are read-only.' : 'Changes are written to factory.config.json and apply to the next run on this server.';
    } catch {
      saved = clone(DEFAULT_SETTINGS);
      draft = clone(DEFAULT_SETTINGS);
      readOnly = true;
      reason = 'This is the recorded demo, with no server behind it, so the settings are read-only and show the defaults. Run the page locally with npm start to change them.';
    }
    note.textContent = reason;
    build();
    if (!readOnly || reason.startsWith('The server has no config')) onSettings(saved); // with no server, the page keeps what /api/status or the defaults gave it
  }

  build();
  return { load };
}
