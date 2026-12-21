// Character and tile sheets: safe frame lookups, character animations and the tile-to-frame maths shared by the map and its methods.

// A character cell past the end of its sheet (the measured grid disagrees with the image) must not abort the scene:
// fall back to the first frame, once per sheet, loudly.
export const warnedCharacterSheets = new Set();

export function safeCharacterCell(sheet, cell, name) {
  const count = sheet?.count;
  if (!Number.isFinite(count) || cell < count) return cell;
  if (!warnedCharacterSheets.has(name)) { warnedCharacterSheets.add(name); console.warn(`MWGP character sheet '${name}' has ${count} frames but frame ${cell} was requested; using frame 0`); }
  return 0;
}

export function addXpCharacterAnimations(sprite, sheet) {
  const rows = { down: 0, left: 1, right: 2, up: 3 };
  for (const [direction, row] of Object.entries(rows)) {
    const first = row * 4;
    sprite.add(`idle-${direction}`, [sheet.get(first + 1)], { fps: 1 });
    sprite.add(`walk-${direction}`, [sheet.get(first), sheet.get(first + 1), sheet.get(first + 2)], { fps: 8 });
  }
  sprite.play('idle-down');
}

export function addCharacterAnimations(sprite, sheet, characterIndex, big) {
  const stride = big ? 3 : 12;
  // MV packs four 3x4 character blocks per row pair, not one long row:
  // characterBlockX = (index % 4) * 3 and characterBlockY = floor(index / 4) * 4.
  const base = big ? 0 : (Math.floor((Number(characterIndex) || 0) / 4) * 4 * 12) + ((Number(characterIndex) || 0) % 4) * 3;
  const rows = { down: 0, left: 1, right: 2, up: 3 };
  for (const [direction, row] of Object.entries(rows)) {
    const first = base + row * stride;
    sprite.add(`idle-${direction}`, [sheet.get(first + 1)], { fps: 1 });
    sprite.add(`walk-${direction}`, [sheet.get(first), sheet.get(first + 1), sheet.get(first + 2)], { fps: 8 });
  }
  sprite.play('idle-down');
}

export function safeTileFrame(mwg, sheet, frame, sheets) {
  // A tile id past the end of its tileset image (maps outlive edits to the image) draws nothing, as in the editor;
  // the TileMap would otherwise refuse the whole layer ("frame N is outside this sheet").
  const count = sheets?.[sheet]?.count;
  if (Number.isFinite(count) && frame >= count) return mwg.EMPTY;
  try { return mwg.tileFrame(sheet, frame); }
  catch { return mwg.EMPTY; }
}

// B-E sheets are addressed in 8-column halves, not row-major-16:
// col = (floor(id/128)%2)*8 + id%8, row = floor((id%256)/8)%16, frame =
// row*16+col (rpg_core.js Tilemap._drawNormalTile, both renderers).
// Row-major lands on unrelated art — e.g. Karryn's BBgradation2 dev-marker
// badges. Pure so tests can pin it.
export function normalTileFrame(tile) {
  const col = (Math.floor(tile / 128) % 2) * 8 + (tile % 8);
  const row = Math.floor((tile % 256) / 8) % 16;
  return row * 16 + col;
}

// Exported for tools/test-smoke.mjs (pure frame math with a stub mwg).
export function tileToFrame(tile, sheetEntries, sheets, mwg, isXp = false, tilesetFlags = [], xpStaticBase = 0) {
  if (!tile) return mwg.EMPTY;
  if (isXp) {
    // XP autotiles (1..383) are rendered by TileMap.addAutotileLayer. The
    // static tileset image starts at the format's reserved boundary.
    const sheet = sheetEntries.findIndex(entry => entry.slot === 5);
    if (sheet < 0 || tile < xpStaticBase) return mwg.EMPTY;
    return safeTileFrame(mwg, sheet, tile - xpStaticBase, sheets);
  }
  const slot = tile >= 2048 && tile < 2816 ? 0 : tile >= 2816 && tile < 4352 ? 1 : tile >= 4352 && tile < 5888 ? 2 : tile >= 5888 && tile < 8192 ? 3 : tile >= 1536 && tile < 1664 ? 4 : tile < 256 ? 5 : tile < 512 ? 6 : tile < 768 ? 7 : tile < 1024 ? 8 : -1;
  const sheet = sheetEntries.findIndex(entry => entry.slot === slot);
  if (sheet < 0) return mwg.EMPTY;
  if (slot >= 5) return safeTileFrame(mwg, sheet, normalTileFrame(tile), sheets);
  const base = slot === 0 ? 2048 : slot === 1 ? 2816 : slot === 2 ? 4352 : slot === 3 ? 5888 : 1536;
  return safeTileFrame(mwg, sheet, tile - base, sheets);
}

// The map name band: a horizontal dim gradient, clear at the ends and dark in the middle (Window_MapName).
export function gradientTexture(mwg) {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 1;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, 256, 0);
  gradient.addColorStop(0, 'rgba(0,0,0,0)');
  gradient.addColorStop(0.5, 'rgba(0,0,0,0.6)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 1);
  return mwg.Texture2D.from(canvas);
}
