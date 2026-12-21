# Agent Sprites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each pipeline stage a character from the supplied sprite sheet, show agent state through those characters, and add a "Meet the team" intro.

**Architecture:** One WebP sprite sheet is cropped with CSS `background-position`. A small module (`web/avatars.js`) owns the stage-to-tile mapping and the team list; `web/app.js` renders avatars into chips, the detail panel and the intro; `web/styles.css` styles states and motion.

**Tech Stack:** Plain HTML/CSS/JS, `cwebp` (already installed) for the one-time image conversion, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-22-agent-sprites-design.md`

## Global Constraints

- Never mention any company or brand name anywhere. Run `grep -rniI 'sl[a]lom' --exclude-dir=.git --exclude-dir=.superpowers .` before each commit; it must print nothing.
- Git identity `mariotristan <mariotristan@gmail.com>` (already configured). Commits end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- No npm runtime dependencies, no build step in the app. `npm test` passes on Node 24 and Node 22 (`npx -y node@22 --test "web/test/*.test.js" "server/test/*.test.js"`).
- Sheet: 1536 x 1024, 3 columns x 2 rows of 512 x 512 tiles: requirement (col 0,row 0), planner (1,0), coder (2,0), tester (0,1), security (1,1), deployer (2,1).
- Source image path: `/Users/mario.tristanmartine/.copilot/session-state/ec3d6054-c4d0-4df4-8f64-5737caa61d0f/files/published-updates/2f99307cef96a9bd7e75ba0a32e631ee6a70b313149d45243ced1ec590cc8903/0-ai-agent-sprites.png`. Do not commit the PNG; commit the WebP at `web/assets/ai-agent-sprites.webp`.
- Avatars are decorative (`aria-hidden="true"`). Bobbing, shaking and pulsing must stop under the Animations switch (`body.no-motion`) and `prefers-reduced-motion`.
- The pipeline, server, events and existing tests must not change behaviour.

## Review Focus

- Every stage id, including all six, maps to the right character; an unknown stage id renders nothing and never throws. (Task 1)
- With no lane selected and again after Reset, the panel shows "Meet the team"; after Run it follows the selected stage; clicking a team card and then "Back to the team" never leaves a stale avatar or caption. (Task 2)
- The page still works if the sprite image fails to load (text labels carry the meaning; layout does not collapse). (Task 2)
- The deployed image is small (well under 500 KB) and served from the same folder as the page. (Tasks 1, 3)

---

### Task 1: Sprite asset and avatar helpers

**Files:**
- Create: `web/assets/ai-agent-sprites.webp`, `web/avatars.js`
- Test: `web/test/avatars.test.js`

**Interfaces:**
- Consumes: `STAGE_IDS` from `web/state.js`, `STAGE_INFO` from `web/captions.js`.
- Produces (exports of `web/avatars.js`):
  - `avatarPosition(stage: string): {x: string, y: string} | null` — percentage background position for the stage's tile (`x` in `0%|50%|100%`, `y` in `0%|100%`); `null` for an unknown stage.
  - `avatarHtml(stage: string, className = ''): string` — `<span class="avatar {className}" style="background-position:X Y" aria-hidden="true"></span>`; `''` for an unknown stage.
  - `STAGE_NAMES: Record<string, string>` — display names: `requirement: 'Request'`, `planner: 'Planner'`, `coder: 'Coder'`, `tester: 'Tester'`, `security: 'Security'`, `deployer: 'Deployer'`.
  - `TEAM: {stage: string, name: string, role: string}[]` — six entries in `STAGE_IDS` order; `role` is `STAGE_INFO[stage].what`.

- [ ] **Step 1: Write failing tests** in `web/test/avatars.test.js`: `avatarPosition maps each stage to its tile` (requirement 0%/0%, planner 50%/0%, coder 100%/0%, tester 0%/100%, security 50%/100%, deployer 100%/100%), `avatarPosition returns null for an unknown stage`, `avatarHtml is decorative and carries the position`, `avatarHtml returns an empty string for an unknown stage`, `avatarHtml never injects the class name unescaped` (pass `'"><script>'`, assert no `<script` in the output), `TEAM lists the six stages in pipeline order with a name and a role`, `STAGE_NAMES covers every stage id`.
- [ ] **Step 2:** Run `node --test web/test/avatars.test.js`; expected FAIL (module missing).
- [ ] **Step 3:** Convert the image: `mkdir -p web/assets && cwebp -q 82 -alpha_q 90 "<source image path>" -o web/assets/ai-agent-sprites.webp`; check the output is under 500 KB (lower `-q` if not) and that its size is still 1536 x 1024 (`file web/assets/ai-agent-sprites.webp`). Implement `web/avatars.js`.
- [ ] **Step 4:** Run `npm test`; expected PASS.
- [ ] **Step 5:** Commit `feat: sprite sheet and avatar helpers`.

### Task 2: Avatars in the page

**Files:**
- Modify: `web/index.html`, `web/styles.css`, `web/app.js`

**Interfaces:**
- Consumes: `avatarHtml`, `STAGE_NAMES`, `TEAM` from `web/avatars.js`; existing `captionFor`, `STAGE_INFO`.
- Produces (behaviour):
  - Each lane chip shows its avatar (about 44px) above the stage name; chip labels use `STAGE_NAMES`.
  - States via CSS classes already on the chip `li` (`idle`, `running`, `waiting`, `done`, `failed`): idle muted (grayscale, reduced opacity); running bobs; waiting pulses; failed shakes with a coral ring; done shows a small check badge.
  - The detail panel has a header with a large avatar (about 96px) beside the title; the caption renders as a speech bubble (pointer toward the avatar).
  - With nothing selected, the panel title is "Meet the team" and the body is a grid of six cards (avatar, name, role). Clicking a card shows that agent's avatar, its caption as the bubble, and a "Back to the team" button. Pressing Run, clicking a lane chip, or Reset leaves this view.

- [ ] **Step 1:** Add `.avatar` styles: square, `background: url(assets/ai-agent-sprites.webp) no-repeat; background-size: 300% 200%` (each tile is square, so the element's size is the tile size), size modifiers (`sm` 44px, `md` 72px, `lg` 96px). Add keyframes `bob`, `shake`; reuse `pulse`; all motion off under `.no-motion` and the reduced-motion media query (the existing rules already cover `animation` on every element, so verify rather than duplicate).
- [ ] **Step 2:** Chips: render `avatarHtml(stage, 'sm')` plus the name from `STAGE_NAMES` inside each chip button (keep `data-stage`). Keep the token placement working (it uses chip offsets). Check the lane board at 1100px and 420px wide.
- [ ] **Step 3:** Panel header and speech bubble per the Produces block. Add an `intro` state (the stage whose card was clicked, or null) cleared in `clearTransient()`, on lane-chip click and on Run. `renderPanel()` shows the team grid when there is no selected lane and no `intro`. Remove the direct `innerHTML` reset in `reset()` so the reset path goes through `renderPanel()`. Team cards and the back button use event delegation on `#panel-body`.
- [ ] **Step 4: Verify in headless Edge** (throwaway smoke pages and screenshots in the scratchpad, deleted afterwards; view the screenshots): (a) idle page shows "Meet the team" with six cards and chips with avatars; (b) clicking the Coder card shows the large coder with its caption as a bubble and a back button; Back returns to the grid; (c) mid-run, running chips bob and idle chips are muted (check computed `animation-name` and `filter`), the failed chip shakes, done chips show the badge; (d) with Animations off the computed animation-name on avatars is `none`; (e) Reset returns to the team grid and a second Run works; (f) with the image blocked (temporarily point the CSS url at a missing file in a copy of the page) the chips still read correctly; (g) narrow width (420px) still stacks and the token never covers a label.
- [ ] **Step 5:** `npm test` (Node 24 and Node 22); expected PASS. Commit `feat: agent characters in chips, panel and intro`.

### Task 3: Docs, deploy, verify

**Files:**
- Modify: `README.md`, `docs/demo-script.md`

- [ ] **Step 1:** README: one short paragraph on the characters and the "Meet the team" intro, and that the sheet is a single WebP in `web/assets/`. Demo script: add a 20-second opening beat ("Meet the team": click two characters and say what each does).
- [ ] **Step 2:** Run the name check (empty output) and both test commands (all pass).
- [ ] **Step 3:** Commit `docs: agent characters`, push to `main`, poll `gh run list -R mariotristan/software-factory-demo --limit 1` until `completed success`, then check `https://mariotristan.github.io/software-factory-demo/assets/ai-agent-sprites.webp` returns 200 and its `content-length` is under 500000.
