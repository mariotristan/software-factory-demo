import { STAGE_IDS } from './state.js';
import { STAGE_INFO } from './captions.js';

// The sprite sheet is 3 columns x 2 rows of square tiles; this is each stage's (column, row).
const CELLS = {
  requirement: [0, 0],
  planner: [1, 0],
  coder: [2, 0],
  tester: [0, 1],
  security: [1, 1],
  deployer: [2, 1],
};

export const STAGE_NAMES = {
  requirement: 'Request',
  planner: 'Planner',
  coder: 'Coder',
  tester: 'Tester',
  security: 'Security',
  deployer: 'Deployer',
};

export const TEAM = STAGE_IDS.map((stage) => ({ stage, name: STAGE_NAMES[stage], role: STAGE_INFO[stage].what }));

// With `background-size: 300% 200%` a tile is exactly the element's size, so a tile at
// column c of 3 sits at c/2 (0%, 50%, 100%) and a tile at row r of 2 sits at r (0%, 100%).
export function avatarPosition(stage) {
  const cell = Object.hasOwn(CELLS, stage) ? CELLS[stage] : null;
  return cell ? { x: `${(cell[0] / 2) * 100}%`, y: `${cell[1] * 100}%` } : null;
}

const cleanClass = (c) => String(c).replace(/[^\w -]/g, '');

// Decorative: the chip or card next to it already names the agent.
export function avatarHtml(stage, className = '') {
  const pos = avatarPosition(stage);
  if (!pos) return '';
  return `<span class="avatar ${cleanClass(className)}" style="background-position:${pos.x} ${pos.y}" aria-hidden="true"></span>`;
}
