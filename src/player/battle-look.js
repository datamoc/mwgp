// How battles look: the game's window colours (read from Window.png) and Sprite_Actor's motions. Pure apart from the palette state.

// ---- MV's window colours and gauges ------------------------------------------------------------------------------
// Game text colours are pixels of Window.png: colour n sits at (96 + n % 8 * 12 + 6, 144 + floor(n / 8) * 12 + 6). The gauges use
// 19 (back), 20/21 (HP), 22/23 (MP) and 28/29 (TP), the text 0 (normal), 17 (crisis) and 18 (knockout). The defaults are the
// engine's stock Window.png values, used until (or unless) the game's own file is read.
export const STOCK_PALETTE = { text: 0xffffff, crisis: 0xffff40, knockout: 0xff2020, gaugeBack: 0x202040, hp: [0xe08040, 0xf0c040], mp: [0x40c0f0, 0x80e0ff], tp: [0x40c040, 0x80e080] };
let windowPalette = STOCK_PALETTE;
export const gaugePalette = () => windowPalette;

export function readWindowPalette(bitmap) {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  const colour = index => {
    const x = 96 + (index % 8) * 12 + 6, y = 144 + Math.floor(index / 8) * 12 + 6;
    if (x >= bitmap.width || y >= bitmap.height) return null;
    const [r, g, b, a] = context.getImageData(x, y, 1, 1).data;
    return a ? (r << 16) | (g << 8) | b : null;
  };
  const pick = (index, fallback) => colour(index) ?? fallback;
  windowPalette = {
    text: pick(0, STOCK_PALETTE.text), crisis: pick(17, STOCK_PALETTE.crisis), knockout: pick(18, STOCK_PALETTE.knockout), gaugeBack: pick(19, STOCK_PALETTE.gaugeBack),
    hp: [pick(20, STOCK_PALETTE.hp[0]), pick(21, STOCK_PALETTE.hp[1])], mp: [pick(22, STOCK_PALETTE.mp[0]), pick(23, STOCK_PALETTE.mp[1])], tp: [pick(28, STOCK_PALETTE.tp[0]), pick(29, STOCK_PALETTE.tp[1])]
  };
}

// The actor sprite motions of Sprite_Actor (sv_actors.png: 9 columns x 6 rows, three patterns per motion; motion `index` sits at
// column floor(index / 6) * 3 + pattern, row index % 6). Looping motions run 0,1,2,1; the others 0,1,2 and then return to the idle pose.
export const SV_MOTIONS = {
  walk: { index: 0, loop: true }, wait: { index: 1, loop: true }, chant: { index: 2, loop: true }, guard: { index: 3, loop: true },
  damage: { index: 4, loop: false }, evade: { index: 5, loop: false }, thrust: { index: 6, loop: false }, swing: { index: 7, loop: false },
  missile: { index: 8, loop: false }, skill: { index: 9, loop: false }, spell: { index: 10, loop: false }, item: { index: 11, loop: false },
  escape: { index: 12, loop: true }, victory: { index: 13, loop: true }, dying: { index: 14, loop: true }, abnormal: { index: 15, loop: true },
  sleep: { index: 16, loop: true }, dead: { index: 17, loop: true }
};
const SV_PATTERN_SECONDS = 12 / 60;   // Sprite_Actor.motionSpeed: 12 frames per pattern
// Index into the sheet's row-major cell grid for a motion's pattern.
export function svCell(motion, pattern) {
  const def = SV_MOTIONS[motion] || SV_MOTIONS.wait;
  return (def.index % 6) * 9 + Math.floor(def.index / 6) * 3 + pattern;
}
// The pattern shown `elapsed` seconds into a motion, and whether a non-looping motion has finished.
export function svPattern(motion, elapsed) {
  const def = SV_MOTIONS[motion] || SV_MOTIONS.wait;
  const step = Math.floor(elapsed / SV_PATTERN_SECONDS);
  if (def.loop) return { pattern: [0, 1, 2, 1][step % 4], done: false };
  return { pattern: Math.min(2, step), done: step >= 3 };
}
// Sprite_Actor.refreshMotion for a battler that is not acting: state motion (dead/sleep), guard, abnormal state, dying, else wait.
export function svIdleMotion(actor, database) {
  const states = (actor.states || []).map(entry => database?.states?.[entry.id]).filter(Boolean).sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
  const stateMotion = actor.dead ? 3 : Number(states[0]?.motion || 0);
  if (stateMotion === 3) return 'dead';
  if (stateMotion === 2) return 'sleep';
  if (actor.isGuarding) return 'guard';
  if (stateMotion === 1) return 'abnormal';
  if (actor.isDying) return 'dying';
  return 'wait';
}
// The motion of an action (Game_Actor.performAction): the weapon's attack motion for the attack skill, spell for magic skills,
// skill for other skills, item for items.
export function svActionMotion(actor, item, isItem, database) {
  if (isItem) return 'item';
  const system = database?.system || {};
  if (item && item === database?.skills?.[Number(system.battleIds?.attackSkill ?? 1)]) {
    const weapon = actor.equipItems?.()[0];
    const motion = system.attackMotions?.[Number(weapon?.wtypeId || 0)];
    return motion ? ['thrust', 'swing', 'missile'][Number(motion.type)] || 'swing' : 'swing';
  }
  return (system.magicSkills || []).includes(Number(item?.stypeId)) ? 'spell' : 'skill';
}
