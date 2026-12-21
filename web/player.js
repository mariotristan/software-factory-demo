const fail = (msg) => new Error(`Recording ${msg}`);

export async function loadRecording(url, fetchFn = fetch) {
  let res;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw fail(`could not be loaded: ${err.message}`);
  }
  if (!res.ok) throw fail(`could not be loaded (HTTP ${res.status})`);
  let data;
  try {
    data = await res.json();
  } catch {
    throw fail('is not valid JSON');
  }
  if (!Array.isArray(data)) throw fail('must be an array of events');
  if (data.some((e) => !e || typeof e.at !== 'number')) throw fail('has an event without a numeric "at"');
  return data;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// onEvent may return a promise (e.g. the approval gate); replay waits for it.
export async function replay(events, onEvent, { speed = 1, sleep = defaultSleep, signal } = {}) {
  let prev = events.length ? events[0].at : 0;
  for (const e of events) {
    if (signal?.aborted) return;
    const delta = (e.at - prev) / speed;
    if (delta > 0) await sleep(delta);
    if (signal?.aborted) return;
    prev = e.at;
    await onEvent(e);
  }
}

// ---------- batch (parallel lanes) ----------

const MAX_LANES = 4;

// The manifest is an array of {title, url}, or {lanes, conflicts} for a scenario where lanes clash.
// Urls are relative to the manifest's folder. Returns { lanes: [{title, events}], conflicts }.
export async function loadScenario(manifestUrl, fetchFn = fetch) {
  let res;
  try {
    res = await fetchFn(manifestUrl);
  } catch (err) {
    throw fail(`list could not be loaded: ${err.message}`);
  }
  if (!res.ok) throw fail(`list could not be loaded (HTTP ${res.status})`);
  let manifest;
  try {
    manifest = await res.json();
  } catch {
    throw fail('list is not valid JSON');
  }
  const entries = Array.isArray(manifest) ? manifest : manifest?.lanes;
  const conflicts = Array.isArray(manifest) ? [] : (manifest?.conflicts ?? []);
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_LANES) {
    throw fail(`list must have 1 to ${MAX_LANES} entries`);
  }
  const okRun = (r) => Number.isInteger(r) && r >= 0 && r < entries.length;
  if (!Array.isArray(conflicts) || !conflicts.every((c) => c && Array.isArray(c.runs) && c.runs.length === 2 && c.runs.every(okRun))) {
    throw fail('list has a conflict that names a lane that does not exist');
  }
  const warnings = Array.isArray(manifest) ? [] : (manifest?.warnings ?? []);
  if (!Array.isArray(warnings) || !warnings.every((w) => w && Array.isArray(w.runs) && w.runs.length === 2 && w.runs.every(okRun))) {
    throw fail('list has a warning that names a lane that does not exist');
  }
  const valid = (v) => typeof v === 'string' && v.trim().length > 0;
  if (!entries.every((m) => m && valid(m.title) && valid(m.url))) throw fail('list entries need a title and a url');
  const dir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
  const resolve = (u) => (/^(https?:)?\/\//.test(u) || u.startsWith('/') ? u : dir + u);
  const lanes = await Promise.all(entries.map(async (m) => ({ title: m.title, events: await loadRecording(resolve(m.url), fetchFn) })));
  return { lanes, conflicts, warnings };
}

export async function loadBatch(manifestUrl, fetchFn = fetch) {
  return (await loadScenario(manifestUrl, fetchFn)).lanes;
}

// Plays every lane at once. Each lane keeps its own timing, and a lane held by a returned
// promise (the approval gate) does not delay the others. Events are copies tagged with `run`.
export async function replayAll(lanes, onEvent, { speed = 1, sleep = defaultSleep, signal } = {}) {
  const aborted = new Promise((resolve) => {
    if (signal?.aborted) resolve();
    else signal?.addEventListener('abort', resolve, { once: true });
  });
  const all = Promise.all(lanes.map((events, run) =>
    replay(events, (e) => onEvent({ ...e, run }), { speed, sleep, signal })));
  await Promise.race([all, aborted]); // abort also frees a lane that is held at a gate
}
