// Small rules and constants of the scene: facing, route search, transfers and map positions, blend modes, the engine-style integer division and modulo.
import { childBlocks } from './asset-names.js';

export function facingOf(dx, dy) {
  if (dy < 0) return 'up';
  if (dy > 0) return 'down';
  return dx < 0 ? 'left' : 'right';
}

// The cells from the start (excluded) to the target (included), following the search's back links.
export function tracePath(previous, width, fromX, fromY, toX, toY) {
  const path = [];
  let cell = [toX, toY];
  while (cell[0] !== fromX || cell[1] !== fromY) {
    path.unshift(cell);
    cell = previous.get(cell[1] * width + cell[0]);
  }
  return path;
}

// Cells per frame of a walking character (a dash doubles it, see map-rules.js).
export const PLAYER_MOVE_SPEED = 6;

// Tileset flag bits shared by the map rules (bush 0x40 is read in the encounter code).
// Picture blend modes, per engine family: MV/MZ's Game_Picture.blendMode is 0 normal, 1 additive,
// 2 multiply, 3 screen; XP, VX, Ace and 2000/2003 use the RGSS blend types 0 normal, 1 addition,
// 2 subtraction (mwg's Picture registers Pixi's `subtract` mode when it is asked for).
export const PICTURE_BLEND_MODES = ['normal', 'add', 'multiply', 'screen'];

export const PICTURE_BLEND_MODES_RGSS = ['normal', 'add', 'subtract'];

// How far (in cells) from a transfer the player is when its destination map starts building in the background.
export const PRELOAD_DISTANCE = 20;

// The fixed-destination transfers one event page can make (a variable destination cannot be known ahead), by page.
export const transferTargetCache = new WeakMap();

export function transferTargetsOfPage(page) {
  if (!page) return [];
  let targets = transferTargetCache.get(page);
  if (targets) return targets;
  targets = [];
  const walk = commands => {
    for (const command of commands || []) {
      const t = command.transfer;
      if (t && typeof t === 'object' && t.mapVar === undefined && t.xVar === undefined && t.yVar === undefined && [t.mapId, t.x, t.y].every(value => Number.isFinite(Number(value)))) {
        targets.push({ mapId: Number(t.mapId), x: Number(t.x), y: Number(t.y) });
      }
      for (const block of childBlocks(command)) walk(block);
    }
  };
  walk(page.commands);
  transferTargetCache.set(page, targets);
  return targets;
}

// Validates a converter-emitted transfer target (direct ids or variable refs)
// against the manifest map list. Pure (the variable lookup is injected) so
// tools/test-smoke.mjs can cover it in Node. Returns { mapId, x, y } with the
// position clamped to the target map, or null when the target is unusable —
// the scene then stays on the current map with a loud warning instead of
// navigating to a URL no map can boot from.
export function resolveTransferTarget(target, variable, maps) {
  if (!target || typeof target !== 'object') {
    console.warn('MWGP transfer target is missing; staying on the current map', target);
    return null;
  }
  const value = (id, fallback) => id === undefined ? fallback : variable(String(id));
  let rawMap, rawX, rawY;
  try {
    rawMap = value(target.mapVar, target.mapId);
    rawX = value(target.xVar, target.x);
    rawY = value(target.yVar, target.y);
  } catch (error) {
    console.warn('MWGP transfer variable lookup failed; staying on the current map', target, error);
    return null;
  }
  const mapId = Number(rawMap);
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isFinite(mapId) || !Number.isFinite(x) || !Number.isFinite(y)) {
    console.warn('MWGP transfer target has non-numeric coordinates; staying on the current map', target);
    return null;
  }
  const entry = (maps || []).find(map => Number(map?.id) === mapId);
  if (!entry) {
    console.warn(`MWGP transfer target map ${mapId} is not in this project; staying on the current map`, target);
    return null;
  }
  const pos = sanitizeMapPosition({ x, y }, entry);
  return { mapId: Number(entry.id), x: pos.x, y: pos.y };
}

// Clamps a map position into the map rectangle (floored). Pure so
// tools/test-smoke.mjs can cover it in Node. Non-finite coordinates read as 0
// instead of propagating NaN into the mover, the camera, or the URL.
export function sanitizeMapPosition(pos, mapEntry) {
  const w = Number(mapEntry?.data?.width);
  const h = Number(mapEntry?.data?.height);
  let x = Math.floor(Number(pos?.x));
  let y = Math.floor(Number(pos?.y));
  if (!Number.isFinite(x)) x = 0;
  if (!Number.isFinite(y)) y = 0;
  x = Number.isFinite(w) && w > 0 ? Math.max(0, Math.min(w - 1, x)) : Math.max(0, x);
  y = Number.isFinite(h) && h > 0 ? Math.max(0, Math.min(h - 1, y)) : Math.max(0, y);
  return { x, y };
}

// Party, gold and item/weapon/armor counts are player-held MWGP state, not
// mwg GameState (switches/variables only). No starting party is known —
// the manifest carries no System.json party — so it starts empty and only
// changeParty commands populate it.
export function freshExtraState() {
  return {
    gold: 0, items: {}, weapons: {}, armors: {}, party: [], actors: {}, playerName: '', system: {}, timer: null, timer2: null,
    steps: 0, playtime: 0, frameCount: 0, saveCount: 0, battleCount: 0, winCount: 0, escapeCount: 0, defeatCount: 0
  };
}

export const rubyDivide = (left, right) => {
  if (right === 0) throw new RangeError('divided by 0');
  return Number.isInteger(left) && Number.isInteger(right) ? Math.floor(left / right) : left / right;
};

export const rubyModulo = (left, right) => {
  if (right === 0) throw new RangeError('divided by 0');
  return ((left % right) + right) % right;
};
