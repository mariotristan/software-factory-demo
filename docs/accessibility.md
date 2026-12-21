# Accessibility

Target: WCAG 2.1 level AA.

## What is checked automatically

`e2e/a11y.spec.js` runs the axe engine (rules for WCAG 2.0 A and AA and 2.1 A and AA) in a real browser at desktop and mobile widths, in these states: first load, an agent selected, items waiting for approval, the conflict card, and a finished run with a stage open. The tests fail on any violation, so new problems are caught in CI. They run with Animations off, because axe measures colors in the middle of a transition otherwise.

Also tested: no sideways scrolling at 320px wide (about 400% zoom), the keyboard focus flow of the approval queue, the live-region announcements, and that a system asking for reduced motion gets no animation and sounds off.

## What the audit found and fixed (issue #20)

| Finding | Fix |
|---|---|
| Stage buttons had a spoken name that did not contain their visible text ("Request: waiting" vs "Request waiting") | Removed the custom label; the visible text now reads naturally |
| "Keep: item" buttons did not contain the visible words "Keep this one" | Label is now "Keep this one: item" |
| The test-result squares had a label on an element with no role | Added `role="img"` |
| White text on the coral "Stopped" and "Fixing" token was below 4.5:1 | Darker coral (#C41E3A) for those tokens |
| At 320px wide (about 400% zoom) the page scrolled sideways: grid columns grew to fit long log lines and code | Columns can now shrink (`minmax(0, 1fr)`), code blocks scroll inside their box, and side padding is smaller on narrow screens |
| Sounds were on even for people who asked their system for reduced motion | Sounds now start off in that case. A saved choice always wins |

## How the page supports assistive technology

- Landmarks and headings: every section has a heading; the approval queue and the detail panel are labelled regions.
- A hidden live region announces approvals, conflicts, failed tests, security findings and outcomes in short sentences. Choosing an agent or stage announces what it does.
- Focus stays in the approval queue after you decide, and lands on the work items when the queue is empty.
- Every control works with the keyboard and has a visible focus ring (white outline plus blue ring, visible on light and dark backgrounds).
- Color is never the only signal: each stage shows a text status ("working…", "done", "failed"), and finished stages carry a check mark.
- Characters are decorative and hidden from assistive technology.
- Motion: the Animations switch, and the system "reduce motion" setting, turn off all movement. Nothing flashes.

## Not covered yet (please check by hand before a high-stakes demo)

Automated tools find only part of the problems. These need a person:

- A pass with a real screen reader (VoiceOver on macOS, NVDA on Windows): listen to a full run and to the conflict flow.
- Zoom to 200% on a real device and confirm the sticky controls stay usable.
- Windows High Contrast / forced colors mode.
- Caption and wording review by someone who uses assistive technology daily.
