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
