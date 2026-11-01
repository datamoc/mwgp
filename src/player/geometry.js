// Character sheets and tile passage: pure maths over the manifest's frame table and the tileset flags (pinned by tools/test-smoke.mjs).

// Use a large separation between rows so the optional tie-breaker keeps the
// player above an event standing on exactly the same tile, matching the stable
// insertion order of the original map scene.
export function characterDepth(y, tieBreaker = 0) {
  return Number(y || 0) * 1000 + Number(tieBreaker || 0);
}

// Frame geometry for one character sheet, from the manifest's characterFrames
// table (measured by the converter from the original PNG IHDR dimensions plus
// the engine's `$`/`!` filename rule). Predates-the-table manifests fall back
// to the filename rule with standard 48px cells. Pure so tests can pin it.
export function characterGeometry(name, entry) {
  if (entry && Number.isFinite(entry.fw) && Number.isFinite(entry.fh) && entry.fw > 0 && entry.fh > 0) {
    return { ...(entry.format ? { format: entry.format } : {}), big: !!entry.big, object: !!entry.object, fw: entry.fw, fh: entry.fh };
  }
  const sign = String(name || '').match(/^[\!\$]+/)?.[0] || '';
  return { big: sign.includes('$'), object: sign.includes('!'), fw: 48, fh: 48 };
}

// Cell index within the sheet, mirroring Sprite_Character's block/pattern
// math (characterBlockX/Y + characterPatternX/Y). Pure so tests can pin it.
export function characterCellIndex(geom, index, direction, pattern) {
  if (geom.format === 'xp') {
    const row = { 2: 0, 4: 1, 6: 2, 8: 3 }[direction] ?? 0;
    return row * 4 + Math.min(3, pattern ?? 1);
  }
  if (geom.format === 'rm2k') {
    const row = { 2: 0, 4: 1, 6: 2, 8: 3 }[direction] ?? 0;
    const characterIndex = Number(index) || 0;
    return (Math.floor(characterIndex / 4) * 4 + row) * 12 + (characterIndex % 4) * 3 + Math.min(2, pattern ?? 1);
  }
  const stride = geom.big ? 3 : 12;
  const characterIndex = Number(index) || 0;
  const base = geom.big ? 0 : (Math.floor(characterIndex / 4) * 4 * 12) + (characterIndex % 4) * 3;
  const row = { 2: 0, 4: 1, 6: 2, 8: 3 }[direction] ?? 0;
  return base + row * stride + Math.min(2, pattern ?? 1);
}

// On-screen pixel size plus the engine's upward shift (Game_CharacterBase
// shiftY: 6px, or 0 for `!` object characters), at the tile grid's scale.
export function characterPixelSize(geom, tileSize) {
  const scale = tileSize / 48;
  return { w: geom.fw * scale, h: geom.fh * scale, shift: (geom.object ? 0 : 6) * scale };
}

// RPG Maker's passage check walks visible tile layers from top to bottom. A
// zero tile is empty and a star tile delegates to the layer below; the first
// ordinary tile decides the direction. This is shared by MV and XP manifests.
export function passageAllowsStep(tileIds, flags, bit) {
  for (const tile of tileIds || []) {
    if (!tile) continue;
    const flag = flags?.[tile] ?? 0;
    if ((flag & 0x10) !== 0) continue;
    return (flag & bit) === 0;
  }
  return true;
}

export function directionBit(dx, dy) {
  if (dy > 0) return 0x01;
  if (dx < 0) return 0x02;
  if (dx > 0) return 0x04;
  return 0x08;
}
