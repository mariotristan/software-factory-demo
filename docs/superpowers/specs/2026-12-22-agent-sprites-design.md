# Agent sprites: Design

Date: 2026-12-22
Status: Approved by Mario
Builds on: `2026-12-21-parallel-lanes-design.md`

## Intent and why
Make the page friendlier to people new to AI agents by giving each pipeline stage a character, using the sprite sheet Mario provided (six characters, one per stage). Characters make the stages memorable, show state at a glance, and give the explanations a voice.

## Goals
- Each stage chip shows its agent's avatar above the stage name. Stage order and characters: Request (clipboard), Planner (flowchart), Coder (laptop), Tester (magnifier and gear), Security (shield), Deployer (rocket).
- Agent state is shown with CSS only (the sheet has one pose per agent): idle is muted; working bobs; done shows a small check badge; failed shakes with a coral ring; the deployer chip pulses while it waits for the person.
- The detail panel shows the selected agent large next to the title, and the "what's happening / why it matters" caption reads as that agent's speech bubble.
- Before a run, the empty detail panel becomes "Meet the team": all six agents with their name and a one-line role (from the existing captions), clickable to show that agent's caption.
- Bobbing and shaking follow the Animations switch and reduced-motion setting.

## Non-goals
- Editing the sprites, creating new poses, or animating frames.
- Changing pipeline behaviour, events or the server.

## Anti-goals
- A heavier, slower page: the 1.5 MB PNG must not ship as is.
- Avatars that add noise for screen reader users (they are decorative; chip text already names each agent).

## Constraints
- Never mention any company or brand name anywhere (code, docs, copy, commits, issues). Check with `grep -rniI 'sl[a]lom' --exclude-dir=.git --exclude-dir=.superpowers .`.
- Git identity `mariotristan <mariotristan@gmail.com>`; commits end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Push to `main` deploys Pages after CI.
- No npm runtime dependencies, no build step in the deployed app. Node 22 and 24 must pass `npm test`.
- Sprite sheet layout: 1536 x 1024, 3 columns x 2 rows of 512 x 512 tiles. Request (0,0), Planner (512,0), Coder (1024,0), Tester (0,512), Security (512,512), Deployer (1024,512).

## Approaches considered
1. One WebP sheet, each character cropped with CSS `background-position` (chosen): one request, no image tooling at runtime.
2. Six separate cropped files: more requests and more files to keep in sync.
3. Inline SVG redraws: loses the supplied artwork.

## Decisions (as approved)
- Convert the PNG to WebP (keeps transparency) with `cwebp` and commit it as `web/assets/ai-agent-sprites.webp`; keep the original PNG out of the repo.
- Sprite position data lives in one small module, `web/avatars.js`, with a pure function that returns the CSS position for a stage (unit tested).
- "Meet the team" appears when no stage is selected, in both single and multi-lane layouts.
- The token pill stays.

## Left to the builder
Exact avatar sizes, the look of the speech bubble and badges, and wording of the "Meet the team" hint, within the existing style.
