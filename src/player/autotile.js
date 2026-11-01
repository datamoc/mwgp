// RPG Maker MV/MZ autotiles: the static atlas the player draws for A1-A4 sheets (the library's own native layer covers the rest).
// Pure draw-op maths (autotileSource / autotileDrawOps, pinned by tools/test-smoke.mjs) plus the canvas that applies it.
import { loadAssetUrl } from './asset-url.js';

// Only four shapes exist; higher A1 waterfall shapes sample no table and the
// engine leaves those quadrants transparent. Copied from rpg_core.js.
const WATERFALL_AUTOTILE_TABLE = [
  [[2,0],[1,0],[2,1],[1,1]],[[0,0],[1,0],[0,1],[1,1]],
  [[2,0],[3,0],[2,1],[3,1]],[[0,0],[3,0],[0,1],[3,1]]
];

export async function buildAutotileSheet(url, slot, mwg, flags = []) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return mwg.SpriteSheet.grid(url, 48);
  const src = await loadAssetUrl(url);
  const image = await new Promise((resolve, reject) => { const value = new Image(); value.onload = () => resolve(value); value.onerror = reject; value.src = src; });
  const count = AUTOTILE_COUNTS[slot];
  const canvas = document.createElement('canvas');
  canvas.width = 16 * 48; canvas.height = Math.ceil(count / 16) * 48;
  const context = canvas.getContext('2d');
  for (let offset = 0; offset < count; offset++) {
    const tile = AUTOTILE_TILE_BASE[slot] + offset;
    const dx = offset % 16 * 48, dy = Math.floor(offset / 16) * 48;
    for (const op of autotileDrawOps(tile, slot, flags)) {
      context.drawImage(image, op.sx, op.sy, op.sw, op.sh, dx + op.dx, dy + op.dy, op.dw, op.dh);
    }
  }
  return mwg.SpriteSheet.fromTexture(mwg.Texture2D.from(canvas), 48);
}

// Frame counts and kind bases per autotile sheet, straight from the engine's
// TILE_ID_A1/A2/A3/A4 spacing (48 shapes per kind).
const AUTOTILE_COUNTS = [768, 1536, 1536, 2304];
const AUTOTILE_KIND_BASE = [0, 16, 48, 80];
const AUTOTILE_TILE_BASE = [2048, 2816, 4352, 5888];

// Source-tile math mirroring rpg_core.js Tilemap._drawAutotile at animation
// frame 0 (waterSurfaceIndex 0), exported so tests can pin it. Returns null
// when the engine draws nothing: A1 waterfall kinds only define shapes 0-3,
// higher shapes sample no table and stay transparent.
export function autotileSource(tile, slot) {
  const kind = AUTOTILE_KIND_BASE[slot] + Math.floor((tile - AUTOTILE_TILE_BASE[slot]) / 48);
  const shape = (tile - AUTOTILE_TILE_BASE[slot]) % 48;
  const tx = kind % 8, ty = Math.floor(kind / 8);
  if (slot === 0) {
    if (kind === 0) return { kind, shape, bx: 0, by: 0, table: 'floor' };
    if (kind === 1) return { kind, shape, bx: 0, by: 3, table: 'floor' };
    if (kind === 2) return { kind, shape, bx: 6, by: 0, table: 'floor' };
    if (kind === 3) return { kind, shape, bx: 6, by: 3, table: 'floor' };
    const bx = Math.floor(tx / 4) * 8, by = ty * 6 + (Math.floor(tx / 2) % 2) * 3;
    if (kind % 2 === 0) return { kind, shape, bx, by, table: 'floor' };
    if (shape >= WATERFALL_AUTOTILE_TABLE.length) return null;
    return { kind, shape, bx: bx + 6, by, table: 'waterfall' };
  }
  if (slot === 1) return { kind, shape, bx: tx * 2, by: (ty - 2) * 3, table: 'floor' };
  if (slot === 2) return { kind, shape, bx: tx * 2, by: (ty - 6) * 2, table: 'wall' };
  // A4 renders wall autotiles on odd kind rows and floor autotiles on even
  // ones (rpg_core.js: `if (ty % 2 === 1)` selects the wall table).
  return { kind, shape, bx: tx * 2, by: Math.floor((ty - 10) * 2.5 + (ty % 2 === 1 ? 0.5 : 0)), table: ty % 2 === 1 ? 'wall' : 'floor' };
}

// Draw ops (24px-half units) for one autotile frame, mirroring the engine's
// quadrant loop plus the A2 table-tile self composite: quads sampling the
// table's front-face row (qsy 1/5) draw it full-height first, then overlay
// the top half of their own art. The neighbor-dependent table *edge* strip
// (_drawTableEdge, drawn onto the cell below a table) has no static-atlas
// equivalent and stays a known gap. Pure so tests can pin it.
export function autotileDrawOps(tile, slot, flags = []) {
  const source = autotileSource(tile, slot);
  if (!source) return [];
  const table = autotileTable(source.table)[source.shape];
  if (!table) return [];
  const isTable = slot === 1 && (flags[tile] & 0x80) !== 0;
  const ops = [];
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    const [qx, qy] = table[quadrant];
    const sx = (source.bx * 2 + qx) * 24, sy = (source.by * 2 + qy) * 24;
    const dx = (quadrant % 2) * 24, dy = Math.floor(quadrant / 2) * 24;
    if (isTable && (qy === 1 || qy === 5)) {
      const qx2 = qy === 1 ? [0, 3, 2, 1][qx] : qx;
      ops.push({ sx: (source.bx * 2 + qx2) * 24, sy: (source.by * 2 + 3) * 24, sw: 24, sh: 24, dx, dy, dw: 24, dh: 24 });
      ops.push({ sx, sy, sw: 24, sh: 12, dx, dy: dy + 12, dw: 24, dh: 12 });
    } else {
      ops.push({ sx, sy, sw: 24, sh: 24, dx, dy, dw: 24, dh: 24 });
    }
  }
  return ops;
}

// The floor and wall shape tables are mwg's own (RPGM_FLOOR_AUTOTILE_TABLE / RPGM_WALL_AUTOTILE_TABLE, read from the global bundle when first used); only the
// waterfall table, which the library does not export, is kept here.
function autotileTable(name) {
  const library = globalThis.mwg;
  return name === 'wall' ? library.RPGM_WALL_AUTOTILE_TABLE : name === 'waterfall' ? WATERFALL_AUTOTILE_TABLE : library.RPGM_FLOOR_AUTOTILE_TABLE;
}
