import { t, onLangChange } from './i18n.js';
import { AGENT_NAMES, MAX_INSTRUCTIONS, DEFAULT_SETTINGS, validateSettings, toConfig, setActiveProvider } from './settings.js';
import { STRINGS, sections, allFields, getValue as get, setValue as set, differs, customisedSummary, summaryText, matchingPaths, visibleSections, filterMessage } from './settings-view.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));
const idOf = (path) => `f-${path.replace(/\./g, '-')}`;

function control(f, value, disabled) {
  const id = idOf(f.path);
  const base = `id="${id}" data-path="${f.path}" aria-describedby="h-${id} e-${id}"${disabled ? ' disabled' : ''}`;
  if (f.kind === 'select') return `<select ${base} class="plain">${f.options.map(([v, l]) => `<option value="${esc(v)}"${String(value) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  if (f.kind === 'number') return `<input type="number" ${base} min="${f.min}" max="${f.max}" step="${f.step ?? 1}" value="${Number.isFinite(value) ? value : ''}">`;
  if (f.kind === 'text') return `<textarea ${base} rows="3">${esc(value)}</textarea>`;
  if (f.kind === 'line') return `<input type="text" ${base} value="${esc(value)}" autocomplete="off" spellcheck="false">`;
  return `<label class="check"><input type="checkbox" ${base}${value ? ' checked' : ''}> ${esc(f.checkLabel)}</label>`;
}

function fieldHtml(f, value, disabled) {
  const id = idOf(f.path);
  const label = f.kind === 'check' ? `<span class="field-label">${esc(f.label)}</span>` : `<label for="${id}" class="field-label">${esc(f.label)}</label>`;
  return `<div class="field" data-field="${f.path}">
    <div class="field-head">${label} <span class="pill note changed" hidden>${esc(STRINGS.changedPill)}</span>
      <button type="button" class="linkish reset-one" data-reset="${f.path}" aria-label="${esc(STRINGS.resetOneLabel(f.label, f.section))}" hidden${disabled ? ' disabled' : ''}>${esc(STRINGS.resetOne)}</button></div>
    ${control(f, value, disabled)}
    <p class="muted field-help" id="h-${id}">${esc(f.help ?? '')}${f.kind === 'text' ? ` <span class="counter" data-counter="${f.path}"></span>` : ''}</p>
    ${f.kind === 'text' ? `<p class="muted format-note">${esc(t('set.formatNote'))}</p>` : ''}
    <p class="field-error" id="e-${id}" hidden></p>
  </div>`;
}

// Builds the Settings tab. `onSettings(settings)` is told about every settings object the page should use
// (the saved ones, or the defaults when there is no server to ask).
export function initSettings({ announce = () => {}, onSettings = () => {}, saveFile, fetchFn = fetch } = {}) {
  const root = document.getElementById('settings-form');
  let saved = clone(DEFAULT_SETTINGS);
  let draft = clone(DEFAULT_SETTINGS);
  let defaults = clone(DEFAULT_SETTINGS);
  let readOnly = true;
  let reason = 'set.loading'; // a message key, so the note follows the language
  let tokenState = ''; // '' (not known), 'found' or 'missing'
  const tokenNote = () => t('set.tokenNote') + (tokenState === 'found' ? t('set.tokenFound') : tokenState === 'missing' ? t('set.tokenMissing') : '');
  const q = (sel) => root.querySelector(sel);
  const note = document.getElementById('settings-note');
  const summary = document.getElementById('settings-summary');
  const problems = document.getElementById('settings-problems');

  let secs = sections();
  let FIELDS = allFields();
  const search = document.getElementById('settings-search');
  const filterCount = document.getElementById('settings-filter-count');
  const customList = document.getElementById('settings-customised');
  const clearBtn = document.getElementById('settings-search-clear');

  function build() {
    const fields = (list, section) => list.map((f) => fieldHtml({ ...f, section }, get(draft, f.path), readOnly)).join('');
    const [rules, pr, ...agentSecs] = secs;
    root.innerHTML = `
      <fieldset class="settings-group" data-section="${rules.id}"><legend>${esc(rules.title)}</legend><div class="field-grid">${fields(rules.fields, rules.title)}</div></fieldset>
      <fieldset class="settings-group" data-section="${pr.id}"><legend>${esc(pr.title)}</legend><div class="field-grid">${fields(pr.fields, pr.title)}</div>
        <p class="muted" id="pr-token-note">${esc(tokenNote())}</p></fieldset>
      <div class="agent-grid">${agentSecs.map((s) => `<fieldset class="settings-group agent" data-section="${s.id}"><legend>${esc(s.title)}</legend>${fields(s.fields, s.title)}</fieldset>`).join('')}</div>
      <p class="actions">
        <button type="submit" class="primary" id="settings-save"${readOnly ? ' disabled' : ''}>${esc(t('set.save'))}</button>
        <button type="button" id="settings-discard"${readOnly ? ' disabled' : ''}>${esc(t('set.discard'))}</button>
        <button type="button" id="settings-reset"${readOnly ? ' disabled' : ''}>${esc(t('set.reset'))}</button>
        <button type="button" id="settings-export">${esc(t('set.export'))}</button>
        <label class="file-button${readOnly ? ' disabled' : ''}">${esc(t('set.import'))} <input type="file" id="settings-import" accept=".json,application/json"${readOnly ? ' disabled' : ''}></label>
      </p>`;
    refresh();
  }

  const fieldMeta = () => FIELDS;

  // Shows only the fields the search matches, and says how many that is.
  function applyFilter() {
    const query = search?.value ?? '';
    const matched = matchingPaths(FIELDS, query);
    for (const f of FIELDS) {
      const wrap = q(`[data-field="${f.path}"]`);
      if (wrap) wrap.hidden = !matched.has(f.path);
    }
    const visible = new Set(visibleSections(secs, matched));
    for (const s of secs) {
      const fs = q(`[data-section="${s.id}"]`);
      if (fs) fs.hidden = !visible.has(s.id);
    }
    if (clearBtn) clearBtn.hidden = !query;
    if (filterCount) filterCount.textContent = filterMessage(query, matched.size, FIELDS.length);
  }

  // Updates the "Changed" markers and reset buttons, counters, the summary and the filter from the draft.
  function refresh() {
    for (const f of FIELDS) {
      const wrap = q(`[data-field="${f.path}"]`);
      if (!wrap) continue;
      const d = differs(draft, defaults, f.path);
      wrap.querySelector('.changed').hidden = !d;
      wrap.querySelector('.reset-one').hidden = !d;
    }
    for (const n of AGENT_NAMES) {
      const c = q(`[data-counter="agents.${n}.instructions"]`);
      if (c) c.textContent = `${draft.agents[n].instructions.length} / ${MAX_INSTRUCTIONS}`;
    }
    const items = customisedSummary(FIELDS, draft, defaults);
    summary.textContent = summaryText(items.length);
    if (customList) {
      customList.hidden = items.length === 0;
      customList.innerHTML = items.length ? `<h3 id="settings-customised-title">${esc(STRINGS.customisedHeading)}</h3><ul aria-labelledby="settings-customised-title">${items.map((i) => `<li><span class="c-name">${esc(i.label)}</span> <span class="muted">(${esc(i.section)})</span>: <strong>${esc(i.value)}</strong> <span class="muted">(${esc(STRINGS.defaultWas(i.defaultValue))})</span> <button type="button" class="linkish" data-jump="${i.path}" aria-label="${esc(STRINGS.jumpToLabel(i.label, i.section))}">${esc(STRINGS.jumpTo)}</button></li>`).join('')}</ul>` : '';
    }
    applyFilter();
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
    problems.textContent = `${t(count === 1 ? 'set.problems.one' : 'set.problems.other', { count })}${loose.length ? ` ${loose.join(' ')}` : ''}${first ? t('set.fixMarked') : ''}`;
    problems.hidden = false;
    announce(problems.textContent);
    first?.focus();
  }

  function readControl(el) {
    const path = el.dataset.path;
    const f = fieldMeta().find((x) => x.path === path);
    if (f.kind === 'check') return el.checked;
    if (f.kind === 'number') return el.value === '' ? (f.nullable ? null : NaN) : Number(el.value); // an empty cap means no cap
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
        else { problems.textContent = body.error ?? t('set.httpStatus', { status: res.status }); problems.hidden = false; announce(problems.textContent); }
        return;
      }
      saved = clone(body.settings);
      draft = clone(body.settings);
      fill();
      onSettings(saved);
      announce(t('set.saved'));
      summary.textContent = t('set.savedPrefix', { summary: summary.textContent });
    } catch (err) {
      problems.textContent = t('set.noServer', { message: err.message });
      problems.hidden = false;
      announce(problems.textContent);
    }
  });

  root.addEventListener('click', (ev) => {
    const one = ev.target.closest('[data-reset]');
    if (one && !readOnly) {
      const path = one.dataset.reset;
      set(draft, path, structuredClone(get(defaults, path)));
      fill();
      q(`#${idOf(path)}`)?.focus(); // the button hides itself, so keep the keyboard where it was
      announce(STRINGS.resetOneDone(FIELDS.find((f) => f.path === path).label));
      return;
    }
    const id = ev.target.id;
    if (id === 'settings-discard') { draft = clone(saved); fill(); announce(t('set.discarded')); }
    if (id === 'settings-reset') { draft = clone(defaults); fill(); announce(t('set.allDefault')); }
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
      if (file.size > 200_000) throw new Error(t('set.tooLarge'));
      data = JSON.parse(await file.text());
    } catch (err) {
      problems.textContent = err instanceof SyntaxError ? t('set.notJson') : err.message;
      problems.hidden = false;
      announce(problems.textContent);
      return;
    }
    const { settings, errors } = validateSettings(data);
    if (errors.length) { problems.textContent = t('set.notLoaded', { message: errors[0].message }); problems.hidden = false; announce(problems.textContent); return; }
    draft = clone(settings);
    fill();
    announce(t('set.loaded'));
  });

  search?.addEventListener('input', applyFilter);
  search?.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && search.value) { search.value = ''; applyFilter(); } });
  clearBtn?.addEventListener('click', () => { search.value = ''; applyFilter(); search.focus(); });
  customList?.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-jump]');
    if (!b) return;
    if (search.value) { search.value = ''; applyFilter(); }
    const el = q(`#${idOf(b.dataset.jump)}`);
    el?.scrollIntoView({ block: 'center' });
    el?.focus();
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
      const installed = status?.provider && status.provider.type !== 'anthropic'
        ? await fetchFn('/api/provider/models').then((r) => (r.ok ? r.json() : null)).then((b) => b?.models).catch(() => [])
        : [];
      setActiveProvider(status?.provider, installed);
      secs = sections(); // the model field depends on the provider
      FIELDS = allFields();
      if (status?.pullRequest) tokenState = status.pullRequest.ready ? 'found' : 'missing';
      reason = readOnly ? 'set.reasonReadOnlyServer' : 'set.reasonEditable';
    } catch {
      saved = clone(DEFAULT_SETTINGS);
      draft = clone(DEFAULT_SETTINGS);
      readOnly = true;
      reason = 'set.reasonDemo';
    }
    note.textContent = t(reason);
    build();
    if (!readOnly || reason === 'set.reasonReadOnlyServer') onSettings(saved); // with no server, the page keeps what /api/status or the defaults gave it
  }

  // Redraws every piece of text in the new language (the draft and what is typed stay).
  function relocalize() {
    secs = sections();
    FIELDS = allFields();
    note.textContent = t(reason);
    clearErrors();
    build();
  }
  onLangChange(relocalize);

  build();
  return { load, relocalize };
}
