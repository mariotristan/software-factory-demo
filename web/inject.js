// Failures a presenter can arm for the next run. Each one swaps in a recording that fails in a known way
// (the title changes with it) or, for a rejected deploy, makes the first item's approval come back as "no"). Pure and tested.

export const INJECTIONS = {
  none: { label: 'No failure' },
  tests: { label: 'A test the agent cannot fix', recording: 'tester-gives-up.json', title: 'Loyalty discount for repeat customers' },
  security: { label: 'A serious security finding', recording: 'security-stop.json', title: 'Reject empty orders' },
  reject: { label: 'A deploy that gets rejected', reject: true },
};
export const injectionKeys = () => Object.keys(INJECTIONS);

// `lanes` is [{title, events}], `recordings` maps a recording's file name to its events.
// Returns { lanes, rejectLane }: new lanes (the input is never changed) and the lane to reject at its gate, or null.
export function injectFailure(lanes, key, recordings) {
  const spec = INJECTIONS[key];
  if (!spec || key === 'none' || !lanes.length) return { lanes, rejectLane: null };
  const tag = (l) => `${spec.title ?? l.title} (injected failure)`; // a swapped-in recording is about a different request, so it brings its own title
  if (spec.reject) return { lanes: lanes.map((l, i) => (i === 0 ? { ...l, title: tag(l) } : l)), rejectLane: 0 };
  const events = recordings?.[spec.recording];
  if (!events) return { lanes, rejectLane: null };
  return { lanes: lanes.map((l, i) => (i === 0 ? { ...l, title: tag(l), events } : l)), rejectLane: null };
}
