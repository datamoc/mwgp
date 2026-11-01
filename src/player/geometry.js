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

// Tile flag bits of the tileset (Game_Map.isLadder / isCounter / isDamageFloor) and the vehicle passage bits.
export const TILE_FLAG_LADDER = 0x20;
export const VEHICLE_BOAT_BIT = 0x200, VEHICLE_SHIP_BIT = 0x400, VEHICLE_AIRSHIP_BIT = 0x800;
export const TILE_FLAG_COUNTER = 0x80;
export const TILE_FLAG_DAMAGE_FLOOR = 0x100;

// ---- move routes ----
// A converted route split where its script steps fall: consecutive movement
// descriptors group into runner segments, each script step stands alone.
// Pure so tests can pin the split; the scene runs the segments in order.
export function routeSegments(steps) {
  const segments = [];
  let chunk = [];
  for (const step of steps || []) {
    if (step?.script !== undefined || step?.addMove || step?.addFace || step?.addJump || step?.addToggle || step?.addSetting || step?.addSwitch || step?.addGraphic || step?.addSound || step?.routeOption || step?.routeThrough || step?.routeImage || step?.routeSwitch || step?.sound) {
      if (chunk.length) { segments.push({ steps: chunk }); chunk = []; }
      if (step.script !== undefined) segments.push({ script: step.script });
      else if (step.addMove) segments.push({ addMove: step.addMove });
      else if (step.addFace) segments.push({ addFace: step.addFace });
      else if (step.addJump) segments.push({ addJump: step.addJump });
      else if (step.addToggle) segments.push({ addToggle: step.addToggle });
      else if (step.addSetting) segments.push({ addSetting: step.addSetting });
      else if (step.addSwitch) segments.push({ addSwitch: step.addSwitch });
      else if (step.addGraphic) segments.push({ addGraphic: step.addGraphic });
      else if (step.addSound) segments.push({ addSound: step.addSound });
      else if (step.routeOption) segments.push({ routeOption: step.routeOption });
      else if (step.routeThrough) segments.push({ routeThrough: step.routeThrough });
      else if (step.routeImage) segments.push({ routeImage: step.routeImage });
      else if (step.routeSwitch) segments.push({ routeSwitch: step.routeSwitch });
      else segments.push({ sound: step.sound });
    } else if (step && step.transp !== undefined) {
      // A transparency step stands alone: the scene applies the alpha between movement chunks.
      if (chunk.length) { segments.push({ steps: chunk }); chunk = []; }
      segments.push({ transp: step.transp });
    } else if (step) chunk.push(step);
  }
  if (chunk.length) segments.push({ steps: chunk });
  return segments;
}

// The converter's move-step descriptors as MoveRouteRunner steps. `aim` answers where "the player" is for toward/away
// (null for a route with nothing to aim at, which drops those steps). A step it does not know is dropped.
export function toRouteSteps(steps, aim = null) {
  const out = [];
  for (const step of steps || []) {
    if (!step || typeof step !== 'object') continue;
    if (step.transp !== undefined) continue;   // applied as a route segment, not a runner step
    if (step.wait !== undefined) out.push({ wait: Math.max(0, Number(step.wait) || 0) });
    else if (step.turn) {
      if (step.turn === 'toward' || step.turn === 'away') { if (aim) out.push({ turn: step.turn, target: aim }); }
      else out.push({ turn: step.turn });
    }
    else if (Number.isFinite(step.dx) && Number.isFinite(step.dy)) out.push({ step: { dx: step.dx, dy: step.dy } });
    else if (step.jump && Number.isFinite(step.jump.dx) && Number.isFinite(step.jump.dy)) out.push({ jump: { dx: step.jump.dx, dy: step.jump.dy } });
    // MV picks a random cardinal direction; diagonals never come out of random.
    else if (step.random) out.push({ dir: 'random' });
    else if (step.forward) out.push({ dir: 'forward' });
    else if (step.backward) out.push({ dir: 'backward' });
    else if ((step.toward || step.away) && aim) out.push({ dir: step.toward ? 'toward' : 'away', target: aim });
  }
  return out;
}

// Tiling origin in px for one parallax axis: full map-scroll rate for `!`
// zero-parallax images, half rate for loop flags, screen-fixed otherwise.
// Scroll and drift arrive in tiles; tilePx scales back to px, the same
// `Game_Map.parallaxOx` maths the engine uses.
export function tileOrigin(loop, zero, scrollTiles, driftTiles, tilePx) {
  if (zero) return (scrollTiles + driftTiles) * tilePx;
  if (loop) return (scrollTiles + driftTiles) * tilePx / 2;
  return 0;
}
