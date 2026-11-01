
import { AudioManager } from './audio-manager.js';
import { assetUrl, loadAssetUrl } from './asset-url.js';
import { createBattleEngine } from './battle-engine.js';
import { chooseDirections, chooseRm2kDirections, DEFAULT_FREQUENCY, DEFAULT_SPEED, DIRECTION_STEPS, moveFrames, moveInterval, rm2kInterval, rm2kMoveFrames, rm2kStopFrames, stopFrames } from './event-movement.js';
import { canEncounter, encounterProgress, encounterStepCount, followerStep, isDashing, moveSpeedFor, pickTroop } from './map-rules.js';
import { WeatherLayer } from './weather.js';
import { createMapEngine } from './map-engine.js';
import { ActorBattler, runBattle, createPicker, expForLevel, actorParamBase, partyAbilities } from './battle.js';

import { runMenu } from './menu.js';
import { runShop } from './shop.js';
import { chipsetAutotileIds, chipsetCellFor, chipsetFillCellFor, chipsetFrameFor, chipsetTileQuads, ATLAS_BASE as CHIPSET_ATLAS_BASE, CHIPSET_COLS } from './chipset.js';
import { runNumberInput, runNameInput } from './entry.js';
import { stagePositions } from './formation.js';

// Event page triggers the scene can never fire (an editor typo or a hand-edited manifest): like every
// unknown vocabulary entry it warns loudly once per page instead of dropping the page in silence.
const KNOWN_TRIGGERS = new Set(['action', 'touch', 'eventTouch', 'autorun', 'parallel']);
const rubyDivide = (left, right) => {
  if (right === 0) throw new RangeError('divided by 0');
  return Number.isInteger(left) && Number.isInteger(right) ? Math.floor(left / right) : left / right;
};
const rubyModulo = (left, right) => {
  if (right === 0) throw new RangeError('divided by 0');
  return ((left % right) + right) % right;
};
// Cells per frame of a walking character (a dash doubles it, see map-rules.js).
const PLAYER_MOVE_SPEED = 6;
// Tileset flag bits shared by the map rules (bush 0x40 is read in the encounter code).
// Picture blend modes, per engine family: MV/MZ's Game_Picture.blendMode is 0 normal, 1 additive,
// 2 multiply, 3 screen; XP, VX, Ace and 2000/2003 use the RGSS blend types 0 normal, 1 addition,
// 2 subtraction (mwg's Picture registers Pixi's `subtract` mode when it is asked for).
const PICTURE_BLEND_MODES = ['normal', 'add', 'multiply', 'screen'];
const PICTURE_BLEND_MODES_RGSS = ['normal', 'add', 'subtract'];
const TILE_FLAG_LADDER = 0x20;
const VEHICLE_BOAT_BIT = 0x200, VEHICLE_SHIP_BIT = 0x400, VEHICLE_AIRSHIP_BIT = 0x800;
const TILE_FLAG_COUNTER = 0x80;
const TILE_FLAG_DAMAGE_FLOOR = 0x100;

// Sprite_Timer's text: minutes unpadded, seconds zero-padded (the engine
// floors the remaining time to whole seconds). Pure so tests can pin it.
export function formatTimer(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
const warnedTriggers = new Set();
export function checkPageTriggers(mapEntry) {
  for (const event of mapEntry?.mwgEvents || [])
    (event.pages || []).forEach((page, index) => {
      const key = `${mapEntry.id}:${event.id}:${index}`;
      if (!page || KNOWN_TRIGGERS.has(page.trigger) || warnedTriggers.has(key)) return;
      warnedTriggers.add(key);
      console.warn(`MWGP map ${mapEntry.id} event ${event.id} page ${index} has trigger '${page.trigger}' (unknown: action/touch/autorun/parallel); this page never fires`);
    });
}

export 
// ---- MV's window colours and gauges ------------------------------------------------------------------------------
// Game text colours are pixels of Window.png: colour n sits at (96 + n % 8 * 12 + 6, 144 + floor(n / 8) * 12 + 6). The gauges use
// 19 (back), 20/21 (HP), 22/23 (MP) and 28/29 (TP), the text 0 (normal), 17 (crisis) and 18 (knockout). The defaults are the
// engine's stock Window.png values, used until (or unless) the game's own file is read.
const STOCK_PALETTE = { text: 0xffffff, crisis: 0xffff40, knockout: 0xff2020, gaugeBack: 0x202040, hp: [0xe08040, 0xf0c040], mp: [0x40c0f0, 0x80e0ff], tp: [0x40c040, 0x80e080] };
let windowPalette = STOCK_PALETTE;
export const gaugePalette = () => windowPalette;

function readWindowPalette(bitmap) {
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

// The game's own font (manifest display.font, copied by the converter): loaded as GameFont and made the window theme's font at
// the engine's size (MV 28, MZ advanced.fontSize) scaled to the canvas, line height size + 8 as the engine's `lineHeight` 36.
async function applyGameFont(mwg, project, assetRoot, pixelHeight) {
  const font = project.display?.font;
  if (!font?.file || !assetRoot || !mwg.setTheme || typeof FontFace === 'undefined') return;
  const face = new FontFace(font.family || 'GameFont', `url(${assetUrl(`${assetRoot}/fonts/${encodeURIComponent(font.file)}`)})`);
  await face.load();
  document.fonts.add(face);
  const scale = pixelHeight && project.display?.height ? pixelHeight / Number(project.display.height) : 1;   // the canvas is sized to the page, the design to display.height
  const size = Number(font.size || 28) * scale;
  // setTheme rebuilds from the library defaults, not from the current theme, so merge with what is set; lineHeight is a multiplier of the size.
  const current = mwg.theme?.() || {};
  mwg.setTheme({ ...current, font: { ...(current.font || {}), family: `${font.family || 'GameFont'}, ${font.fallback || 'sans-serif'}`, size, lineHeight: (Number(font.size || 28) + 8) / Number(font.size || 28) } });
}

// MV's Window.png: a 96x96 background at (0,0) and the 96x96 frame at (96,0) with 24px corners. Composed into one
// nine-patch texture and installed as mwg' window theme, so every dialogue, choice and menu window takes the
// engine's frame instead of the library default. White text on the frame, as in the engine's default window.
async function applyWindowSkin(mwg, url) {
  if (!mwg.setTheme || !mwg.Texture2D || typeof document === 'undefined') return;
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  if (bitmap.width < 192 || bitmap.height < 96) return;   // not a stock Window.png layout
  try { readWindowPalette(bitmap); } catch (error) { console.warn('MWGP window colours not read; using the stock palette', error); }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, 96, 96, 0, 0, 96, 96);
  // The engine draws only the frame's four corners and edges (24px); its middle holds the arrow and pause sprites.
  const frame = document.createElement('canvas');
  frame.width = frame.height = 96;
  const frameContext = frame.getContext('2d');
  frameContext.drawImage(bitmap, 96, 0, 96, 96, 0, 0, 96, 96);
  frameContext.clearRect(24, 24, 48, 48);
  context.drawImage(frame, 0, 0);
  const current = mwg.theme?.() || {};
  mwg.setTheme({ ...current, panel: mwg.Texture2D.from(canvas), panelBorder: 24, padding: 0, color: { ...(current.color || {}), text: 0xffffff, textHighlight: 0xffffff } });
}

export function normalizeDialogueMarkup(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:i|em)\b[^>]*>/gi, '*')
    .replace(/<\/?(?:b|strong)\b[^>]*>/gi, '**');
}

function plainDialogueText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:i|em|b|strong)\b[^>]*>/gi, '');
}

// Older MWG bundles construct MessageBox text with a plain Label. RPG Maker
// text commonly contains inline <i>/<b> tags, so upgrade the body when the
// bundle exposes RichLabel. Choices stay plain because ListView still uses a
// regular Label. RichLabel owns the reveal so markup markers never leak.
function createDialogueBox(mwg, options) {
  const pages = (options.pages || []).map(page => typeof page === 'string'
    ? normalizeDialogueMarkup(page)
    : { ...page, text: normalizeDialogueMarkup(page.text) });
  const choices = (options.choices || []).map(choice => ({ ...choice, text: plainDialogueText(choice.text) }));
  const box = new mwg.MessageBox({ ...options, pages, choices });
  if (!mwg.RichLabel || !box.body || !box.content) return box;
  const oldBody = box.body;
  const body = new mwg.RichLabel({
    wrapWidth: box.contentWidth,
    tagStyles: {
      i: { fontStyle: 'italic' },
      em: { fontStyle: 'italic' },
      b: { fontWeight: 'bold' },
      strong: { fontWeight: 'bold' }
    }
  });
  body.x = oldBody.x;
  body.y = oldBody.y;
  box.content.removeChild(oldBody);
  oldBody.destroy();
  box.content.addChild(body);
  box.body = body;
  let renderedPage = box.pageIndex;
  body.showProgressive(box.pageText, options.speed ?? 40);
  box.renderBody = () => {
    if (renderedPage === box.pageIndex) return;
    renderedPage = box.pageIndex;
    body.showProgressive(box.pageText, options.speed ?? 40);
  };
  const update = box.update.bind(box);
  let revealedCharacters = 0;
  let revealedPageIndex = box.pageIndex;
  const updateReveal = body.updateReveal.bind(body);
  body.updateReveal = dt => {
    if (revealedPageIndex !== box.pageIndex) { revealedPageIndex = box.pageIndex; revealedCharacters = 0; }
    const done = updateReveal(dt);
    const now = Number(body.reveal?.revealed) || 0;
    for (let index = revealedCharacters; index < now; index++) options.onCharacter?.(index);
    revealedCharacters = now;
    return done;
  };
  box.update = dt => {
    body.updateReveal(dt);
    update(dt);
  };
  const handleAction = box.handleAction.bind(box);
  box.handleAction = action => {
    if (action === 'confirm' && !box.pageComplete) body.completeReveal();
    return handleAction(action);
  };
  return box;
}

// MV/MZ plugin and engine sources ship as files next to the manifest (tools/mv-plugins.mjs
// `externalizePluginLibrary`); fetch them before any script can run. A file that cannot be had drops
// that plugin (loudly) instead of the whole library.
async function loadPluginFiles(project) {
  const library = project.pluginLibrary;
  if (!library?.files) return;
  const root = library.root || '';
  const fetchText = async file => { const response = await fetch(`${root}/${file.split('/').map(encodeURIComponent).join('/')}`); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.text(); };
  library.sources ||= {};
  library.engineSources ||= {};
  await Promise.all([
    ...Object.entries(library.files.plugins || {}).map(([name, file]) => fetchText(file).then(text => { library.sources[name] = text; }, error => { console.warn(`MWGP plugin "${name}" could not be loaded (${error?.message || error}); it is skipped`); library.order = (library.order || []).filter(entry => entry !== name); })),
    ...Object.entries(library.files.engine || {}).map(([name, file]) => fetchText(file).then(text => { library.engineSources[name] = text; }, error => console.warn(`MWGP engine file "${name}" could not be loaded (${error?.message || error})`)))
  ]);
  if (!Object.keys(library.engineSources).length) delete library.engineSources;
}

// The game's Marshal data files (`Data/*.dat`, exported by tools/rgss-data.mjs): fetched before any script can run, since
// `load_data` and the GameData registries read them synchronously. A file that cannot be had is skipped loudly.
async function loadRubyData(project) {
  const data = project.rubyData;
  if (!data?.files?.length || !project.assets?.root) return;
  data.tables = {};
  await Promise.all(data.files.map(async name => {
    try {
      const response = await fetch(`${project.assets.root}/${data.root}/${encodeURIComponent(name)}.json`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data.tables[name] = await response.json();
    } catch (error) { console.warn(`MWGP Data/${name} could not be loaded (${error.message}); load_data on it will fail`); }
  }));
}

// RGSS loads a bitmap file synchronously and the game reads its pixels at once (a window skin's text colours, a button's size). A browser
// decodes after the fact, so the small UI folders are decoded up front: Bitmap.new on one of them is then immediate.
const PRELOADED_IMAGE_FOLDERS = ['graphics/windowskins/', 'graphics/ui/', 'graphics/pictures/', 'graphics/icons/'];
async function loadRubyImages(project) {
  const root = project.assets?.root;
  if (!root || !Array.isArray(project.fileIndex) || typeof createImageBitmap !== 'function') return;
  const paths = project.fileIndex.filter(path => /.(png|jpe?g|gif|bmp)$/i.test(path) && PRELOADED_IMAGE_FOLDERS.some(folder => path.toLowerCase().startsWith(folder)));
  if (!paths.length) return;
  const decoded = project.decodedImages = new Map();
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const path = paths[next++];
      const [top, ...rest] = path.split('/');
      const url = `${root}/${top.toLowerCase()}/${rest.map(encodeURIComponent).join('/')}`;
      try {
        const response = await fetch(url);
        if (response.ok) decoded.set(url, await createImageBitmap(await response.blob()));
      } catch { /* the asynchronous load path stays the fallback for this file */ }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
}

const SLOT_COUNT = 5;
// The browser key codes (KeyboardEvent.code) behind a Windows virtual-key code, for the keys a game plausibly reads.
function virtualKeyCodes(vk) {
  if (vk >= 65 && vk <= 90) return [`Key${String.fromCharCode(vk)}`];
  if (vk >= 48 && vk <= 57) return [`Digit${vk - 48}`];
  if (vk >= 96 && vk <= 105) return [`Numpad${vk - 96}`];
  if (vk >= 112 && vk <= 123) return [`F${vk - 111}`];
  return ({ 8: ['Backspace'], 9: ['Tab'], 13: ['Enter', 'NumpadEnter'], 16: ['ShiftLeft', 'ShiftRight'], 17: ['ControlLeft', 'ControlRight'], 18: ['AltLeft', 'AltRight'], 27: ['Escape'], 32: ['Space'], 33: ['PageUp'], 34: ['PageDown'], 35: ['End'], 36: ['Home'], 37: ['ArrowLeft'], 38: ['ArrowUp'], 39: ['ArrowRight'], 40: ['ArrowDown'], 45: ['Insert'], 46: ['Delete'] })[vk] || [];
}

export async function startMwgPlayer(canvas, project) {
  await loadPluginFiles(project);
  await loadRubyData(project);
  await loadRubyImages(project);
  // Loaded here rather than statically so prepareEventCommands stays importable from Node.
  const { createRgssRuntime } = await (project.loadRgssRuntime?.() || import(`/rgss-script.js?v=${Date.now()}`));
  const mwg = globalThis.mwg;
  if (!mwg?.Game || !mwg?.Scene2D || !mwg?.TileMap || !mwg?.SpriteSheet) throw new Error('mwg 2D runtime is unavailable');
  // Construct Game before creating/loading any textures. MWG's pixelArt option
  // sets Pixi's default atlas sampling to nearest-neighbour; doing this after
  // Resources.load() leaves already-created frames with linear filtering and
  // can expose one-pixel seams at tile boundaries.
  const game = new mwg.Game({ canvas, resizeTo: canvas.parentElement, background: 0x000000, pixelArt: true });
  // Set up once per page: the Game, and the audio manager (its tracks and decoded music outlive a map).
  let audioManager = null;
  // Builds the scene class for the map the URL names, with everything that belongs to that map (tileset sheets, event and
  // portrait art, tile layers) in its closure. A map transfer runs it again for the next map (see switchMap below).
  const buildScene = async (params = new URLSearchParams(globalThis.location?.search || '')) => {
  // The URL names the map: a transfer keeps it current (history.replaceState), so a reload lands on the same map.
  // Prefer the requested map when present, while retaining the manifest start map for a
  // clean launch and a safe fallback for malformed/stale URLs.
  const requestedMapId = params.has('map') ? Number(params.get('map')) : NaN;
  const startMapId = Number(project.initialMapId);
  const foundEntry = project.maps.find(map => Number(map.id) === requestedMapId)
    || project.maps.find(map => Number(map.id) === startMapId)
    || project.maps[0];
  // The scene moves and re-images events in place, so it plays on its own copy: the loaded map stays pristine for the next
  // visit (and for a preloaded scene that is never used).
  const pristineEvents = foundEntry?.mwgEvents ?? [];
  const mapEntry = foundEntry && { ...foundEntry, mwgEvents: structuredClone(pristineEvents) };
  checkPageTriggers(mapEntry);
  const map = mapEntry?.data;
  const tileSize = project.display?.tileSize || 48;
  const isXp = project.source?.engine === 'rpg-maker-xp';
  const isRgssAssets = /^rpg-maker-(?:xp|vx(?:-?ace)?)$/.test(String(project.source?.engine || ''));
  const characterAssetUrl = name => `${project.assets.root}/${isRgssAssets ? 'graphics/Characters' : 'img/characters'}/${encodeURIComponent(name)}.png`;
  // MV/MZ map scroll type: 0 fixed, 1 loops vertically, 2 horizontally, 3 both (the map is drawn and walked as a torus).
  const loopX = !isXp && (Number(map?.scrollType) & 2) !== 0, loopY = !isXp && (Number(map?.scrollType) & 1) !== 0;
  const wrapCell = (x, y) => [loopX ? ((x % map.width) + map.width) % map.width : x, loopY ? ((y % map.height) + map.height) % map.height : y];
  const is2k3 = project.source?.engine === 'rpg-maker-2003';
  const xpFormat = project.tilesetFormat;
  const xpStaticBase = isXp ? Number(xpFormat?.staticTileBase) : 0;
  // 2003 map data already holds atlas frames (+1, 0 = empty): frames are identity minus one.
  const frameBase = is2k3 ? 1 : xpStaticBase;
  if (isXp && (!Number.isInteger(xpStaticBase) || xpStaticBase <= 0)) {
    throw new Error('XP MWGP project is missing a valid tilesetFormat.staticTileBase');
  }
  if (!map) throw new Error('MWGP project has no map');
  const position = { ...(project.player || { x: 0, y: 0 }) };
  const requestedX = params.has('x') ? Number(params.get('x')) : NaN;
  const requestedY = params.has('y') ? Number(params.get('y')) : NaN;
  if (Number.isFinite(requestedX)) position.x = requestedX;
  if (Number.isFinite(requestedY)) position.y = requestedY;
  // Change Tileset (282) reloads the map with `&tileset=<id>` (the tileset is fixed when the scene is built).
  const tilesetId = params.has('tileset') && Number.isFinite(Number(params.get('tileset'))) && project.tilesets?.[Number(params.get('tileset'))] ? Number(params.get('tileset')) : map.tilesetId;
  const tilesetFlags = project.tilesets?.[tilesetId]?.flags || [];
  const assetRoot = project.assets?.kind === 'decoded' ? project.assets.root : null;
  const tileset = project.tilesets?.[tilesetId];
  const names = tileset?.tilesetNames || [];
  const realSheets = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter(index => names[index]).map(index => ({ slot: index, url: `${assetRoot}/img/tilesets/${encodeURIComponent(names[index])}${/\.(png|bmp|xyz)$/i.test(names[index]) ? '' : '.png'}` }));
  const sheetEntries = assetRoot && realSheets.length ? realSheets : [{ slot: 5, url: placeholderSheet() }];
  const xpAutotileEntries = isXp && assetRoot ? (tileset?.autotileNames || []).map((name, index) => name ? { index, url: `${assetRoot}/graphics/Autotiles/${encodeURIComponent(name)}.png` } : null).filter(Boolean) : [];
  const sheetUrls = sheetEntries.map(entry => entry.url);
  // A single broken or stalled optional asset must not hold the complete game
  // startup hostage. The underlying request may finish later and be cached by
  // MWG, but scene creation gets a bounded failure and can use its normal
  // missing-asset fallback.
  const loadResource = url => {
    let timer;
    return Promise.race([
      Promise.resolve().then(() => mwg.Resources.load([url])),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`asset load timeout: ${url}`)), 12000); })
    ]).finally(() => clearTimeout(timer));
  };
  const hasNativeAutotiles = typeof mwg.TileMap.prototype?.addAutotileLayer === 'function';
  const sheetResults = await Promise.allSettled(sheetUrls.map(loadResource));
  const missingSheets = sheetEntries.filter((_, index) => sheetResults[index]?.status !== 'fulfilled');
  const placeholderUrl = missingSheets.length ? placeholderSheet() : null;
  if (placeholderUrl) await loadResource(placeholderUrl);
  const renderSheetEntries = sheetEntries.map((entry, index) => sheetResults[index]?.status === 'fulfilled' ? entry : { ...entry, url: placeholderUrl });
  const fallbackSheetUrl = renderSheetEntries[0]?.url || placeholderSheet();
  for (const entry of missingSheets) console.warn(`MWGP tileset sheet '${entry.url}' is missing; using a placeholder for slot ${entry.slot}`);
  // MV A4 (slot 3) is drawn by the library's native autotile layer (`mode: 'mixed'`: floor and wall tables by kind row)
  // when the library also carries the table-edge strip and shadow layer this player pairs with it; older libraries
  // keep the static atlas for every family. A placeholder standing in for a missing sheet has no autotile art to sample.
  const hasEngineExtras = typeof mwg.TileMap.prototype?.addShadowLayer === 'function';
  // Event movement runs on the library's MoveRouteRunner, including the diagonal, facing-relative and aimed steps that only
  // releases after 0.22.0 have; refuse loudly rather than let a route throw in the middle of a cutscene.
  assertMoveRouteSupport(mwg);
  const mvA4Native = hasNativeAutotiles && hasEngineExtras && !isXp && renderSheetEntries.some(entry => entry.slot === 3 && entry.url !== placeholderUrl);
  const sheets = await Promise.all(renderSheetEntries.map(entry => entry.slot < 4 && !(mvA4Native && entry.slot === 3)
    ? buildAutotileSheet(entry.url, entry.slot, mwg, tilesetFlags)
    : Promise.resolve(mwg.SpriteSheet.grid(entry.url, tileSize))));
  let chipsetAtlasCanvas = null;
  // RPG Maker 2003: compose the chipset atlas (chipset image, then one
  // frame per autotile id spliced from its four connection quarters;
  // chipset.js has the shared layout) and use it as the slot-5 sheet.
  // Water animation across frames is not composed (frame 0 only).
  if (is2k3) {
    const slot = renderSheetEntries.findIndex(entry => entry.slot === 5);
    if (slot >= 0) {
      try {
        // The texture's source wraps the decoded image; drawImage needs the image (or bitmap) itself.
        const textureSource = mwg.Texture2D.from(renderSheetEntries[slot].url)?.source;
        const source = textureSource?.resource ?? textureSource;
        const canvas = document.createElement('canvas');
        const autotiles = chipsetAutotileIds();
        canvas.width = 480; canvas.height = Math.ceil((CHIPSET_ATLAS_BASE + autotiles.length) / CHIPSET_COLS) * 16;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(source, 0, 0);
        autotiles.forEach((id, rank) => {
          const frame = CHIPSET_ATLAS_BASE + rank;
          const dx = (frame % CHIPSET_COLS) * 16;
          const dy = Math.floor(frame / CHIPSET_COLS) * 16;
          const quads = chipsetTileQuads(id);
          if (quads) {
            quads.forEach((quad, k) => ctx.drawImage(source, quad.x, quad.y, 8, 8, dx + (k % 2) * 8, dy + Math.floor(k / 2) * 8, 8, 8));
          } else {
            const fill = chipsetFillCellFor(id);
            ctx.drawImage(source, fill.x * 16, fill.y * 16, 16, 16, dx, dy, 16, 16);
          }
        });
        sheets[slot] = mwg.SpriteSheet.fromTexture(mwg.Texture2D.from(canvas), tileSize);
        chipsetAtlasCanvas = canvas;
      } catch (error) { console.warn('MWGP 2003 chipset atlas failed; drawing the raw chipset', error); }
    }
  }
  // The static autotile atlases drawn onto canvases belong to this map's scene and go with it.
  const ownedAtlases = sheets.filter((_, index) => renderSheetEntries[index].slot < 4 && !(mvA4Native && renderSheetEntries[index].slot === 3));
  const mvA4Sheet = mvA4Native ? sheets[renderSheetEntries.findIndex(entry => entry.slot === 3)] : null;
  // The A2 sheet stays on the atlas; its table-edge strips read the raw sheet.
  const mvA2Entry = renderSheetEntries.find(entry => entry.slot === 1 && entry.url !== placeholderUrl);
  const mvA2Raw = hasEngineExtras && !isXp && mvA2Entry ? mwg.SpriteSheet.grid(mvA2Entry.url, tileSize) : null;
  const xpAutotileUrls = xpAutotileEntries.map(entry => entry.url);
  const xpAutotileResults = isXp ? await Promise.allSettled(xpAutotileUrls.map(loadResource)) : [];
  const xpAutotileSheets = isXp ? xpAutotileEntries.filter((_, index) => xpAutotileResults[index]?.status === 'fulfilled').map(entry => ({ ...entry, sheet: mwg.SpriteSheet.grid(entry.url, 16) })) : [];
  for (const entry of xpAutotileEntries.filter((_, index) => xpAutotileResults[index]?.status !== 'fulfilled')) console.warn(`MWGP XP autotile '${entry.url}' is missing; keeping the compatibility path for this map`);
  // XP's autotile layout is uniform per source image and maps directly to MWG; MV A4 rides `mode: 'mixed'` (above).
  const nativeAutotilesReady = hasNativeAutotiles && isXp && xpAutotileEntries.length > 0 && xpAutotileSheets.length === xpAutotileEntries.length;
  const commonCommandLists = Object.values(project.commonEvents || {});
  const eventNames = [...new Set([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => [page.image?.name, ...collectRouteImageNames(page.commands), ...collectVehicleImageNames(page.commands), ...collectActorImageNames(page.commands)])), ...commonCommandLists.flatMap(commands => [...collectRouteImageNames(commands), ...collectVehicleImageNames(commands), ...collectActorImageNames(commands)]), ...followerCharacterNames(project)].filter(Boolean))];
  const playerUrl = project.assets?.characters && project.playerSprite?.name ? characterAssetUrl(project.playerSprite.name) : null;
  const eventUrls = project.assets?.characters ? eventNames.map(characterAssetUrl) : [];
  const portraitNames = [...new Set([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => collectPortraitNames(page.commands))), ...commonCommandLists.flatMap(collectPortraitNames)])];
  const portraitUrls = project.assets?.faces ? portraitNames.map(name => `${project.assets.root}/img/faces/${encodeURIComponent(name)}.png`) : [];
  const pictureNames = [...new Set([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => collectPictureNames(page.commands))), ...commonCommandLists.flatMap(collectPictureNames)])];
  const pictureUrls = project.assets?.pictures ? pictureNames.map(name => `${project.assets.root}/img/pictures/${encodeURIComponent(name)}.png`) : [];
  const soundNames = [...new Set([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => collectSoundNames(page.commands))), ...commonCommandLists.flatMap(collectSoundNames)])];
  const musicNames = [...new Map([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => collectMusicNames(page.commands))), ...commonCommandLists.flatMap(collectMusicNames)].map(entry => [`${entry.dir}/${entry.name}`, entry])).values()];
  const mapSettings = map.settings || {};
  const initialPanoramaUrl = isXp && assetRoot && mapSettings.panoramaName ? `${assetRoot}/graphics/Panoramas/${encodeURIComponent(mapSettings.panoramaName)}.png` : null;
  const initialFogUrl = isXp && assetRoot && mapSettings.fogName ? `${assetRoot}/graphics/Fogs/${encodeURIComponent(mapSettings.fogName)}.png` : null;
  // MV/MZ map parallax (properties: image, loop, scroll speed); '!' in front of the name means it scrolls with the map.
  const parallaxUrlFor = name => project.assets?.parallaxes && assetRoot && name ? `${assetRoot}/img/parallaxes/${encodeURIComponent(name)}.png` : null;
  const windowSkinUrl = project.assets?.windowSkin && assetRoot ? `${assetRoot}/img/system/Window.png` : null;
  const initialParallaxUrl = !isXp && map.parallaxShow !== false ? parallaxUrlFor(map.parallaxName) : null;
  const balloonUrl = project.assets?.system ? `${project.assets.root}/img/system/Balloon.png` : null;
  const animationSheetNames = [...new Set([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => collectAnimationSheetNames(page.commands, project.database?.animations))), ...commonCommandLists.flatMap(commands => collectAnimationSheetNames(commands, project.database?.animations))])];
  const animationUrls = project.assets?.animations ? animationSheetNames.map(name => `${project.assets.root}/img/animations/${encodeURIComponent(name)}.png`) : [];
  const meNames = [...new Set([...(mapEntry?.mwgEvents || []).flatMap(event => event.pages.flatMap(page => collectMeNames(page.commands))), ...commonCommandLists.flatMap(collectMeNames)])];
  const optionalUrls = [...new Set([...(playerUrl ? [playerUrl] : []), ...eventUrls, ...portraitUrls, ...pictureUrls, ...(balloonUrl ? [balloonUrl] : []), ...animationUrls, ...(initialPanoramaUrl ? [initialPanoramaUrl] : []), ...(initialFogUrl ? [initialFogUrl] : []), ...(initialParallaxUrl ? [initialParallaxUrl] : []), ...(windowSkinUrl ? [windowSkinUrl] : [])])];
  // A project can reference an optional/plugin-generated image that is absent
  // from the distributed archive. Load each asset independently so one stale
  // reference does not discard the complete Pixi renderer.
  const loadResults = await Promise.allSettled(optionalUrls.map(loadResource));
  const loadedUrls = new Set(optionalUrls.filter((_, index) => loadResults[index].status === 'fulfilled'));
  await applyGameFont(mwg, project, assetRoot, canvas?.clientHeight || 0).catch(error => console.warn('MWGP game font not applied', error));
  if (windowSkinUrl && loadedUrls.has(windowSkinUrl)) await applyWindowSkin(mwg, windowSkinUrl).catch(error => console.warn('MWGP window skin not applied', error));
  // Character sheets are sliced by the converter-measured frame geometry
  // (manifest characterFrames), never by assuming 48px cells: the engine's
  // own rule divides the bitmap by a $-prefix 3x4 grid or a standard 12x8 one.
  const playerGeom = characterGeometry(project.playerSprite?.name, project.characterFrames?.[project.playerSprite?.name]);
  const playerSheet = playerUrl && loadedUrls.has(playerUrl) ? mwg.SpriteSheet.grid(playerUrl, playerGeom.fw, playerGeom.fh) : null;
  const eventGeoms = new Map(project.assets?.characters ? eventNames.map(name => [name, characterGeometry(name, project.characterFrames?.[name])]) : []);
  const eventSheets = new Map(project.assets?.characters ? eventNames.filter((_, index) => loadedUrls.has(eventUrls[index])).map(name => [name, mwg.SpriteSheet.grid(characterAssetUrl(name), eventGeoms.get(name).fw, eventGeoms.get(name).fh)]) : []);
  // MV/MZ faces are 144 px cells (4x2); RPG Maker 2000/2003 faces are 48 px cells (4x4).
  const faceCell = /^rpg-maker-200[03]$/.test(String(project.source?.engine)) ? 48 : 144;
  const portraitSheets = new Map(project.assets?.faces ? portraitNames.filter((_, index) => loadedUrls.has(portraitUrls[index])).map(name => [name, mwg.SpriteSheet.grid(`${project.assets.root}/img/faces/${encodeURIComponent(name)}.png`, faceCell)]) : []);
  const pictureTextures = new Map(project.assets?.pictures ? pictureNames.filter((_, index) => loadedUrls.has(pictureUrls[index])).map(name => [name, mwg.Resources.texture(`${project.assets.root}/img/pictures/${encodeURIComponent(name)}.png`)]) : []);
  // Balloon.png is an 8-column strip per balloon row (48px cells, 15 rows);
  // animation sheets are 192px cells. Both verified against project data.
  const balloonSheet = balloonUrl && loadedUrls.has(balloonUrl) ? mwg.SpriteSheet.grid(balloonUrl, 48) : null;
  const animationSheets = new Map(project.assets?.animations ? animationSheetNames.filter((_, index) => loadedUrls.has(animationUrls[index])).map(name => [name, mwg.SpriteSheet.grid(`${project.assets.root}/img/animations/${encodeURIComponent(name)}.png`, 192)]) : []);
  // Audio: BGM/BGS/ME/SE with volume, pitch and pan, format-independent (see audio-manager.js).
  // The manager is created only for decoded projects; tracks decode lazily on first use, and the
  // sounds this map's events and the engine itself use are warmed up front.
  const audio = audioManager ??= (assetRoot && project.assets?.audio ? new AudioManager({ root: assetRoot, lib: mwg.Audio, index: project.audio?.index, cacheVersion: `${project.source?.convertedAt || ''}:assets${project.assets?.revision || 0}`, soundfontUrls: [project.audio?.soundfont ? `${assetRoot}/audio/${project.audio.soundfont}` : null, '/soundfont.sf2'].filter(Boolean) }) : null);
  if (audio) {
    const systemTracks = project.audio?.system || {};
    audio.preload([
      ...soundNames.map(name => ({ kind: 'se', name })), ...meNames.map(name => ({ kind: 'me', name })),
      ...Object.values(systemTracks.sounds || {}).map(track => ({ kind: 'se', name: track.name }))
    ]);
    audio.unlock();
  }
  // Only layers 0-3 hold tiles. Layer 4 is shadow bits (the engine draws them
  // as translucent quads, not tile frames) and layer 5 is region IDs
  // (Game_Map.regionId reads tileId(x, y, 5)); mapping either through
  // tileToFrame would render tileset-B frames in their place.
  // RPG Maker's star tiles are drawn in the upper tilemap layer, above the
  // player and events. XP stores the same notion as a numeric priority table.
  // Keep every source layer in the base map: a star tile can still be part of
  // the composed ground image, and removing it per-layer loses the lower half
  // of some roofs/trees when another layer occupies the same cell. The upper
  // pass is a second, sparse map containing only the effective (top-most)
  // tile at each cell, matching RPG Maker's priority resolution.
  const isAboveTile = tile => isXp
    ? Number(tileset?.priorities?.[tile] ?? 0) >= 2
    : (Number(tilesetFlags[tile] ?? 0) & 0x10) !== 0;
  const isAutotile = tile => isXp ? tile > 0 && tile < xpStaticBase : tile >= 2048 && tile < 8192;
  // Cells a native autotile layer draws instead of the static atlas: every XP autotile, and MV A4 (ids 5888-8191).
  const isNativeAutotile = tile => isXp ? nativeAutotilesReady && isAutotile(tile) : mvA4Native && tile >= 5888 && tile < 8192;
  const layers = Array.from({ length: 4 }, (_, index) => rpgmLayer(map, index).map(tile => isXp && isAboveTile(tile) || isNativeAutotile(tile) ? mwg.EMPTY : tileToFrame(tile, renderSheetEntries, sheets, mwg, isXp, tilesetFlags, frameBase)));
  // An XP autotile id (48 per slot) whose slot has no image in the tileset (or a missing file) has no set to
  // resolve against, and addAutotileLayer throws on it; such cells draw nothing (as RPG Maker does).
  const xpAutotileSlots = new Set(xpAutotileSheets.map(entry => entry.index));
  const hasAutotileSet = tile => xpAutotileSlots.has(Math.floor(tile / 48));   // XP ids 48..383: slot = floor(id / 48), 1-based like autotileNames
  const xpAutotileLayers = isXp ? Array.from({ length: 4 }, (_, index) => rpgmLayer(map, index).map(tile => tile > 0 && tile < xpStaticBase && !isAboveTile(tile) && hasAutotileSet(tile) ? tile : mwg.EMPTY)) : [];
  const effectiveTiles = Array.from({ length: map.width * map.height }, (_, cell) => {
    for (let layer = 3; layer >= 0; layer--) {
      const tile = Number(map.data?.[layer * map.width * map.height + cell] || 0);
      if (tile) return tile;
    }
    return 0;
  });
  const aboveLayers = isXp
    ? Array.from({ length: 4 }, (_, index) => rpgmLayer(map, index).map(tile => isAboveTile(tile) && !isNativeAutotile(tile) ? tileToFrame(tile, renderSheetEntries, sheets, mwg, isXp, tilesetFlags, frameBase) : mwg.EMPTY))
    : [effectiveTiles.map(tile => isAboveTile(tile) && !isNativeAutotile(tile) ? tileToFrame(tile, renderSheetEntries, sheets, mwg, isXp, tilesetFlags, frameBase) : mwg.EMPTY)];
  // MV A4 cells, layer by layer: the ones drawn beneath characters, and (as one sparse layer, like the atlas path) the effective star tiles above them.
  const isA4Cell = tile => tile >= 5888 && tile < 8192;
  const mvA4Layers = mvA4Native ? Array.from({ length: 4 }, (_, index) => rpgmLayer(map, index).map(tile => isA4Cell(tile) && !isAboveTile(tile) ? tile : mwg.EMPTY)) : [];
  const mvA4AboveLayer = mvA4Native ? effectiveTiles.map(tile => isA4Cell(tile) && isAboveTile(tile) ? tile : mwg.EMPTY) : null;
  // Map layer 4 holds shadow bits and the engine draws them after layers 0-1; a table's front edge goes on the cell below it.
  const shadowBits = hasEngineExtras && !isXp ? rpgmLayer(map, 4) : null;
  const hasShadow = shadowBits?.some(bits => (bits & 0x0f) !== 0);
  const tableEdgeCells = mvA2Raw && !isXp ? mwg.rpgmTableEdgeCells({ width: map.width, height: map.height, ground: rpgmLayer(map, 0), objects: rpgmLayer(map, 1), flags: tilesetFlags }) : null;
  const hasTableEdge = tableEdgeCells?.some(tile => tile > 0);
  const xpAboveAutotileLayers = isXp ? Array.from({ length: 4 }, (_, index) => rpgmLayer(map, index).map(tile => tile > 0 && tile < xpStaticBase && isAboveTile(tile) && hasAutotileSet(tile) ? tile : mwg.EMPTY)) : [];
  const PlayerScene = class extends mwg.Scene2D {
    create() {
      this.project = project;
      this.tileMap = new mwg.TileMap({ width: map.width, height: map.height, sheet: sheets, tileWidth: tileSize, tileHeight: tileSize });
      this.panorama = initialPanoramaUrl && loadedUrls.has(initialPanoramaUrl) && mwg.TiledSprite ? new mwg.TiledSprite({ texture: mwg.Resources.texture(initialPanoramaUrl), width: game.width, height: game.height }) : null;
      if (this.panorama) this.stage.addChild(this.panorama);
      // MV/MZ parallax: the far background behind the tilemap; Change Parallax (284) replaces it.
      this.parallax = null;
      this.parallaxState = { name: '', loopX: false, loopY: false, sx: 0, sy: 0, driftX: 0, driftY: 0 };
      if (initialParallaxUrl && loadedUrls.has(initialParallaxUrl) && mwg.TiledSprite) this.installParallax({ name: map.parallaxName, loopX: map.parallaxLoopX === true, loopY: map.parallaxLoopY === true, sx: map.parallaxSx, sy: map.parallaxSy }, initialParallaxUrl);
      // MWG's Camera applies the world transform on whole screen pixels. This
      // avoids fractional camera translations (and the resulting seams or
      // shimmer) when a tile map is displayed at a browser/device scale.
      this.camera = mwg.Camera ? new mwg.Camera({ zoom: 1, pixelPerfectTileSize: tileSize }) : null;
      if (this.camera) {
        this.camera.setViewport(game.width, game.height);
        // Match RPG Maker's edge-clamped display position: a player near the
        // map edge must not reveal empty space outside the map rectangle.
        // A looping axis has no edge to clamp against.
        this.camera.setBounds({ minX: loopX ? -1e9 : 0, minY: loopY ? -1e9 : 0, maxX: loopX ? 1e9 : map.width * tileSize, maxY: loopY ? 1e9 : map.height * tileSize });
        this.stage.addChild(this.camera.world);
      }
      const world = this.camera?.world || this.stage;
      // RPG Maker sorts character sprites by their feet position, not by the
      // order in which events happen to appear in the JSON. Keep the map's
      // priority layer above characters and let the character layer sort by
      // depth as actors move.
      this.world = world;
      world.sortableChildren = true;
      const fillBase = tileMap => layers.forEach((data, index) => {
        tileMap.addLayer(`rpgm-${index}`, data);
        if (isXp && xpAutotileSheets.length) tileMap.addAutotileLayer(`rpgm-xp-${index}`, xpAutotileLayers[index], xpAutotileSheets.map(entry => ({ sheet: entry.sheet, format: 'rpgm-xp', index: entry.index })));
        if (mvA4Native) tileMap.addAutotileLayer(`rpgm-a4-${index}`, mvA4Layers[index], { sheet: mvA4Sheet, slot: 3, mode: 'mixed' });
        if (index === 1 && hasShadow) tileMap.addShadowLayer('rpgm-shadow', shadowBits.map(bits => bits & 0x0f));
        if (index === 1 && hasTableEdge) tileMap.addAutotileLayer('rpgm-table-edge', tableEdgeCells, { sheet: mvA2Raw, slot: 1, tableEdge: true });
      });
      fillBase(this.tileMap);
      world.addChild(this.tileMap);
      this.tileMap.zIndex = 0;
      this.aboveMap = new mwg.TileMap({ width: map.width, height: map.height, sheet: sheets, tileWidth: tileSize, tileHeight: tileSize });
      const fillAbove = aboveMap => {
      aboveLayers.forEach((data, index) => {
        aboveMap.addLayer(`rpgm-above-${index}`, data);
        if (isXp && xpAutotileSheets.length) aboveMap.addAutotileLayer(`rpgm-xp-above-${index}`, xpAboveAutotileLayers[index], xpAutotileSheets.map(entry => ({ sheet: entry.sheet, format: 'rpgm-xp', index: entry.index })));
      });
      if (mvA4AboveLayer) aboveMap.addAutotileLayer('rpgm-a4-above', mvA4AboveLayer, { sheet: mvA4Sheet, slot: 3, mode: 'mixed' });
      };
      fillAbove(this.aboveMap);
      this.aboveMap.zIndex = 1000000000;
      // A looping map is drawn again one map away on each looping axis, so the seam shows the other edge.
      this.loopCopies = [];
      if (loopX || loopY) {
        for (const oy of loopY ? [-1, 0, 1] : [0]) for (const ox of loopX ? [-1, 0, 1] : [0]) {
          if (!ox && !oy) continue;
          const base = new mwg.TileMap({ width: map.width, height: map.height, sheet: sheets, tileWidth: tileSize, tileHeight: tileSize });
          fillBase(base); base.zIndex = 0; base.x = ox * map.width * tileSize; base.y = oy * map.height * tileSize; world.addChild(base);
          const above = new mwg.TileMap({ width: map.width, height: map.height, sheet: sheets, tileWidth: tileSize, tileHeight: tileSize });
          fillAbove(above); above.zIndex = 1000000000; above.x = base.x; above.y = base.y; world.addChild(above);
          this.loopCopies.push(base, above);
        }
      }
      this.fog = initialFogUrl && loadedUrls.has(initialFogUrl) && mwg.TiledSprite ? new mwg.TiledSprite({ texture: mwg.Resources.texture(initialFogUrl), width: game.width, height: game.height }) : null;
      if (this.fog) { this.fog.alpha = Math.max(0, Math.min(1, Number(mapSettings.fogOpacity ?? 0) / 255)); this.stage.addChild(this.fog); }
      // Foreground layers from a third-party plugin's map note tags are deliberately not read
      // here: a plugin's note semantics are the plugin's, not the engine's (docs/removed-shims.md).
      // Placed directly above the map, below every sprite/window layer added further down,
      // so a fade or flash washes the world without obscuring dialogue text on top of it.
      this.screenEffects = mwg.ScreenEffects ? new mwg.ScreenEffects({ width: game.width, height: game.height, toneTarget: this.world }) : null;
      if (this.screenEffects) this.stage.addChild(this.screenEffects);
      mwg.Input.attach();
      // Click (or tap) a cell to walk there, as MV's touch movement does.
      this.clearPointer();
      this.onPointerDown = event => this.pointerDown(event);
      canvas?.addEventListener('pointerdown', this.onPointerDown);
      // Maniac Get Mouse Position reads the last pointer position over the game canvas, in game pixels.
      this.onPointerMove = event => { const rect = canvas.getBoundingClientRect(); this.pointerPosition = { x: Math.round((event.clientX - rect.left) * (game.width / rect.width)), y: Math.round((event.clientY - rect.top) * (game.height / rect.height)) }; };
      canvas?.addEventListener('pointermove', this.onPointerMove);
      this.encounterBusy = false;
      this.rearmEncounter();
      bindPlayerInput(mwg);
      this.cooldown = 0;
      this.autotileFrame = 0;
      this.autotileElapsed = 0;
      this.messageOptions = { position: 2, frame: 0 };
      this.audio = audio;
      // MV Scroll Map pans belong to the map: a transfer rebuilds the scene
      // and resets them, matching MV where scrolling does not survive a move.
      this.cameraPan = { x: 0, y: 0 };
      this.panTween = null;
      this.facing = 'down';
      this.gameState = new mwg.Rpg.GameState();
      // Party, inventory and gold have no home in mwg' GameState (switches
      // and variables only), so the player carries them alongside it and saves
      // them through the same transfer/save payloads below.
      this.rpgExtra = { ...freshExtraState(), party: [...(project.initialParty || [])] };
      this.erasedEvents = new Set();
      this.eventAlpha = new Map();
      this.mapRuntime = {};
      this.pendingRuntimeState = null;
      this.currentEvent = null;
      this.commonEventDepth = 0;
      this.rgss = createRgssRuntime(this, { mapId: mapEntry.id, mapEvents: mapEntry.mwgEvents || [], mapSize: { width: map.width, height: map.height }, library: project.rubyLibrary, pluginLibrary: project.pluginLibrary, rubyData: project.rubyData?.tables, fileIndex: project.fileIndex, textFiles: project.textFiles, dialect: isXp ? 'rgss' : 'mv' });
      this.shake = null;
      this.saves = new mwg.SaveSystem({ namespace: `mwgp:${project.source?.projectName || 'project'}`, version: 1 });
      const newGame = new URLSearchParams(globalThis.location?.search || '').get('newGame') === '1';
      if (newGame) {
        globalThis.__mwgpArrival = 'new';
        try { this.saves.delete('runtime-transition'); } catch (error) { console.warn('MWGP new-game transition cleanup failed', error); }
        const clean = new URL(globalThis.location.href); clean.searchParams.delete('newGame'); history.replaceState(null, '', clean);
      }
      let transition = null;
      if (!newGame) {
        try { transition = this.saves.load('runtime-transition'); } catch (error) { console.warn('MWGP transition load failed; starting fresh', error); }
      }
      if (transition?.state?.rpg) {
        try {
          const entry = (project.maps || []).find(map => Number(map.id) === Number(transition.state.mapId));
          if (!entry) throw new Error(`unknown map ${transition.state.mapId}`);
          const next = sanitizeMapPosition({ x: transition.state.x, y: transition.state.y }, entry);
          position.x = next.x; position.y = next.y;
          this.facing = transition.state.facing || 'down';
          this.gameState = mwg.Rpg.GameState.fromJSON(transition.state.rpg);
          if (transition.state.extra) this.rpgExtra = { ...freshExtraState(), ...transition.state.extra };
          this.pendingRuntimeState = transition.state;
        } catch (error) { console.warn('MWGP transition state was invalid; starting fresh on the start map', error); }
        try { this.saves.delete('runtime-transition'); } catch { /* headless */ }
      }
      // Carry the music across the page reload a map transfer causes (same track continues from
      // its position), then let the map's own autoplay BGM/BGS take over like the engine does.
      if (this.audio) {
        this.audio.restore(transition?.state?.audio);
        this.applyMapAudio();
      }
      this.eventSprites = [];
      this.vehicleSprites = [];
      this.rpgExtra.vehicles = { ...(project.vehicles || {}), ...(this.rpgExtra.vehicles || {}) };
      this.activeVehicle = this.rpgExtra.activeVehicle || null;
      // Sprites render at their sheet's natural cell size (scaled to the tile
      // grid), feet-anchored like the engine: Sprite_Character centers x on
      // the tile and puts the sprite bottom at the tile bottom minus shiftY
      // (6px, or 0 for `!` object characters).
      this.saveKey = event => { if (event.key === 'F5') { event.preventDefault(); this.saveGame(); } if (event.key === 'F9') { event.preventDefault(); this.loadGame(); } if ((event.key === 'Escape' || event.key === 'x' || event.key === 'X') && this.menuAllowed() && !event.ctrlKey && !event.altKey && !event.metaKey) { event.preventDefault(); this.openMenu(); } if (event.key === 'm' && !event.ctrlKey && !event.altKey && !event.metaKey && !this.dialogue && this.audio) { this.flashTitle(this.audio.toggleMute() ? '🔇 Muted (M)' : '🔊 Sound on (M)'); } };
      window.addEventListener('keydown', this.saveKey);
      // Raw key state for Maniac Key Input Proc Ex (KeyboardEvent.code of every key currently down).
      this.rawKeys = new Set();
      this.onRawKeyDown = event => this.rawKeys.add(event.code);
      this.onRawKeyUp = event => this.rawKeys.delete(event.code);
      this.onRawBlur = () => this.rawKeys.clear();
      window.addEventListener('keydown', this.onRawKeyDown); window.addEventListener('keyup', this.onRawKeyUp); window.addEventListener('blur', this.onRawBlur);
      this.dialogue = null;
      // MessageBox is updated before the scene. When the final confirm closes
      // a box, the same justPressed input would otherwise fall through to the
      // map and activate the event again on the very next line.
      this.confirmLock = false;
      this.confirmLockUntil = 0;
      this.eventQueue = Promise.resolve();
      this.backgroundRoutes = new Map();
      this.activeRoutes = new Set();
      this.eventMovers = new Map();
      this.routeThrough = new Map();
      this.routeOptions = new Map();
      this.restoreRuntimeState(this.pendingRuntimeState);
      if (this.activeVehicle && !this.usesVehiclePassability()) { this.routeThrough.set("player", true); }
      this.pendingRuntimeState = null;
      this.eventRunning = false;
      this.parallelTimer = 0;
      this.preloadTimer = 0;
      const playerIndex = Number(project.playerSprite?.index) || 0;
      const initialPlayerTexture = playerSheet?.get(characterCellIndex(playerGeom, playerIndex, 2, 1));
      this.player = playerSheet ? new mwg.AnimatedSprite({ texture: initialPlayerTexture }) : new mwg.TintedSprite({ texture: mwg.Resources.texture(fallbackSheetUrl) });
      if (playerSheet) (isXp ? addXpCharacterAnimations : addCharacterAnimations)(this.player, playerSheet, playerIndex, playerGeom.big);
      this.playerSize = playerSheet ? characterPixelSize(playerGeom, tileSize) : { w: tileSize, h: tileSize, shift: 0 };
      this.player.width = this.playerSize.w; this.player.height = this.playerSize.h; this.player.tint = 0xffffff;
      this.player.zIndex = characterDepth(position.y, 1);
      world.addChild(this.player);
      if (this.playerRouteImage) this.setRouteImage({ target: 'player', image: this.playerRouteImage });
      world.addChild(this.aboveMap);
      if (isXp && globalThis.__mwgpPlayerCharacter) Promise.resolve().then(() => this.setPlayerCharacter(globalThis.__mwgpPlayerCharacter));
      // Pictures ride on mwg's PictureLayer: one named stack per scene (the name is the RPG Maker
      // picture id), which owns the container and the draw order. Each Picture carries the real
      // RGSS/MV tone and can register the XP `subtract` blend mode.
      this.pictures = new mwg.PictureLayer();
      this.stage.addChild(this.pictures.container);
      // Weather particles sit on the screen, above the map and pictures and below the windows.
      this.weatherSprites = new mwg.Container2D();
      this.stage.addChild(this.weatherSprites);
      this.weatherLayer = new WeatherLayer({ layer: this.weatherSprites, width: game.width, height: game.height, createSprite: texture => new mwg.TintedSprite({ texture }), createTexture: spec => weatherTexture(mwg, spec) });
      // RPG Maker draws pictures below the message/choice windows: the window
      // stack joins the stage after the picture layer, so a fullscreen splash
      // can never cover the question text (Pokemon Void intro).
      this.windows = new mwg.WindowStack();
      this.stage.addChild(this.windows);
      // Scene_Map starts the map name window only for a transfer or a new game, not for a loaded save.
      const arrival = globalThis.__mwgpArrival || 'load';
      globalThis.__mwgpArrival = null;
      this.showMapName(arrival);
      if (arrival === 'transfer') setTimeout(() => { if (this.mover && !this.disposed) this.autosave(); }, 500);   // Scene_Map.onTransferEnd
      this.windows.setViewport(game.width, game.height);
      this.pictureTweens = new Map();
      this.overlayLayer = new mwg.Container2D();
      this.overlayLayer.zIndex = 1000000001;
      world.addChild(this.overlayLayer);
      this.overlayAnims = [];
      this.mover = new mwg.Rpg.GridMover(this.player, position.x, position.y, { tileWidth: tileSize, tileHeight: tileSize, speed: PLAYER_MOVE_SPEED, walkAnimation: direction => `walk-${direction}`, idleAnimation: direction => `idle-${direction}` });
      this.pendingStep = null;
      this.refreshPartyVisuals({ refreshLeader: !this.playerRouteImage });
      this.refreshEventSprites();
      this.refreshVehicleSprites();
      this.updateCamera();
      this.runAutorunEvents();
      if (new URLSearchParams(globalThis.location?.search || '').get('load') === '1') {
        queueMicrotask(async () => {
          const slots = [...this.savedSlots().keys()];
          if (slots.length > 1) { const chosen = await this.pickSlot(request => this.presentDialogue(request), { forSave: false }); if (chosen) this.loadGame(chosen); }
          else this.loadGame(slots[0] || 1);
        });
      }
    }
    refreshEventSprites() {
      const previous = new Map((this.eventSprites || []).map(entry => [String(entry.event.id), entry]));
      const next = [];
      for (const event of mapEntry?.mwgEvents || []) {
        const old = previous.get(String(event.id));
        if (this.erasedEvents?.has(event.id)) {
          if (old) { for (const copy of old.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } old.sprite.removeFromParent?.(); old.sprite.destroy?.(); }
          continue;
        }
        const page = mwg.Rpg.activePage(event, this.gameState);
        const image = event.routeImage || page?.image;
        const geom = image && eventGeoms.get(image.name);
        const sheet = image && eventSheets.get(image.name);
        if (!image || !geom) {
          if (old) { for (const copy of old.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } old.sprite.removeFromParent?.(); old.sprite.destroy?.(); }
          continue;
        }
        const direction = event.facing ? ({ down: 2, left: 4, right: 6, up: 8 }[event.facing] || image.direction) : image.direction;
        const key = `${image.name}|${image.index}|${direction}|${image.pattern}`;
        if (old?.visualKey === key) {
          next.push(old);
          continue;
        }
        if (old) { for (const copy of old.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } old.sprite.removeFromParent?.(); old.sprite.destroy?.(); }
        // A referenced sheet can be absent from the project archive (stale
        // authoring reference). Keep a loud, visible stand-in so the event
        // stays findable and interactable — triggers are position-based —
        // instead of silently vanishing.
        const sprite = sheet
          ? new mwg.TintedSprite({ texture: sheet.get(safeCharacterCell(sheet, characterCellIndex(geom, image.index, direction, image.pattern), image.name)) })
          : new mwg.TintedSprite({ texture: mwg.Resources.texture(fallbackSheetUrl) });
        if (!sheet) {
          console.warn(`MWGP character sheet '${image.name}' is missing; using a placeholder sprite`);
          sprite.tint = 0xff4fd8;
        }
        const size = characterPixelSize(geom, tileSize);
        sprite.width = size.w; sprite.height = size.h; sprite.alpha = this.eventAlpha.get(String(event.id)) ?? 1; sprite.zIndex = characterDepth(event.y) + this.eventLayerOffset(event);
        this.world.addChild(sprite);
        next.push({ event, sprite, visualKey: key, ...size });
      }
      this.eventSprites = next;
      this.updateCamera();
    }
    vehicleAt(x, y) {
      for (const [name, vehicle] of Object.entries(this.rpgExtra?.vehicles || {})) if (vehicle && Number(vehicle.mapId) === Number(mapEntry.id) && Number(vehicle.x) === Number(x) && Number(vehicle.y) === Number(y)) return name;
      return null;
    }
    syncActiveVehicle() {
      if (!this.activeVehicle) return;
      const vehicle = this.rpgExtra?.vehicles?.[this.activeVehicle];
      if (!vehicle) return;
      vehicle.mapId = Number(mapEntry.id); vehicle.x = Number(position.x); vehicle.y = Number(position.y);
      this.refreshVehicleSprites();
    }
    // MV, MZ, 2000 and 2003 vehicles follow the tileset's rules (2000/2003 through the terrain table the converter folds into the same bits): a boat sails where the tileset's boat bit is clear, a ship likewise, an
    // airship flies anywhere and lands only on a fully passable tile with the landing bit clear. Other engines' tile flags carry
    // no such bits, so their vehicles still ignore passability.
    usesVehiclePassability() { return /rpg-maker-(m[vz]|200[03])/.test(String(project.source?.engine || '')); }
    tileIdsAt(x, y) { return Array.from({ length: 4 }, (_, index) => this.tileIdAt(x, y, 3 - index)); }
    vehicleCanEnter(x, y) {
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      if (this.activeVehicle === 'airship') return true;
      return passageAllowsStep(this.tileIdsAt(x, y), tilesetFlags, this.activeVehicle === 'boat' ? VEHICLE_BOAT_BIT : VEHICLE_SHIP_BIT) && this.eventAllowsStep(x, y);
    }
    // Whether the active vehicle can be left where it is (Game_Vehicle.isLandOk).
    vehicleLandOk() {
      const { x, y } = position;
      if (this.activeVehicle === 'airship') return passageAllowsStep(this.tileIdsAt(x, y), tilesetFlags, VEHICLE_AIRSHIP_BIT) && passageAllowsStep(this.tileIdsAt(x, y), tilesetFlags, 0x0f);
      const [dx, dy] = DIRECTION_STEPS[this.facing] || [0, 1];
      const vehicle = this.activeVehicle;
      this.activeVehicle = null;
      const ok = this.canStep(x + dx, y + dy, dx, dy);
      this.activeVehicle = vehicle;
      return ok;
    }
    tryVehicleAction() {
      if (this.activeVehicle) {
        if (this.usesVehiclePassability() && !this.vehicleLandOk()) return true;
        const walkOff = this.usesVehiclePassability() && this.activeVehicle !== 'airship' ? DIRECTION_STEPS[this.facing] : null;
        if (this.vehicleMusic) { this.vehicleMusic = false; this.resumeBgm(); }   // Game_System.replayWalkingBgm
        this.activeVehicle = null; this.rpgExtra.activeVehicle = null;
        if (walkOff) this.stepPlayer(walkOff[0], walkOff[1], this.facing);
        this.routeThrough.delete("player");
        this.player.alpha = 1;
        this.refreshVehicleSprites();
        return true;
      }
      const [x, y] = this.targetCell();
      const name = this.vehicleAt(x, y);
      if (!name) return false;
      this.activeVehicle = name; this.rpgExtra.activeVehicle = name;
      if (!this.usesVehiclePassability()) this.routeThrough.set("player", true);
      else { const [dx, dy] = DIRECTION_STEPS[this.facing]; this.stepPlayer(dx, dy, this.facing); }   // boarding moves onto the vehicle's cell
      const track = project.audio?.system?.vehicles?.[name];   // Game_Vehicle.getOn: save the walking music, play the vehicle's
      if (track?.name) { this.saveBgm(); this.playBgm(track); this.vehicleMusic = true; }
      this.player.alpha = 0.45;
      return true;
    }
    refreshVehicleSprites() {
      for (const entry of this.vehicleSprites || []) { for (const copy of entry.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } entry.sprite.removeFromParent?.(); entry.sprite.destroy?.(); }
      this.vehicleSprites = [];
      const colors = { boat: 0x4aa3df, ship: 0xd99b43, airship: 0xc45bd6 };
      for (const [vehicleIndex, name] of ['boat', 'ship', 'airship'].entries()) {
        const vehicle = this.rpgExtra?.vehicles?.[name];
        if (!vehicle || Number(vehicle.mapId) !== Number(mapEntry.id) || !Number.isFinite(Number(vehicle.x)) || !Number.isFinite(Number(vehicle.y))) continue;
        const image = this.rpgExtra.system?.[`vehicleImage:${vehicleIndex}`];
        const geom = image?.name ? eventGeoms.get(image.name) : null;
        const sheet = image?.name ? eventSheets.get(image.name) : null;
        const texture = geom && sheet ? sheet.get(safeCharacterCell(sheet, characterCellIndex(geom, image.index, 2, 1), image.name)) : mwg.Resources.texture(fallbackSheetUrl);
        const size = geom ? characterPixelSize(geom, tileSize) : { w: tileSize, h: tileSize, shift: 0 };
        const sprite = new mwg.TintedSprite({ texture });
        sprite.width = size.w; sprite.height = size.h; sprite.tint = geom && sheet ? 0xffffff : colors[name]; sprite.alpha = 0.9;
        this.world.addChild(sprite);
        this.vehicleSprites.push({ name, vehicle, sprite, size });
      }
      this.updateCamera();
    }
    setVehicleLocation(spec, state) {
      const name = ['boat', 'ship', 'airship'][Number(spec?.vehicle)];
      if (!name) return;
      const read = value => Number(state?.game?.variable?.(String(value)) ?? 0);
      const mapId = spec.mapId !== undefined ? Number(spec.mapId) : read(spec.mapVar);
      const x = spec.x !== undefined ? Number(spec.x) : read(spec.xVar);
      const y = spec.y !== undefined ? Number(spec.y) : read(spec.yVar);
      if (!Number.isInteger(mapId) || !Number.isInteger(x) || !Number.isInteger(y)) { console.warn("MWGP vehicle location is invalid; ignoring it", spec); return; }
      this.rpgExtra.vehicles = { ...(this.rpgExtra.vehicles || {}), [name]: { ...(this.rpgExtra.vehicles?.[name] || {}), mapId, x, y } };
      this.refreshVehicleSprites();
    }
    restoreRuntimeState(state) {
      this.mapRuntime = state?.mapRuntime && typeof state.mapRuntime === 'object' ? state.mapRuntime : {};
      const current = this.mapRuntime[String(mapEntry.id)] || {};
      for (const saved of current.events || []) {
        const event = (mapEntry.mwgEvents || []).find(candidate => String(candidate.id) === String(saved.id));
        if (!event) continue;
        if (Number.isFinite(saved.x)) event.x = saved.x;
        if (Number.isFinite(saved.y)) event.y = saved.y;
        if (saved.facing) event.facing = saved.facing;
        if (saved.routeImage) event.routeImage = saved.routeImage;
        if (saved.erased) this.erasedEvents.add(event.id);
      }
      this.eventAlpha = new Map((current.alpha || []).map(entry => [String(entry[0]), Number(entry[1])]).filter(entry => Number.isFinite(entry[1])));
      this.routeThrough = new Map(Object.entries(state?.routeThrough || {}).map(([target, value]) => [target, value === true]));
      this.playerRouteImage = state?.playerRouteImage && typeof state.playerRouteImage === 'object' ? state.playerRouteImage : null;
    }
    captureRuntimeState() {
      const events = (mapEntry.mwgEvents || []).map(event => ({
        id: String(event.id), x: Number(event.x), y: Number(event.y),
        ...(event.facing ? { facing: event.facing } : {}),
        ...(event.routeImage ? { routeImage: event.routeImage } : {}),
        ...(this.erasedEvents.has(event.id) ? { erased: true } : {})
      }));
      const alpha = [...this.eventAlpha.entries()];
      this.mapRuntime[String(mapEntry.id)] = { events, alpha };
      return this.mapRuntime;
    }
    runtimeState(extra = {}) {
      return {
        audio: this.audio?.snapshot(),
        ...extra,
        mapRuntime: this.captureRuntimeState(),
        routeThrough: Object.fromEntries(this.routeThrough),
        ...(this.playerRouteImage ? { playerRouteImage: this.playerRouteImage } : {})
      };
    }
    update(dt) {
      this.rpgExtra.frameCount = Number(this.rpgExtra.frameCount || 0) + 1;
      this.windows.update(dt);
      this.tickTimer(dt);
      this.updateScreenZoom(dt);
      this.screenEffects?.update(dt);
      this.weatherLayer?.update(dt);
      this.updateMapName(dt);
      // AnimatedSprite deliberately does not advance itself: MWG expects the
      // owning scene (or a SpriteGroup) to provide the frame delta. Without
      // this call the player keeps the texture selected at construction time,
      // even though GridMover changes the walk/idle animation name correctly.
      // The fallback (no character sheet) is a static TintedSprite with nothing to animate.
      this.player?.update?.(dt);
      this.updatePictures(dt);
      this.updateParallax(dt);
      this.updateFogTone(dt);
      this.updateOverlayAnims(dt);
      this.updateBattleFx(dt);
      this.updateBattlePoses(dt);
      this.updateCameraPan(dt);
      this.updateVehicleAltitude(dt);
      this.updateRoutes(dt);
      this.updateSelfMovement(dt);
      this.updateEventAnimation(dt);
      this.updateSpriteFlashes(dt);
      this.updatePreload(dt);
      if (nativeAutotilesReady) {
        this.autotileElapsed += dt;
        if (this.autotileElapsed >= 0.5) {
          this.autotileElapsed %= 0.5;
          this.autotileFrame++;
          for (let index = 0; index < 4; index++) {
            this.tileMap.setAutotileFrame(`rpgm-xp-${index}`, this.autotileFrame);
            this.aboveMap.setAutotileFrame(`rpgm-xp-above-${index}`, this.autotileFrame);
          }
        }
      }
      // A map switch is being built: this scene is done, so it takes no more input or events.
      if (this.transferring) return;
      // A scene of the game's own is running (its main loop owns input now):
      // the map keeps drawing above, but takes no input or events.
      if (this.gameScene) return;
      if (this.dialogue || this.encounterBusy) { this.clearPointer(); return; }
      if (this.confirmLock) {
        // A browser/embedded keyboard can lose the matching keyup while a
        // dialogue is being removed.  Do not leave the whole map frozen in
        // that case: the short grace period still prevents the closing
        // confirm from retriggering the event, then expires on its own.
        if (!mwg.Input.isDown('confirm') || performance.now() >= this.confirmLockUntil) this.confirmLock = false;
        else return;
      }
      this.parallelTimer -= dt;
      if (this.parallelTimer <= 0 && !this.eventRunning) { this.runParallelEvents(); this.parallelTimer = 0.25; }
      // Engine Game_System#playtime counts seconds while the map runs (menu and
      // dialogue block this update, matching Scene_Map gating in the engine).
      this.rpgExtra.playtime = (this.rpgExtra.playtime || 0) + dt;
      this.mover.update(dt);
      this.updateFollowers(dt);
      // Advance the repeat timer during a step. Freezing it until the mover is
      // idle creates a visible pause between consecutive held-key steps.
      this.cooldown -= dt;
      this.renderPosition = { x: this.player.x / tileSize, y: this.player.y / tileSize };
      this.updateCamera();
      if (this.pendingStep && !this.mover.isMoving) { const [x, y] = wrapCell(...this.pendingStep); if (x !== this.mover.x || y !== this.mover.y) { this.mover.x = x; this.mover.y = y; } position.x = x; position.y = y; this.pendingStep = null; this.rpgExtra.steps = (this.rpgExtra.steps || 0) + 1; this.syncActiveVehicle(); this.applyFloorDamage(x, y); this.faceUpOnLadder(x, y); if (!this.runEventAt(x, y, 'touch')) this.countEncounterStep(x, y); }
      if (!this.mover.isMoving) this.maybeStartEncounter();
      if (this.mover.isMoving) return;
      if (this.cooldown <= 0 && !this.gathering) {
        this.mover.speed = moveSpeedFor(PLAYER_MOVE_SPEED * (this.playerRouteSpeed ? 2 ** (this.playerRouteSpeed - 4) : 1), this.dashRule());
        const direction = mwg.Input.isDown('up') ? [0, -1, 'up'] : mwg.Input.isDown('down') ? [0, 1, 'down'] : mwg.Input.isDown('left') ? [-1, 0, 'left'] : mwg.Input.isDown('right') ? [1, 0, 'right'] : null;
        if (direction) {
          this.clearPointer();
          const [dx, dy, facing] = direction;
          this.stepPlayer(dx, dy, facing);
        } else if (this.pointerRoute?.length) {
          const [nextX, nextY] = this.pointerRoute.shift();
          const dx = nextX - this.mover.x, dy = nextY - this.mover.y;
          if (!this.stepPlayer(dx, dy, facingOf(dx, dy))) this.clearPointer();
        } else if (this.pointerAction) {
          this.finishPointerAction();
        }
        if (mwg.Input.justPressed('confirm')) {
          if (!this.tryVehicleAction()) this.triggerAction();
        }
        if (mwg.Input.justPressed('padMenu') && this.menuAllowed()) this.openMenu();
      }
    }
    // A game that gives its player a graphic at run time (`$game_player.character_name = "walk"`, often a sheet it composed and wrote
    // itself): the player is redrawn from that XP charset (4 columns x 4 rows). MV/MZ take theirs from the manifest.
    setPlayerCharacter(name) {
      this.playerCharacterName = name;
      globalThis.__mwgpPlayerCharacter = name;   // the next map's scene starts with it
      if (!isXp || !name || !this.player) return;
      const written = this.rgss?.imageCanvas?.(`Graphics/Characters/${name}`);
      const url = written || !project.assets?.characters ? null : characterAssetUrl(name);
      const apply = (texture, width, height) => {
        const fw = Math.floor(width / 4), fh = Math.floor(height / 4);
        if (!(fw > 0 && fh > 0) || !this.player?.parent) return;
        const sheet = mwg.SpriteSheet.fromTexture(texture, fw, fh);
        const sprite = new mwg.AnimatedSprite({ texture: sheet.get(1) });
        addXpCharacterAnimations(sprite, sheet);
        this.playerSize = characterPixelSize({ format: 'xp', big: false, object: false, fw, fh }, tileSize);
        sprite.width = this.playerSize.w; sprite.height = this.playerSize.h; sprite.tint = 0xffffff;
        const previous = this.player;
        sprite.zIndex = previous.zIndex;
        previous.parent.addChild(sprite);
        previous.parent.removeChild(previous);
        previous.destroy?.();
        this.player = sprite;
        // The mover drives the sprite it was built with, so it is rebuilt around the new one at the same spot.
        if (this.mover) this.mover = new mwg.Rpg.GridMover(sprite, this.mover.x, this.mover.y, { tileWidth: tileSize, tileHeight: tileSize, speed: PLAYER_MOVE_SPEED, walkAnimation: direction => `walk-${direction}`, idleAnimation: direction => `idle-${direction}` });
        this.updateCamera();
      };
      if (written) apply(mwg.Texture2D.from(written), written.width, written.height);
      else if (url) loadResource(url).then(() => { const texture = mwg.Resources.texture(url); apply(texture, texture.width, texture.height); }, error => console.warn(`MWGP player graphic "${name}" could not be loaded`, error));
    }
    // Game_Vehicle.updateAirshipAltitude: the airship rises while it is being driven (up to one tile)
    // and lowers back down when parked; the lift is applied to its sprite in updateCamera.
    updateVehicleAltitude(dt) {
      const target = this.activeVehicle === 'airship' ? 48 : 0;
      const step = 120 * dt;   // engine: 2 per frame at 60 fps
      this.airshipAltitude ??= 0;
      if (this.airshipAltitude < target) this.airshipAltitude = Math.min(target, this.airshipAltitude + step);
      else if (this.airshipAltitude > target) this.airshipAltitude = Math.max(target, this.airshipAltitude - step);
    }
    updateCamera() {
      // Screen shake has no mwg primitive, so it is a plain jitter on the
      // camera offset for the effect's duration: MV's power is honored, its
      // speed only roughly (one new offset per frame), not a shared implementation.
      let shakeX = 0, shakeY = 0;
      if (this.shake && Date.now() < this.shake.until) {
        const shakeFreq = (this.shake.speed || 5) * 4;
        shakeX = Math.sin((Date.now() / 1000) * shakeFreq * Math.PI) * this.shake.power;
        shakeY = (Math.random() * 2 - 1) * this.shake.power * 0.5;
      } else this.shake = null;
      // Pictures are screen-fixed in MV and ignore the pan; the world layers
      // (tiles, player, events) all move together under it.
      const panX = this.cameraPan.x + shakeX, panY = this.cameraPan.y + shakeY;
      // mwg sprites anchor at (0,0) (see TileMap's cellOrigin: top-left of the
      // cell), so the player sits exactly on its tile like event sprites do —
      // no half-tile or full-tile offset.
      const scale = tileSize; const x = this.mover?.isMoving ? this.renderPosition.x : (this.mover?.x ?? position.x), y = this.mover?.isMoving ? this.renderPosition.y : (this.mover?.y ?? position.y);
      if (this.camera) {
        this.tileMap.x = 0;
        this.tileMap.y = 0;
        // A locked camera (Pan Screen > Lock) stays on the point it was frozen at instead of following the hero.
        this.camera.snapTo((this.cameraLock ? this.cameraLock.x : (x + 0.5) * scale) - panX + (this.zoomShift?.x || 0), (this.cameraLock ? this.cameraLock.y : (y + 0.5) * scale) - panY + (this.zoomShift?.y || 0));
      } else {
        this.tileMap.x = game.width / 2 - x * scale - scale / 2 + panX;
        this.tileMap.y = game.height / 2 - y * scale - scale / 2 + panY;
      }
      // this.renderPosition reads the mover's map-space sprite pos (tile
      // top-left units), so fractional movement positions anchor correctly here.
      this.player.x = x * scale + (scale - this.playerSize.w) / 2 + this.tileMap.x; this.player.y = y * scale + scale - this.playerSize.h - this.playerSize.shift + this.tileMap.y; this.player.zIndex = characterDepth(y, 1);
      // MV/MZ map looping: each sprite is drawn at the wrapped copy nearest the player, so an event,
      // follower or vehicle at the far edge shows where the camera is looking.
      const wrapPoint = (sx, sy) => {
        let wx = sx, wy = sy;
        if (loopX) { if (wx - x > map.width / 2) wx -= map.width; else if (x - wx > map.width / 2) wx += map.width; }
        if (loopY) { if (wy - y > map.height / 2) wy -= map.height; else if (y - wy > map.height / 2) wy += map.height; }
        return [wx, wy];
      };
      const updateWrapCopies = (item, width, height, zIndex) => {
        const offsets = [];
        for (const ox of (loopX ? [-map.width * scale, 0, map.width * scale] : [0]))
          for (const oy of (loopY ? [-map.height * scale, 0, map.height * scale] : [0]))
            if (ox || oy) offsets.push([ox, oy]);
        item.wrapCopies ||= [];
        while (item.wrapCopies.length < offsets.length) {
          const copy = new mwg.TintedSprite({ texture: item.sprite.texture });
          copy.width = width; copy.height = height;
          this.world.addChild(copy);
          item.wrapCopies.push(copy);
        }
        item.wrapCopies.forEach((copy, index) => {
          const offset = offsets[index];
          if (!offset) { copy.visible = false; return; }
          copy.texture = item.sprite.texture;
          copy.tint = item.sprite.tint; copy.alpha = item.sprite.alpha; copy.visible = item.sprite.visible !== false;
          copy.width = width; copy.height = height;
          copy.x = item.sprite.x + offset[0]; copy.y = item.sprite.y + offset[1];
          // characterDepth is 1,000 units per map-space row; vertical loop copies
          // must sort at the depth of the repeated row, not the source row.
          copy.zIndex = zIndex + (offset[1] / scale) * 1000;
          copy.visible = item.sprite.visible !== false && copy.x < game.width && copy.x + width > 0 && copy.y < game.height && copy.y + height > 0;
        });
      };
      for (const item of this.eventSprites || []) { const [ex, ey] = wrapPoint(item.event.x, item.event.y); item.sprite.x = ex * scale + (scale - item.w) / 2 + this.tileMap.x; item.sprite.y = ey * scale + scale - item.h - item.shift + this.tileMap.y; item.sprite.zIndex = characterDepth(ey) + this.eventLayerOffset(item.event); updateWrapCopies(item, item.w, item.h, item.sprite.zIndex); }
      for (const follower of this.followers || []) {
        const fx = follower.renderX ?? follower.mover.x, fy = follower.renderY ?? follower.mover.y;
        const [fxw, fyw] = wrapPoint(fx, fy);
        follower.sprite.x = fxw * scale + (scale - follower.size.w) / 2 + this.tileMap.x;
        follower.sprite.y = fyw * scale + scale - follower.size.h - follower.size.shift + this.tileMap.y;
        follower.sprite.zIndex = characterDepth(fyw, 0.5 - 0.1 * follower.memberIndex);
        updateWrapCopies(follower, follower.size.w, follower.size.h, follower.sprite.zIndex);
      }
      const airshipLift = (this.airshipAltitude ?? 0) / 48 * scale;
      for (const item of this.vehicleSprites || []) { const [vx, vy] = wrapPoint(Number(item.vehicle.x), Number(item.vehicle.y)); item.sprite.x = vx * scale + (scale - item.size.w) / 2 + this.tileMap.x; item.sprite.y = vy * scale + scale - item.size.h - item.size.shift + this.tileMap.y - (item.name === 'airship' ? airshipLift : 0); item.sprite.zIndex = characterDepth(vy); updateWrapCopies(item, item.size.w, item.size.h, item.sprite.zIndex); }
    }
    // Game_Screen zoom run by the game's own engine (see rgss.screenZoom): the camera zooms about the screen point the game
    // named, by keeping the world point under it fixed. Pictures, windows and effects stay screen-fixed, as in the engine.
    updateScreenZoom(dt) {
      if (this.camera && this.maniacZoom) { this.stepManiacZoom(dt); return; }
      if (!this.camera || !this.rgss?.screenZoom) return;
      const zoom = this.rgss.screenZoom(dt);
      const scale = zoom ? zoom.scale : 1;
      const previous = this.zoomApplied ?? { scale: 1, x: 0, y: 0 };
      if (scale === previous.scale && (!zoom || (zoom.x === previous.x && zoom.y === previous.y))) return;
      this.zoomApplied = zoom || { scale: 1, x: 0, y: 0 };
      this.camera.zoom = scale;
      this.zoomShift = zoom ? { x: (zoom.x - game.width / 2) * (1 - 1 / scale), y: (zoom.y - game.height / 2) * (1 - 1 / scale) } : { x: 0, y: 0 };
      this.updateCamera();
    }
    // Maniac Zoom (3032), after EasyRPG's pull request 3499: the world zooms to `rate` % over `duration` frames, the screen point
    // (x, y) of the command ending up at the centre; each frame closes 1/(frames left + 1) of the remaining gap, so it lands exactly on
    // the target. Layers 1 to 6 and 10 or more zoom the map (tiles, events, the hero); pictures, animations and windows (7 to 9) cannot be
    // zoomed apart from it here and are left alone. Rate under 0 means 100; layer 0 or below switches the zoom off (rate 100).
    maniacZoomCommand(state, spec) {
      const read = operand => Math.trunc(Number(operand.variable !== undefined ? state.game.variable(operand.variable) : operand.value) || 0);
      let [rate, layer] = [read(spec.rate), read(spec.layer)];
      const [x, y, duration] = [read(spec.x), read(spec.y), read(spec.duration)];
      if (rate < 0) rate = 100;
      if (layer <= 0) { layer = 0; rate = 100; }
      if (layer >= 7 && layer <= 9) { console.warn(`MWGP Maniac Zoom: layer ${layer} (pictures, animations or windows) is not zoomed by this player; skipping`); return Promise.resolve(); }
      const previous = this.maniacZoom;
      const sx = game.width / 320, sy = game.height / 240;   // the command's coordinates are those of RPG Maker 2003's 320x240 screen
      this.maniacZoom = { current: previous ? previous.current : 1, target: rate / 100, x: x * sx, y: y * sy, left: Math.max(0, duration), progress: previous ? previous.progress : 0 };
      if (duration <= 0) this.stepManiacZoom(1 / 60, true);
      return spec.wait && duration > 0 ? new Promise(resolve => setTimeout(resolve, duration / 60 * 1000)) : Promise.resolve();
    }
    stepManiacZoom(dt, immediate = false) {
      const zoom = this.maniacZoom;
      let frames = immediate ? 1 : Math.max(1, Math.round(dt * 60));
      for (; frames > 0; frames--) {
        if (zoom.left > 0 || immediate) {
          const gap = zoom.target - zoom.current;
          if (immediate) { zoom.current = zoom.target; zoom.left = 0; } else { zoom.left--; zoom.current += gap / (zoom.left + 1); }
        } else zoom.current = zoom.target;
      }
      this.camera.zoom = zoom.current;
      const span = zoom.target - 1;
      zoom.progress = Math.abs(span) < 1e-6 ? 1 : Math.max(0, Math.min(1, (zoom.current - 1) / span));
      this.zoomShift = { x: (zoom.x - game.width / 2) * zoom.progress, y: (zoom.y - game.height / 2) * zoom.progress };
      this.updateCamera();
      if (Math.abs(zoom.target - 1) < 1e-6 && Math.abs(zoom.current - 1) < 1e-6 && zoom.left <= 0) { this.maniacZoom = null; this.zoomShift = { x: 0, y: 0 }; }
    }
    updateCameraPan(dt) {
      const tween = this.panTween;
      if (!tween) return;
      tween.elapsed += dt;
      const t = tween.duration > 0 ? Math.min(1, tween.elapsed / tween.duration) : 1;
      this.cameraPan.x = tween.from.x + (tween.to.x - tween.from.x) * t;
      this.cameraPan.y = tween.from.y + (tween.to.y - tween.from.y) * t;
      if (t >= 1) { this.panTween = null; tween.resolve?.(); }
    }
    resize(width, height) { this.weatherLayer?.resize(width, height); this.camera?.setViewport(width, height); this.windows.setViewport(width, height); this.screenEffects?.setViewport(width, height); this.updateCamera(); }
    // Game_Followers: the party's second to fourth members walk behind the leader. Each follower takes the cell its
    // predecessor vacated on the same step, so the line follows the leader cell by cell (followerStep, map-rules.js).
    buildFollowers(world) {
      const previousPositions = new Map((this.followers || []).map(follower => [Number(follower.actorId), {
        x: follower.mover.x, y: follower.mover.y,
      }]));
      for (const follower of this.followers || []) { for (const copy of follower.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } follower.sprite.removeFromParent?.(); follower.sprite.destroy?.(); }
      this.followers = [];
      const party = this.rpgExtra.party || [];
      for (let memberIndex = 1; memberIndex < Math.min(party.length, this.maxBattleMembers()); memberIndex++) {
        const actorId = Number(party[memberIndex]);
        const record = this.actorRecord(actorId);
        const actor = project.database?.actors?.[actorId] || {};
        const name = String(record.characterName ?? actor.characterName ?? '');
        const index = Number(record.characterIndex ?? actor.characterIndex ?? 0);
        const geom = eventGeoms.get(name), sheet = eventSheets.get(name);
        const hasGraphic = Boolean(name && geom && sheet);
        const sprite = sheet ? new mwg.AnimatedSprite({ texture: sheet.get(characterCellIndex(geom, index, 2, 1)) }) : new mwg.TintedSprite({ texture: mwg.Resources.texture(fallbackSheetUrl) });
        if (sheet) (isXp ? addXpCharacterAnimations : addCharacterAnimations)(sprite, sheet, index, geom.big);
        const size = geom ? characterPixelSize(geom, tileSize) : { w: tileSize, h: tileSize, shift: 0 };
        sprite.width = size.w; sprite.height = size.h; sprite.tint = 0xffffff;
        const at = previousPositions.get(actorId) || position;
        const mover = new mwg.Rpg.GridMover(sprite, at.x, at.y, { tileWidth: tileSize, tileHeight: tileSize, speed: PLAYER_MOVE_SPEED, walkAnimation: direction => `walk-${direction}`, idleAnimation: direction => `idle-${direction}` });
        world.addChild(sprite);
        this.followers.push({ actorId, memberIndex, hasGraphic, sprite, mover, size });
      }
    }
    // Game_Followers.visible: switched by command 216 (the system flag is true when they show).
    followersShown() { return this.rpgExtra.system?.followers !== false; }
    // The cells before a step: the leader's, then each follower's. A follower moves to the cell in front of it in this list.
    followerTrail() {
      return [{ x: this.mover.x, y: this.mover.y }, ...(this.followers || []).map(follower => ({ x: follower.mover.x, y: follower.mover.y }))];
    }
    moveFollowers(trail) {
      this.followers.forEach((follower, index) => {
        const step = followerStep({ x: follower.mover.x, y: follower.mover.y }, trail[index], { width: map.width, height: map.height, loopX, loopY });
        if (step) follower.mover.moveBy(step.dx, step.dy);
      });
    }
    updateFollowers(dt) {
      const shown = this.followersShown();
      for (const follower of this.followers || []) {
        follower.mover.speed = this.mover.speed;
        follower.mover.update(dt);
        if (!follower.mover.isMoving) {
          [follower.mover.x, follower.mover.y] = wrapCell(follower.mover.x, follower.mover.y);
        }
        // The mover writes each follower's map-space pixel position; updateCamera places it on screen.
        follower.renderX = follower.sprite.x / tileSize; follower.renderY = follower.sprite.y / tileSize;
        follower.sprite.visible = shown && follower.hasGraphic;
      }
      if (this.gathering) this.stepGather();
    }
    // Command 217 (Gather Followers): the event waits while the followers walk to the leader's cell; the player is held.
    gatherFollowers() {
      if (!this.followers?.length) return Promise.resolve();
      return new Promise(resolve => { this.gathering = resolve; });
    }
    stepGather() {
      let gathered = true;
      this.followers.forEach((follower, index) => {
        if (follower.mover.isMoving) { gathered = false; return; }
        const target = index === 0 ? { x: this.mover.x, y: this.mover.y } : { x: this.followers[index - 1].mover.x, y: this.followers[index - 1].mover.y };
        const step = followerStep({ x: follower.mover.x, y: follower.mover.y }, target, { width: map.width, height: map.height, loopX, loopY });
        if (step) { follower.mover.moveBy(step.dx, step.dy); gathered = false; }
      });
      if (!gathered) return;
      const done = this.gathering;
      this.gathering = null;
      done();
    }
    // One step of the player in a direction: the keyboard and a clicked route both take it.
    // Returns whether the player moved.
    stepPlayer(dx, dy, facing) {
      this.facing = facing;
      const x = this.mover.x + dx, y = this.mover.y + dy;
      const trail = this.followerTrail();
      const moved = this.canStep(x, y, dx, dy) && this.mover.moveBy(dx, dy);
      if (moved) this.moveFollowers(trail);
      // MV checks player-touch events at the attempted front cell even
      // when the event itself has priority 1 and therefore blocks entry.
      // Doors/stairs in XP projects commonly use exactly that shape.
      if (!moved && this.runEventAt(...wrapCell(x, y), 'touch')) { this.cooldown = 0.12; }
      else if (moved) { this.pendingStep = [x, y]; this.cooldown = 0; }
      else { this.mover.turnTo(dx, dy); this.cooldown = 0.12; }
      return moved;
    }
    // A click on the map: the screen point becomes a cell, and the player walks the shortest route there.
    pointerDown(event) {
      if (event.button !== 0 || this.dialogue || this.transferring || this.confirmLock) return;
      const rect = canvas.getBoundingClientRect();
      const screenX = (event.clientX - rect.left) * (game.width / rect.width);
      const screenY = (event.clientY - rect.top) * (game.height / rect.height);
      const world = this.camera?.world || this.stage;
      const scale = world.scale?.x || 1;
      const cellX = Math.floor((screenX - world.x) / scale / tileSize);
      const cellY = Math.floor((screenY - world.y) / scale / tileSize);
      const route = this.routeToCell(cellX, cellY);
      this.pointerRoute = route;
      this.pointerAction = route ? { x: cellX, y: cellY } : null;
    }
    // The route a click follows. A cell blocked by an event or a wall is reached from its nearest reachable neighbour,
    // so the player stands next to it and acts on it on arrival (MV's touch movement does the same).
    routeToCell(cellX, cellY) {
      // A click on the wrapped edge names a cell outside the map; on a looping axis that is the
      // far-side copy of the cell (MV wraps the click through roundX/roundY).
      [cellX, cellY] = wrapCell(cellX, cellY);
      const fromX = this.mover.x, fromY = this.mover.y;
      if (cellX === fromX && cellY === fromY) return [];
      const direct = this.findRoute(fromX, fromY, cellX, cellY);
      if (direct) return direct;
      let best = null;
      for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
        const nextX = cellX + dx, nextY = cellY + dy;
        const route = nextX === fromX && nextY === fromY ? [] : this.findRoute(fromX, fromY, nextX, nextY);
        if (route && (!best || route.length < best.length)) best = route;
      }
      return best;
    }
    // Stock Game_Player.triggerTouchAction: an action event on the clicked cell runs once the player is there, or
    // from the adjacent cell the player turns to face.
    finishPointerAction() {
      const { x, y } = this.pointerAction;
      this.pointerAction = null;
      let dx = x - this.mover.x, dy = y - this.mover.y;
      // Map looping: an event at the far edge is adjacent across the seam.
      if (loopX) { if (dx > map.width / 2) dx -= map.width; else if (dx < -map.width / 2) dx += map.width; }
      if (loopY) { if (dy > map.height / 2) dy -= map.height; else if (dy < -map.height / 2) dy += map.height; }
      if (Math.abs(dx) + Math.abs(dy) === 1) { this.facing = facingOf(dx, dy); this.mover.turnTo(dx, dy); }
      this.runEventAt(x, y, 'action');
    }
    clearPointer() { this.pointerRoute = null; this.pointerAction = null; }
    // Whether the dash applies to this step (Game_Player.updateDashing): a click destination dashes as well.
    dashRule() {
      return isDashing({
        allowed: !this.activeVehicle && !mapEntry?.data?.disableDashing && !this.encounterBusy,
        shiftHeld: mwg.Input.isDown('dash'),
        alwaysDash: this.playerOptions().alwaysDash === true,
        destination: Boolean(this.pointerRoute?.length || this.pointerAction),
      });
    }
    // Opening the menu: the same conditions for the Escape/X key and the gamepad's menu button.
    menuAllowed() {
      return !this.dialogue && !this.eventRunning && !this.menuOpen && this.rpgExtra?.system?.menuAccess !== false && !this.mover?.isMoving;
    }
    // Shortest route over the cells the player can enter, with the same rules as the keyboard.
    // mwg's `shortestPath` runs the weighted flood and walks the cheapest chain back, so the
    // player only supplies the cells, their neighbours (wrapped at the map seam) and `canStep`.
    // Returns the cells after the start up to the target, or null when there is no route.
    findRoute(fromX, fromY, toX, toY) {
      if (fromX === toX && fromY === toY) return null;
      if (toX < 0 || toY < 0 || toX >= map.width || toY >= map.height) return null;
      if (typeof mwg.shortestPath !== 'function') return null;   // an older library: no click routing
      const path = mwg.shortestPath([fromX, fromY], [toX, toY], {
        key: ([x, y]) => y * map.width + x,
        neighbors: ([x, y]) => [[0, -1], [0, 1], [-1, 0], [1, 0]]
          .map(([dx, dy]) => [...wrapCell(x + dx, y + dy), dx, dy])
          .filter(([nextX, nextY]) => nextX >= 0 && nextY >= 0 && nextX < map.width && nextY < map.height),
        cost: () => 1,
        canEnter: ([nextX, nextY, dx, dy]) => this.canStep(nextX, nextY, dx, dy),
      });
      return path && path.length > 1 ? path.slice(1).map(([x, y]) => [x, y]) : null;
    }
    // Game_Player.makeEncounterCount: re-armed on entering the map, on Change Encounter (136) and before each battle.
    rearmEncounter() {
      this.encounterCount = encounterStepCount(Number(mapEntry?.data?.encounterStep ?? 30), Math.random);
    }
    // Game_Player.updateEncounterCount: a completed step counts down while encounters are on.
    countEncounterStep(x, y) {
      const disabled = this.rpgExtra.system?.encounterAccess === false;
      const engine = this.gameMapRules();
      const state = { x, y, vehicle: this.activeVehicle || 'walk', disabled };
      // A plugin that overrides the rule runs the game's own method; otherwise, or when that fails, the stock rule.
      // The party's encounter abilities (no encounters, half encounters), read from the battle members' traits.
      const abilities = partyAbilities(project.database || {}, this.rpgExtra.actors || {}, (this.rpgExtra.party || []).slice(0, this.maxBattleMembers()));
      const enabled = engine?.canEncounter(state) ?? canEncounter({ disabled, noEncounters: abilities.has(1), inAirship: this.activeVehicle === 'airship' });
      if (!enabled) return;
      const progress = engine?.encounterProgressValue(state) ?? encounterProgress({ bush: this.tileFlagAt(x, y, 0x40, [0, 1, 2, 3]), halfRate: abilities.has(0), inShip: this.activeVehicle === 'ship' });
      this.encounterCount -= progress;
    }
    // The game's own map rules, when a plugin overrides one (map-engine.js); built on first use, null without an engine.
    gameMapRules() {
      if (this.mapRules === undefined) {
        this.mapRules = project.pluginLibrary?.order?.length && this.rgss ? createMapEngine(this.rgss, this.gameState, { mapHooks: project.pluginLibrary.mapHooks, sources: project.pluginLibrary.sources }) : null;
      }
      return this.mapRules;
    }
    // Scene_Map.updateEncounter: once the count is spent and nothing is running, the encounter's troop battles the player.
    maybeStartEncounter() {
      if (this.encounterCount > 0 || this.eventRunning || this.dialogue || this.encounterBusy || !this.hasTroopDatabase()) return;
      const troopId = pickTroop(mapEntry?.data?.encounterList, this.tileIdAt(this.mover.x, this.mover.y, 5), Math.random);
      // No battle to start: the count is re-armed anyway, as the engine does.
      if (!troopId || !project.database?.troops?.[troopId]) { this.rearmEncounter(); return; }
      this.encounterBusy = true;
      this.startBattle({ troopId, canEscape: true, canLose: false, encounter: true })
        .catch(error => console.warn('MWGP random encounter failed', error))
        .finally(() => { this.encounterBusy = false; });
    }
    // The tile id on one layer (layer 5 holds regions), 0 outside the map.
    tileIdAt(x, y, layer) {
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return 0;
      return map.data?.[layer * map.width * map.height + y * map.width + x] || 0;
    }
    // Whether any of the given layers at (x, y) carries the flag bit in the tileset's flags.
    tileFlagAt(x, y, bit, layers) {
      return layers.some(layer => (Number(tilesetFlags[this.tileIdAt(x, y, layer)] ?? 0) & bit) !== 0);
    }
    // Game_Player.triggerAction: the event in front; when none starts and the cell in front is a counter, the one behind it.
    triggerAction() {
      const [x, y] = this.targetCell();
      if (this.runEventAt(x, y, 'action')) return true;
      if (!this.tileFlagAt(x, y, TILE_FLAG_COUNTER, [0, 1, 2, 3])) return false;
      const [dx, dy] = DIRECTION_STEPS[this.facing] || [0, 0];
      const [behindX, behindY] = wrapCell(x + dx, y + dy);
      return this.runEventAt(behindX, behindY, 'action');
    }
    // Game_CharacterBase.increaseSteps: a step that lands on a ladder tile turns the character to face up.
    faceUpOnLadder(x, y) {
      if (!this.tileFlagAt(x, y, TILE_FLAG_LADDER, [0, 1, 2, 3])) return;
      this.facing = 'up';
      if (this.mover) this.mover.facing = 'up';
    }
    // Game_Party.onPlayerWalk / Game_Actor.executeFloorDamage: each step on a damage floor costs every fighting member
    // 10 HP (never the last one unless the database's "floor death" option is on) and flashes the screen red.
    applyFloorDamage(x, y) {
      if (this.activeVehicle || !this.tileFlagAt(x, y, TILE_FLAG_DAMAGE_FLOOR, [0, 1, 2, 3])) return;
      const floorDeath = project.database?.system?.optFloorDeath === true;
      for (const id of (this.rpgExtra.party || []).slice(0, this.maxBattleMembers())) {
        const record = this.actorRecord(id);
        if (!(record.hp > 0)) continue;
        const damage = Math.min(10, floorDeath ? record.hp : Math.max(record.hp - 1, 0));
        record.hp -= damage;
        record.dead = record.hp <= 0;
      }
      this.screenFlash({ color: 0xff0000, peak: 128 / 255, duration: 8 / 60, wait: false });
    }
    targetCell() {
      const [dx, dy] = DIRECTION_STEPS[this.facing] || [0, 0];
      const [x, y] = wrapCell(position.x + dx, position.y + dy);
      return [x, y, 'action'];
    }
    canStep(x, y, dx, dy) {
      [x, y] = wrapCell(x, y);
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      if (this.routeThrough.get('player') === true) return true;
      if (this.activeVehicle && this.usesVehiclePassability()) return this.vehicleCanEnter(x, y);
      return this.tilesAllowStep(x, y, dx, dy) && this.eventAllowsStep(x, y);
    }
    // The map's own passability of entering (x, y) with the step (dx, dy); characters are not looked at.
    tilesAllowStep(x, y, dx, dy) {
      // Resolve the visible layers from top to bottom. Empty cells and star tiles do not participate in collision; the
      // first real tile is authoritative. Treating an empty upper layer as passable used to let the lower wall be walked
      // through, while waiting until the end could reject valid door/stair cells whose upper tile is passable.
      const size = map.width * map.height, bit = directionBit(dx, dy);
      const tileIds = Array.from({ length: 4 }, (_, index) => {
        const layer = 3 - index;
        return map.data?.[layer * size + y * map.width + x] || 0;
      });
      return passageAllowsStep(tileIds, tilesetFlags, bit);
    }
    eventAllowsStep(x, y) {
      const event = mapEntry?.mwgEvents?.find(item => item && item.x === x && item.y === y);
      if (!event) return true;
      const page = mwg.Rpg.activePage(event, this.gameState);
      if (!page) return true;
      if (page.through === true) return true;
      // MV passability: only "Same as characters" (priorityType 1) blocks movement.
      // "Below" (0) and "Above" (2) never block; Through overrides everything.
      // Missing priorityType defaults to 1, preserving old manifests' blocking behaviour.
      return (page.priorityType ?? 1) !== 1;
    }
    runEventAt(x, y, trigger) {
      const event = mapEntry?.mwgEvents?.find(candidate => candidate.x === x && candidate.y === y);
      if (!event || this.erasedEvents.has(event.id)) return false;
      const page = mwg.Rpg.activePage(event, this.gameState);
      // Game_Player.startMapEvent(x, y, [1, 2]): walking into an event starts both its Player Touch and Event Touch pages.
      const matches = page && (page.trigger === trigger || (trigger === 'touch' && page.trigger === 'eventTouch'));
      if (!matches || (!page.commands?.length && !page.story)) return false;
      this.runPage(page, event);
      return true;
    }
    // Game_Event.checkEventTriggerTouch: an Event Touch page starts when its event moves onto the player's cell.
    checkEventTouch(event) {
      if (event.x !== position.x || event.y !== position.y || this.eventRunning || this.dialogue || this.erasedEvents.has(event.id)) return;
      const page = mwg.Rpg.activePage(event, this.gameState);
      if (page?.trigger !== 'eventTouch' || (page.priorityType ?? 1) !== 1 || (!page.commands?.length && !page.story)) return;
      this.runPage(page, event);
    }
    runAutorunEvents() {
      for (const event of mapEntry?.mwgEvents || []) {
        // One corrupt event must never kill the boot scan: warn and continue.
        try {
          if (this.erasedEvents.has(event.id)) continue;
          const page = mwg.Rpg.activePage(event, this.gameState);
          if (page?.trigger === 'autorun' && (page.commands?.length || page.story)) this.runPage(page, event);
        } catch (error) { console.warn('MWGP autorun event failed to start; skipping it', event?.id, error); }
      }
    }
    // MV refreshes the map when an event finishes: an autorun page whose
    // conditions just became true (a door choice setting its switch) starts
    // now, not only at map boot. Skipped while a cross-map transfer unloads
    // the page, where queued runs would die anyway.
    refreshAutorunEvents() {
      if (this.transferring) return;
      this.runAutorunEvents();
    }
    runParallelEvents() {
      // This runs inside the frame loop: one corrupt event must never throw
      // into it and freeze the game. Warn and continue instead.
      for (const event of mapEntry?.mwgEvents || []) {
        try {
          if (this.erasedEvents.has(event.id)) continue;
          const page = mwg.Rpg.activePage(event, this.gameState);
          if (page?.trigger === 'parallel' && (page.commands?.length || page.story)) this.runPage(page, event);
        } catch (error) { console.warn('MWGP parallel event failed to start; skipping it', event?.id, error); }
      }
    }
    runPage(page, event = null) {
      // Pages containing labels run as a story: passages keyed by label name,
      // following { goto } jumps until a passage runs out. GameState is mutated
      // in place, so switches/variables set mid-passage survive the jump.
      this.currentTrigger = page?.trigger;
      if (page.story) {
        const passages = Object.fromEntries(Object.entries(page.story.passages || {}).map(([name, body]) => [name, prepareEventCommands(body, this)]));
        const order = Array.isArray(page.story.order) ? page.story.order : Object.keys(passages);
        this.eventQueue = this.eventQueue.then(() => { this.eventRunning = true; this.currentEvent = event; this.lockEvent(event, page); return this.runStoryLoop(passages, page.story.start || 'main', order); })
          .catch(error => { if (!(error instanceof ExitEventSignal) && !(error instanceof BreakLoopSignal)) console.error('MWGP event failed', error); })
          .finally(() => { this.eventRunning = false; this.currentEvent = null; this.unlockEvent(event); this.refreshEventSprites(); this.refreshAutorunEvents(); });
        return this.eventQueue;
      }
      const commands = prepareEventCommands(page.commands, this);
      // The running event is tracked so Erase Event knows which event to erase;
      // like MV, the erased state lasts until the map reloads.
      this.eventQueue = this.eventQueue.then(() => { this.eventRunning = true; this.currentEvent = event; this.lockEvent(event, page); return this.runBranch(commands); })
        // Exit Event Processing / Break Loop unwind via a thrown sentinel rather than a
        // return value, since EventRunner.run() offers no other way to stop mid-list; that
        // is expected control flow, not a failure, so only a genuine error is logged.
        .catch(error => { if (!(error instanceof ExitEventSignal) && !(error instanceof BreakLoopSignal)) console.error('MWGP event failed', error); })
        .finally(() => { this.eventRunning = false; this.currentEvent = null; this.unlockEvent(event); this.refreshEventSprites(); this.refreshAutorunEvents(); });
      return this.eventQueue;
    }
    // Game_Event.lock / unlock: an event started by Action, Player Touch or Event Touch turns toward the player for the length of
    // its page and goes back to the direction it had (unless its page fixes the direction).
    lockEvent(event, page) {
      if (!event || !['action', 'touch', 'eventTouch'].includes(page?.trigger) || page.movement?.directionFix || event.lockedFacing !== undefined) return;
      const sx = event.x - position.x, sy = event.y - position.y;
      const facing = Math.abs(sx) > Math.abs(sy) ? (sx > 0 ? 'left' : 'right') : sy !== 0 ? (sy > 0 ? 'up' : 'down') : null;
      if (!facing) return;
      event.lockedFacing = event.facing || null;
      event.facing = facing;
      this.refreshEventSprites();
    }
    unlockEvent(event) {
      if (!event || event.lockedFacing === undefined) return;
      event.facing = event.lockedFacing || undefined;
      delete event.lockedFacing;
    }
    async runStoryLoop(passages, start, order = Object.keys(passages)) {
      // A missing passage ends the event with a warning, matching the loud
      // degradation rule: MV would hard-error, silence would be worse.
      let current = start, jumps = 0;
      while (current !== undefined && jumps++ < 1000) {
        // A malformed label cycle must not monopolize the browser thread while
        // the hard jump cap is being approached.
        if (jumps % 32 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        if (!passages[current]) { console.warn(`MWGP story has no passage "${current}"; ending event`); return; }
        try {
          await this.runBranch(passages[current]);
          const next = order.indexOf(current) + 1;
          current = next > 0 && next < order.length ? order[next] : undefined;
        } catch (error) {
          if (error instanceof JumpSignal) current = error.passage;
          else throw error;
        }
      }
      if (jumps >= 1000) console.warn('MWGP story exceeded 1000 jumps without ending; stopping it');
    }
    async runNestedPage(page, event) {
      if (!page) return;
      const previousEvent = this.currentEvent;
      this.currentEvent = event;
      try {
        if (page.story) {
          const passages = Object.fromEntries(Object.entries(page.story.passages || {}).map(([name, body]) => [name, prepareEventCommands(body, this)]));
          const order = Array.isArray(page.story.order) ? page.story.order : Object.keys(passages);
          await this.runStoryLoop(passages, page.story.start || 'main', order);
        } else {
          await this.runBranch(prepareEventCommands(page.commands, this));
        }
      } finally {
        this.currentEvent = previousEvent;
      }
    }
    // MV's convertEscapeCharacters, evaluated at display time so \V[n] sees live
    // variables: \V variable, \N actor name, \P party member name, \G currency
    // unit, \\ literal backslash. \C[n] colors, \I[n] icons, \. \| \^ \! waits,
    // \< \> instant toggles, \{ \} font size, and \$ gold window have no
    // MessageBox equivalent: they strip to their payload (colors/icons) or
    // nothing (timing/layout). The game's own escape chain, when its plugins loaded one, runs
    // first; unknown \PLUGIN[...] codes with no game chain stay literal — MV-faithful and loud,
    // same rule as the converter's missing text keys.
    resolveEscapeCodes(text) {
      if (text == null) return text;
      let resolvedText = String(text);
      // Message-text filters the game's own library declares (`self.inline`
      // hooks, found by the converter) expand game-specific tokens before the
      // MV escape codes below.
      for (const filter of project.rubyLibrary?.textFilters || []) {
        if (!project.rubyLibrary.units?.[filter] || this.disabledTextFilters?.has(filter)) continue;
        const literal = JSON.stringify(resolvedText);
        const inlined = this.rgss.evaluateValue({ source: `${filter}.inline`, js: `return ${filter}.inline(${literal});` }, { game: this.gameState }, this.currentEvent);
        if (typeof inlined === 'string') resolvedText = inlined;
        else (this.disabledTextFilters ||= new Set()).add(filter);
      }
      // The game's own display conversion (a plugin-replaced TextManager chain): codes the converter
      // could only leave literal because the game computes them from live state resolve here, first,
      // through the game's plugin code; the player's own codes then handle whatever it left.
      // MV's own conversion works internally on the ESC character and returns it for the codes the
      // window draw loop strips - put them back as backslashes so the stripper below still sees them.
      const throughGame = this.rgss?.convertDisplayText?.(resolvedText, { game: this.gameState }, this.currentEvent);
      if (throughGame != null) resolvedText = throughGame.replace(/\x1b/g, '\\');
      if (!resolvedText.includes('\\')) return resolvedText;
      const escaped = resolvedText.replace(/\\\\/g, '\0');
      const actorName = id => this.rpgExtra.actors?.[String(id)]?.name ?? project.database?.actors?.[Number(id)]?.name ?? '';
      const resolved = escaped
        .replace(/\\V\[(\d+)\]/gi, (_, id) => String(this.gameState?.variable?.(String(Number(id))) ?? 0))
        .replace(/\\T\[(\d+)\]/gi, (_, id) => String(this.rpgExtra.strings?.[Number(id)] ?? ''))
        .replace(/\\N\[(\d+)\]/gi, (_, id) => actorName(id))
        .replace(/\\PN/gi, () => this.rpgExtra.playerName || actorName((this.rpgExtra.party || [])[0]))
        .replace(/\\P\[(\d+)\]/gi, (_, n) => actorName((this.rpgExtra.party || [])[Number(n) - 1]))
        .replace(/\\G/gi, project.database?.system?.currencyUnit || '')
        .replace(/\\C\[\d+\]/gi, '')
        .replace(/\\I\[\d+\]/gi, '')
        .replace(/\\[.\|^\!<>]/g, '')
        .replace(/\\[{}]/g, '')
        .replace(/\\\$/g, '')
        // RPG Maker consumes an unknown `\X` escape (a plugin code from
        // another project, like Karryn's `\#`) instead of printing it. This
        // runs while `\\` literals are still NUL-protected, so only real
        // unknown codes are dropped.
        .replace(/\\./g, '');
      return resolved.replace(/\0/g, '\\');
    }
    messageAnchor() {
      return ['top', 'center', 'bottom'][Number(this.messageOptions?.position)] || 'bottom';
    }
    setMessageOptions(options) {
      this.messageOptions = {
        position: Math.max(0, Math.min(2, Number(options?.position ?? 2))),
        frame: Number(options?.frame ?? 0)
      };
    }
    messageBoxHeight(kind = 'normal') {
      // MV's message window shows four lines (4 x 36 + 2 x 18 padding); the skinned frame needs that room.
      const skinned = Boolean(windowSkinUrl && loadedUrls.has(windowSkinUrl));
      const rows = skinned ? 4 : 3;
      const rowHeight = skinned ? 45 : 42;
      const base = kind === 'portrait' ? 150 : kind === 'scroll' ? 180 : 0;
      return Math.min(Math.max(84, base, rows * rowHeight), Math.max(96, game.height - 24));
    }
    async setMapSettings(settings) {
      if (!settings?.kind || !isXp || !assetRoot || !mwg.TiledSprite) return;
      if (settings.kind === 'fogTone') {
        // XP 205 Change Fog Color Tone [red, green, blue, gray, duration]: interpolate the colour
        // part over the duration (the tint is a multiply, so brightening and the gray
        // desaturation still cannot show — a display filter is needed for those).
        const target = (settings.tone || [0, 0, 0]).slice(0, 4).map(value => Number(value || 0));
        this.fogToneFrom = (this.fogToneCurrent || [0, 0, 0]).slice(0, 3);
        this.fogToneTarget = target;
        this.fogToneElapsed = 0;
        this.fogToneDuration = Math.max(0, Number(settings.duration) || 0);
        if (!this.fogToneDuration) { this.fogToneCurrent = target; this.applyFogTone(); }
        return;
      }
      if (settings.kind === 'battleback') {
        console.warn(`MWGP XP map battleback is not rendered: ${settings.name || '(none)'}`);
        return;
      }
      const directory = settings.kind === 'panorama' ? 'Panoramas' : 'Fogs';
      const url = settings.name ? `${assetRoot}/graphics/${directory}/${encodeURIComponent(settings.name)}.png` : null;
      const previous = settings.kind === 'panorama' ? this.panorama : this.fog;
      if (previous) { this.stage.removeChild(previous); previous.destroy?.(); }
      if (!url) { if (settings.kind === 'panorama') this.panorama = null; else this.fog = null; return; }
      try { await loadResource(url); } catch { console.warn(`MWGP XP map ${settings.kind} asset is missing: ${settings.name}`); return; }
      const visual = new mwg.TiledSprite({ texture: mwg.Resources.texture(url), width: game.width, height: game.height });
      // XP 205 Map Settings: the fog blend type (0 normal, 1 add, 2 subtract). Pixi has no subtractive
      // blend mode, so type 2 stays normal and warns once. Panorama carries no blend type.
      const blendType = Number(settings.blendType) || 0;
      if (blendType === 1) visual.blendMode = 'add';
      else if (blendType === 2) {
        this.blendWarned ||= new Set();
        if (!this.blendWarned.has('fogSubtract')) {
          this.blendWarned.add('fogSubtract');
          console.warn('MWGP XP fog blend type 2 (subtract) has no Pixi/WebGL blend mode; the fog is drawn normally');
        }
      }
      if (settings.kind === 'panorama') { this.panorama = visual; if (this.stage.addChildAt) this.stage.addChildAt(visual, 0); else this.stage.addChild(visual); }
      else { visual.alpha = Math.max(0, Math.min(1, Number(settings.opacity ?? 0) / 255)); this.fog = visual; this.applyFogTone(); if (this.stage.addChildAt) this.stage.addChildAt(visual, 2); else this.stage.addChild(visual); }
    }
    // XP 205 Change Fog Color Tone, approximated as a multiply tint: interpolated over the command's
    // duration. Brightening (positive channel offsets) and the gray (desaturation) still cannot show.
    updateFogTone(dt) {
      if (!this.fogToneTarget || !(this.fogToneDuration > 0)) return;
      this.fogToneElapsed = Math.min(this.fogToneDuration, (this.fogToneElapsed || 0) + dt);
      const k = this.fogToneElapsed / this.fogToneDuration;
      const from = this.fogToneFrom || [0, 0, 0], target = this.fogToneTarget;
      this.fogToneCurrent = [0, 1, 2].map(index => from[index] + (target[index] - from[index]) * k);
      this.applyFogTone();
      if (k >= 1) { this.fogToneTarget = null; this.fogToneDuration = 0; }
    }
    applyFogTone() {
      if (!this.fog) return;
      const channel = value => Math.round(255 * Math.max(0, Math.min(1, (255 + Math.min(0, Number(value || 0))) / 255)));
      const [red, green, blue] = this.fogToneCurrent || [0, 0, 0];
      this.fog.tint = (channel(red) << 16) | (channel(green) << 8) | channel(blue);
    }
    // 103 Input Number: the game's own digit entry (entry.js), not a browser prompt.
    async inputNumber(state, command) {
      const variable = String(command.inputNumber.variable);
      const digits = Math.max(1, Math.min(8, Number(command.inputNumber.digits) || 1));
      const current = Number(state.game.variable(variable) || 0);
      const value = await runNumberInput({ present: request => this.presentDialogue(request), digits, current, terms: project.database?.system?.terms });
      if (value === null || value === undefined) return;
      const clamped = Math.max(0, Math.min(10 ** digits - 1, Math.trunc(Number(value))));
      if (Number.isFinite(clamped)) state.game.setVariable(variable, clamped);
    }
    // 303 Name Input Processing: names the target actor (menus, battles and \N follow the record name).
    async inputName(state, command) {
      const { target = "player", actorId: rawActorId, maxLength: rawMaxLength } = command.inputName || {};
      const maxLength = Math.max(1, Math.min(32, Number(rawMaxLength) || 12));
      const actorId = Number(rawActorId || 0);
      const record = actorId > 0 ? this.actorRecord(actorId) : null;
      const current = String(record?.name || (actorId > 0 ? project.database?.actors?.[actorId]?.name : '') || this.rpgExtra.playerName || '');
      const entered = await runNameInput({ present: request => this.presentDialogue(request), maxLength, current, terms: project.database?.system?.terms });
      const value = entered === null || entered === undefined ? current : String(entered).trim().slice(0, maxLength);
      if (record && value) record.name = value;
      if ((!actorId || (this.rpgExtra.party || [])[0] === actorId) && value) this.rpgExtra.playerName = value;
      this.rpgExtra.playerName = value || current || 'Player';
    }
    presentDialogue(request) {
      const rawText = String(request.text ?? '');
      if (/\\E/i.test(rawText) && (Number(this.rpgExtra.system?.maniacMessageHook?.flags) & 1)) {
        return this.runManiacMessageHook(1).then(() => this.presentDialogue({ ...request, text: rawText.replace(/\\E/gi, '') }));
      }
      const hookOpen = this.runManiacMessageHook(2);
      // A portrait arrives as the converter's `{ name, index }` face reference; a face whose sheet did not load shows the text alone.
      const face = request.portrait?.name !== undefined ? portraitSheets.get(request.portrait.name) : null;
      let blitQueue = Promise.resolve();
      return Promise.resolve(hookOpen).then(() => new Promise(resolve => {
        this.dialogue = true;
        const box = createDialogueBox(mwg, { width: Math.max(320, game.width - 48), height: this.messageBoxHeight(face ? 'portrait' : 'normal'), pages: [{ text: this.resolveEscapeCodes(request.text), speaker: request.speaker, portrait: face ? face.get(request.portrait.index) : undefined }], choices: (request.choices || []).map(choice => ({ ...choice, text: this.resolveEscapeCodes(choice.text) })), dims: !isXp && this.messageOptions.frame === 1, anchor: this.messageAnchor(), onCharacter: () => { blitQueue = blitQueue.then(() => this.runManiacMessageHook(8)).catch(error => console.warn('MWGP Maniac message blit hook failed', error)); }, onDone: chosen => { this.windows.pop(); this.dialogue = null; this.confirmLock = true; this.confirmLockUntil = performance.now() + 180; Promise.all([this.runManiacMessageHook(4), blitQueue]).catch(error => console.warn('MWGP Maniac message closing hook failed', error)).finally(() => resolve(chosen)); } });
        this.windows.push(box);
      }));
    }
    runBranch(commands) {
      if (!commands?.length) return Promise.resolve();
      return new mwg.Rpg.EventRunner({ game: this.gameState, move: (target, steps) => this.runMoveRoute(target, steps), present: request => this.presentDialogue(request) }).run(commands);
    }
    async runCommonEvent(id) {
      const commands = project.commonEvents?.[String(id)];
      if (!Array.isArray(commands)) {
        this.unsupportedCommand('commonEvent', { id });
        return;
      }
      if (this.commonEventDepth >= 32) {
        console.warn(`MWGP common event ${id} recursion exceeded 32 calls; stopping this branch`);
        return;
      }
      this.commonEventDepth++;
      try {
        await this.runBranch(prepareEventCommands(commands, this));
      } finally {
        this.commonEventDepth--;
      }
    }
    async runCommonEventVariable(spec) {
      let id = Number(this.gameState.variable(String(spec?.variable)) || 0);
      if (spec?.indirect) id = Number(this.gameState.variable(String(id)) || 0);
      await this.runCommonEvent(id);
    }
    async runEventPage(spec) {
      const eventId = spec?.eventIdVar !== undefined
        ? Number(this.gameState.variable(String(spec.eventIdVar)) || 0)
        : spec?.eventId === 'self' ? this.currentEvent?.id : spec?.eventId;
      const resolvedEventId = Number(eventId) === 10005 ? this.currentEvent?.id : eventId;
      const event = (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === String(resolvedEventId));
      const pageNumber = Math.trunc(Number(spec?.pageVar !== undefined
        ? this.gameState.variable(String(spec.pageVar))
        : spec?.page));
      const page = pageNumber > 0 ? event?.pages?.[pageNumber - 1] : null;
      if (!page) { console.warn('MWGP called event page is unavailable on the current map', spec); return; }
      this.eventPageDepth ||= 0;
      if (this.eventPageDepth >= 32) { console.warn('MWGP called event page recursion exceeded 32 calls; stopping this branch', spec); return; }
      this.eventPageDepth++;
      try { await this.runNestedPage(page, this.currentEvent); }
      finally { this.eventPageDepth--; }
    }
    async presentChoice(command) {
      const chosen = await this.presentDialogue({ text: command.ask || '', portrait: command.portrait, choices: command.choices || [] });
      return this.runBranch((command.branches || [])[Number(chosen)]);
    }
    // 302 Shop Processing: Buy / Sell / Leave with quantities (shop.js).
    async openShop(spec) {
      const goods = (spec?.goods || []).filter(entry => Number(entry?.id) > 0);
      if (!goods.length) return;
      const state = { gold: Number(this.rpgExtra.gold || 0) };
      const traded = await runShop({ database: project.database || {}, state, items: this.rpgExtra.items ||= {}, weapons: this.rpgExtra.weapons ||= {}, armors: this.rpgExtra.armors ||= {}, goods, present: request => this.presentDialogue(request) });
      this.rpgExtra.gold = state.gold;
      // RM2000/2003 shops carry arms that run depending on whether anything was bought or sold.
      await this.runBranch(traded ? spec.transaction : spec.noTransaction);
    }
    // RM2000/2003 Inn: offers a night for the price; staying pays, restores the whole party and runs the Stay arm.
    async openInn(spec) {
      const price = Number(spec?.price || 0);
      const currency = project.database?.system?.currencyUnit || 'G';
      let stay = false;
      if (Number(this.rpgExtra.gold || 0) >= price) {
        const chosen = await this.presentDialogue({ text: `Stay for ${price}${currency}?`, choices: [{ text: 'Stay', value: 0 }, { text: 'Cancel', value: 1 }] });
        stay = Number(chosen) === 0;
      }
      if (stay) {
        this.rpgExtra.gold = Number(this.rpgExtra.gold || 0) - price;
        for (const id of this.rpgExtra.party || []) {
          const record = this.actorRecord(id);
          record.states = []; record.hp = record.maxHp; record.mp = record.maxMp; record.dead = false;
        }
      }
      await this.runBranch(stay ? spec.stay : spec.noStay);
    }
    // Change Weather (236): particles on the weather layer; a screen tint only when the layer could not be made.
    setWeather(weather) {
      const type = String(weather?.type || 'none').toLowerCase();
      const power = Number(weather?.power || 0);
      const wait = weather?.wait ? new Promise(resolve => setTimeout(resolve, Math.max(0, Number(weather.duration || 0)) * 1000)) : Promise.resolve();
      if (type === 'none') {
        this.weather = { type: 'none', power: 0 };
        this.weatherLayer?.clear();
        this.screenEffects?.clear();
        return wait;
      }
      this.weather = { type, power };
      if (this.weatherLayer) this.weatherLayer.set(type, power);
      else if (this.screenEffects) {
        const color = type === 'snow' ? 0xdcecff : type === 'storm' ? 0x53627a : 0x416fa8;
        this.screenEffects.setTint(color, Math.max(0, Math.min(1, power / 9 * 0.35)));
      }
      return wait;
    }
    async gameOver() {
      const present = request => this.presentDialogue(request);
      for (;;) {
        const continues = this.savedSlots().size > 0;
        const choice = await present({ text: 'Game Over', choices: [...(continues ? [{ text: project.database?.system?.terms?.commands?.[19] || 'Continue', value: 'continue' }] : []), { text: 'Restart', value: 'restart' }, { text: project.database?.system?.terms?.commands?.[21] || 'To Title', value: 'title' }] });
        if (choice === 'continue') { const slot = await this.pickSlot(present, { forSave: false }); if (slot) { this.loadGame(slot); return; } continue; }
        if (choice === 'title') { try { this.saves.delete('runtime-transition'); } catch { /* headless */ } const url = new URL(globalThis.location.href); url.search = ''; url.searchParams.set('id', new URLSearchParams(globalThis.location.search).get('id') || ''); globalThis.location.href = url.toString(); return; }
        try { this.saves.delete('runtime-transition'); } catch { /* headless */ }
        const url = new URL(globalThis.location.href);
        url.searchParams.set('map', String(Number(project.initialMapId)));
        url.searchParams.set('x', String(Number(project.player?.x || 0)));
        url.searchParams.set('y', String(Number(project.player?.y || 0)));
        url.searchParams.set('newGame', '1');
        globalThis.location.href = url.toString();
        return;
      }
    }
    troopPageActive(conditions, phase = 'start', activity = {}) {
      if (!conditions || typeof conditions !== 'object') return true;
      if (conditions.engine === 'lcf') {
        if (conditions.noCondition) return false;
        if (conditions.unsupportedCondition) {
          const key = `${activity.troopId}:${activity.pageId}:lcf-condition`;
          this.warnedLcfTroopConditions ||= new Set();
          if (!this.warnedLcfTroopConditions.has(key)) { this.warnedLcfTroopConditions.add(key); console.warn('MWGP troop event condition is not supported', { troopId: activity.troopId, pageId: activity.pageId }); }
          return false;
        }
        const beforeAction = conditions.turnValid || conditions.turnActor || conditions.turnEnemy || conditions.commandActor;
        const afterAction = conditions.switchA !== undefined || conditions.switchB !== undefined || conditions.variable !== undefined || conditions.enemyHp || conditions.actorHp;
        if (phase === 'beforeAction' && !beforeAction) return false;
        if (phase === 'afterAction' && !afterAction) return false;
        if (conditions.switchA !== undefined && !this.gameState.switch(String(conditions.switchA))) return false;
        if (conditions.switchB !== undefined && !this.gameState.switch(String(conditions.switchB))) return false;
        if (conditions.variable !== undefined && Number(this.gameState.variable(String(conditions.variable)) || 0) < Number(conditions.variableAtLeast || 0)) return false;
        if (conditions.turnValid) {
          const turn = Number(activity.turn ?? this.battleTurn ?? 0), first = Number(conditions.turnA || 0), interval = Number(conditions.turnB || 0);
          if (turn < first || (interval > 0 && turn % interval !== first % interval)) return false;
        }
        if (conditions.commandActor && (Number(activity.actorId) !== Number(conditions.commandActor.actorId) || Number(activity.commandId) !== Number(conditions.commandActor.commandId))) return false;
        const matchesTurns = (count, first, interval) => count >= Number(first || 0) && (!(Number(interval) > 0) || count % Number(interval) === Number(first || 0) % Number(interval));
        if (conditions.turnActor && (Number(activity.actorId) !== Number(conditions.turnActor.actorId) || !matchesTurns(Number(activity.battlerTurn ?? activity.turn), conditions.turnActor.first, conditions.turnActor.interval))) return false;
        if (conditions.turnEnemy && (activity.sourceKind !== 'enemy' || Number(activity.enemyIndex) !== Number(conditions.turnEnemy.index) || !matchesTurns(Number(activity.battlerTurn ?? activity.turn), conditions.turnEnemy.first, conditions.turnEnemy.interval))) return false;
        if (conditions.enemyHp) {
          const enemy = this.battleEnemies?.[Number(conditions.enemyHp.index)];
          const percent = enemy && enemy.maxHp > 0 ? enemy.hp / enemy.maxHp * 100 : -1;
          if (!enemy || enemy.appeared === false || percent < Number(conditions.enemyHp.min) || percent > Number(conditions.enemyHp.max)) return false;
        }
        if (conditions.actorHp) {
          const actor = this.battleActors?.find(entry => Number(entry.actorId) === Number(conditions.actorHp.actorId));
          const percent = actor && actor.maxHp > 0 ? actor.hp / actor.maxHp * 100 : -1;
          if (!actor || percent < Number(conditions.actorHp.min) || percent > Number(conditions.actorHp.max)) return false;
        }
        return true;
      }
      if (conditions.switchValid && !this.gameState.switch(String(conditions.switchId))) return false;
      if (conditions.actorValid && !(this.rpgExtra.party || []).includes(Number(conditions.actorId))) return false;
      if (conditions.enemyValid) {
        const enemy = this.battleEnemies?.[Number(conditions.enemyIndex)];
        if (!enemy || enemy.appeared === false || enemy.hp <= 0) return false;
      }
      if (conditions.actorHp && conditions.actorValid) {
        const actor = this.battleHero;
        if (!actor || actor.maxHp <= 0 || actor.hp / actor.maxHp * 100 > Number(conditions.actorHp)) return false;
      }
      if (conditions.enemyHp && conditions.enemyValid) {
        const enemy = this.battleEnemies?.[Number(conditions.enemyIndex)];
        if (!enemy || enemy.appeared === false || enemy.hp / Math.max(1, enemy.maxHp) * 100 > Number(conditions.enemyHp)) return false;
      }
      if (conditions.turnValid) {
        if (phase !== 'turn') return false;
        const turn = Number(this.battleTurn || 0);
        const first = Number(conditions.turnA || 0);
        const interval = Number(conditions.turnB || 0);
        if (turn < first || (interval > 0 && turn % interval !== first % interval)) return false;
      }
      if (conditions.turnEnding && phase !== 'turn') return false;
      return true;
    }
    async runBattleTroopEvents(troopId, phase = 'start', activity = {}) {
      const pages = this.projectTroopEvents?.[String(troopId)] || project.database?.troopEvents?.[String(troopId)] || [];
      for (const [pageIndex, page] of pages.entries()) {
        const span = Number(page.span || 0);
        const lcf = page.engine === 'lcf';
        if (!lcf && span === 0 && phase !== 'start') continue;
        if (!lcf && span === 1 && phase !== 'turn') continue;
        if (!lcf && span === 2 && phase !== 'turn') continue;
        const key = String(troopId) + ':' + String(pageIndex);
        if ((lcf || span === 0 || span === 2) && this.battleTriggeredPages?.has(key)) continue;
        if (!this.troopPageActive({ ...page.conditions, ...(lcf ? { engine: 'lcf' } : {}) }, phase, { ...activity, troopId, pageId: pageIndex })) continue;
        try { await this.runNestedPage(page, lcf ? null : this.currentEvent);
          if (lcf || span === 0 || span === 2) this.battleTriggeredPages.add(key);
        } catch (error) { console.warn('MWGP troop event failed; continuing battle', error); }
      }
    }
    // Troop-event commands on the running battle's enemies (index -1 = all of them); outside a battle they warn.
    battleEnemyTargets(spec, command) {
      if (!this.battleEnemies) { this.unsupportedCommand(command, spec); return []; }
      const index = Number(spec?.index);
      return index < 0 ? this.battleEnemies : [this.battleEnemies[index]].filter(Boolean);
    }
    changeEnemyStat(kind, spec, state) {
      const amount = this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1);
      for (const enemy of this.battleEnemyTargets(spec, kind)) {
        if (kind === 'changeEnemyHp') { const floor = spec.allowDeath === true ? 0 : 1; enemy.gainHp(amount < 0 ? Math.max(floor - enemy.hp, amount) : amount); }
        else if (kind === 'changeEnemyMp') enemy.gainMp(amount);
        else enemy.tp = Math.max(0, Math.min(100, Number(enemy.tp || 0) + amount));
      }
    }
    changeEnemyState(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'changeEnemyState')) { if (spec.add) enemy.addState(spec.state, 1); else enemy.removeState(spec.state); }
    }
    enemyTransform(spec) {
      const target = project.database?.enemies?.[Number(spec.enemyId)];
      for (const enemy of this.battleEnemyTargets(spec, 'enemyTransform')) { if (target) { enemy.source = target; enemy.hp = enemy.mhp; enemy.mp = enemy.mmp; } }
    }
    // 2003 Force Flee on enemies: they leave the fight (the runner counts an escaped enemy as gone).
    enemyFlee(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'enemyFlee')) enemy.escaped = true;
    }
    enemyAppear(spec) {
      const index = Number(spec?.index);
      const enemy = this.battleEnemies?.[index];
      if (!this.battleEnemies) { this.unsupportedCommand('enemyAppear', spec); return; }
      if (!enemy) return;
      enemy.appeared = true;
    }
    // Full troop battle (src/player/battle.js) when the project has the MV/MZ database; the dialogue
    // duel below stays for manifests without one (XP conversions carry no database yet).
    // The troop battle needs a complete database; a partial one keeps the dialogue duel.
    hasTroopDatabase() {
      const database = project.database || {};
      return Boolean(database.troops && database.enemies && database.actors && database.classes && database.skills);
    }
    async startBattle(spec) {
      this.hideMapName();
      this.rearmEncounter();
      const outcome = this.hasTroopDatabase() ? await this.startTroopBattle(spec, project.database || {}) : await this.startDuelBattle(spec, project.database || {});
      if (outcome?.outcome !== 'lose') this.autosave();   // Scene_Battle.terminate: back to the map after a win or an escape
      return outcome;
    }
    // MZ's autosave (Scene_Base.executeAutosave): file 0, after a map transfer and after a battle, while the database option
    // is on and saving is allowed.
    autosave() {
      if (!/rpg-maker-mz/.test(String(project.source?.engine || '')) || project.database?.system?.optAutosave !== true) return;
      if (this.rpgExtra.system?.saveAccess === false || this.dialogue || this.eventRunning || !this.mover || this.mover.isMoving) return;
      this.saveGame(0);
    }
    // The battle stage: the map's battle background and each enemy's battler at its troop position, drawn over the
    // map while the dialogue-driven battle runs (no animations). Missing images degrade to nothing, never an error.
    async buildBattleStage(enemies, actors = []) {
      const root = project.assets?.root;
      if (!root || !mwg.Container2D) return;
      const data = mapEntry?.data || {};
      const scaleX = game.width / Number(project.display?.width || 816), scaleY = game.height / Number(project.display?.height || 624);
      const stage = new mwg.Container2D();
      // Change Battle Back (283) overrides the map's own battlebacks until the next such command.
      const backName = key => this.rpgExtra.system?.battleback?.[key === 'battleback1Name' ? 'first' : 'second'] || data[key];
      const wanted = [
        ...['battleback1Name', 'battleback2Name'].map(key => backName(key) && { url: `${root}/img/battlebacks${key === 'battleback1Name' ? 1 : 2}/${encodeURIComponent(backName(key))}.png`, back: true }),
        ...enemies.map(enemy => enemy.source?.battlerName && { url: `${root}/img/enemies/${encodeURIComponent(enemy.source.battlerName)}.png`, enemy })
      ].filter(Boolean);
      const loaded = await Promise.all(wanted.map(entry => loadResource(entry.url).then(() => true, () => false)));
      // A solid dark base (a 4x4 black image) so the map behind stays unreadable when a battle has no backdrop art.
      const base = document.createElement('canvas'); base.width = base.height = 4;
      const baseContext = base.getContext('2d'); baseContext.fillStyle = '#05060a'; baseContext.fillRect(0, 0, 4, 4);
      const baseUrl = base.toDataURL();
      await loadResource(baseUrl).catch(() => {});
      const shade = new mwg.TintedSprite({ texture: mwg.Resources.texture(baseUrl) });
      shade.width = game.width; shade.height = game.height;
      stage.addChildAt ? stage.addChildAt(shade, 0) : stage.addChild(shade);
      this.battleSprites = [];
      wanted.forEach((entry, index) => {
        if (!loaded[index]) return;
        const sprite = new mwg.TintedSprite({ texture: mwg.Resources.texture(entry.url) });
        if (entry.back) { sprite.width = game.width; sprite.height = game.height; }
        else {
          sprite.anchor?.set(0.5, 1);
          sprite.scale.set(scaleX, scaleY);
          sprite.x = Number(entry.enemy.member?.x || 0) * scaleX; sprite.y = Number(entry.enemy.member?.y || 0) * scaleY;
          sprite.fxBase = { x: sprite.x, y: sprite.y };
          this.battleSprites.push({ sprite, enemy: entry.enemy });
        }
        stage.addChild(sprite);
      });
      // The party: each actor's side-view battler (idle pose of the `wait` row of the 9x6 sv_actors sheet), on the right
      // in MV's default formation. Actors without art are simply not drawn.
      // The party stands in the chosen formation (formation.js); MV's own staggered layout is the 'default'.
      const spots = stagePositions(this.rpgExtra.formation || 'default', actors.length);
      for (const [index, actor] of actors.entries()) {
        const name = actor.source?.battlerName;
        if (!name) continue;
        const url = `${root}/img/sv_actors/${encodeURIComponent(name)}.png`;
        if (!(await loadResource(url).then(() => true, () => false))) continue;
        const texture = mwg.Resources.texture(url);
        const cellW = Math.floor(Number(texture.width) / 9), cellH = Math.floor(Number(texture.height) / 6);
        if (!cellW || !cellH) continue;
        const frame = mwg.SpriteSheet.grid(url, cellW, cellH).get(9 + 1);
        if (!frame) continue;
        const sprite = new mwg.TintedSprite({ texture: frame });
        sprite.anchor?.set(0.5, 1);
        sprite.scale.set(scaleX, scaleY);
        sprite.x = spots[index].x * scaleX; sprite.y = spots[index].y * scaleY;
        sprite.fxBase = { x: sprite.x, y: sprite.y };
        stage.addChild(sprite);
        (this.battleActorSprites ||= []).push({ sprite, actor, sheet: mwg.SpriteSheet.grid(url, cellW, cellH), motion: { name: 'wait', elapsed: 0, oneShot: false } });
      }
      this.battleShadeTexture = mwg.Resources.texture(baseUrl);
      this.buildBattleStatus(stage, actors);
      this.battleFx = { stack: new mwg.FloatingTextStack(), motions: [] };
      stage.addChild(this.battleFx.stack);
      this.battleStage = stage;
      this.stage.addChild(stage);
      this.refreshBattleStage();
    }
    refreshBattleStage() {
      for (const { sprite, enemy } of this.battleSprites || []) {
        sprite.visible = enemy.appeared !== false;
        sprite.alpha = enemy.hp > 0 ? 1 : 0.15;
      }
      for (const { sprite, actor, sheet } of this.battleActorSprites || []) sprite.alpha = actor.hp > 0 || sheet ? 1 : 0.35;   // a posed actor lies down instead of fading
      this.refreshBattleStatus();
    }
    destroyBattleStage() {
      this.battleStage?.destroy({ children: true });
      this.battleFx = null;
      this.battleStatus = null;
      this.battleStage = null; this.battleSprites = null; this.battleActorSprites = null;
    }
    async startTroopBattle(spec, database) {
      const troopId = spec.troopVariable ? Number(this.gameState.variable(String(spec.troopVariable)) || 0) : Number(spec.troopId || 0);
      if (!database.troops?.[troopId]) { this.unsupportedCommand('battle', spec); return 'lose'; }
      if (!this.rpgExtra.party?.length) { const fallbackActor = findPlayerActor(project); if (fallbackActor) this.rpgExtra.party = [fallbackActor]; }
      const party = [...(this.rpgExtra.party || [])].slice(0, this.maxBattleMembers());   // Game_Party.battleMembers
      const records = Object.fromEntries(party.map(id => [id, this.actorRecord(id)]));
      this.battleTurn = 0;
      this.battleTriggeredPages = new Set();
      this.activeBattleOptions = null;
      // BattleManager.playBattleBgm: the battle BGM (System.json, or Change Battle BGM) replaces the map music, which
      // resumes afterwards. Victory and defeat jingles follow Change Victory/Defeat ME.
      const audioSystem = project.audio?.system || {};
      const battleBgm = this.rpgExtra.system?.battleBgm !== undefined ? this.rpgExtra.system.battleBgm : audioSystem.battleBgm;
      if (this.audio) { this.saveBgm(true); if (battleBgm) this.playBgm(battleBgm); }
      const stores = { 1: 'items', 2: 'weapons', 3: 'armors' };
      // Engine Game_System#battleStart counts the battle; win/escape follow with
      // the outcome (Game_System#battleWin / #onEscape), read back by the
      // "Other" game-data operands.
      this.rpgExtra.battleCount = (this.rpgExtra.battleCount || 0) + 1;
      // A project that ships its plugin library lets the game's own engine decide what its skills cost and do (battle-engine.js).
      const engine = project.pluginLibrary?.order?.length && this.rgss ? createBattleEngine(this.rgss, this.gameState) : null;
      let result;
      try {
        result = await runBattle({
          database, troopId, party, records, items: this.rpgExtra.items, canEscape: spec.canEscape === true && this.rpgExtra.system?.battleEscape !== false, canLose: spec.canLose === true, encounter: spec.encounter === true, commandRemember: this.playerOptions().commandRemember === true, atbMode: this.project.source?.engine === 'rpg-maker-2003' && this.rpgExtra.system?.atbMode === true,
          present: request => { this.refreshBattleStage(); return this.presentDialogue(request); },
          variable: key => (String(key).startsWith('switch:') ? this.gameState.switch(String(key).slice(7)) : this.gameState.variable(String(key))),
          hooks: {
            listOrder: (className, entries) => this.rgss?.listHook?.(className, entries),
            getActorBattleCommands: actor => actor.record.battleCommands ?? actor.source.battleCommands,
            onSetup: ({ actors, enemies }) => { engine?.begin({ troopId }); this.battleEnemies = enemies; this.battleActors = actors; this.battleHero = actors[0]; return this.buildBattleStage(enemies, actors).catch(error => console.warn('MWGP battle stage unavailable', error)); },
            onControls: controls => { this.battleControls = controls; },
            getBattleOptions: () => this.activeBattleOptions,
            onBeforeAction: ({ action, turn }) => {
              for (const [index, page] of (this.projectTroopEvents?.[String(troopId)] || project.database?.troopEvents?.[String(troopId)] || []).entries()) {
                if (page.engine === 'lcf') this.battleTriggeredPages.delete(`${troopId}:${index}`);
              }
              return this.runBattleTroopEvents(troopId, 'beforeAction', { actorId: action?.subject?.actorId, enemyIndex: action?.subject?.isActor ? undefined : action?.subject?.index, sourceKind: action?.subject?.isActor ? 'actor' : 'enemy', commandId: action?.commandId, turn, battlerTurn: action?.subject?.battleTurn });
            },
            skillCost: engine ? use => engine.skillCost(use) : undefined,
            applyAction: engine ? use => engine.applyAction(use) : undefined,
            counterRates: engine ? use => engine.counterRates(use) : undefined,
            onUse: use => this.battleUse(use),
            commonEvent: eventId => this.runCommonEvent(eventId),
            maniacHook: (type, values) => this.runManiacHook(type, values),
            onVictory: () => { for (const entry of this.battleActorSprites || []) if (entry.actor.alive) { entry.hold = 'victory'; this.svMotion(entry.actor, 'victory'); entry.motion.oneShot = false; } },
            onEffect: effect => { this.battleEffect(effect); this.refreshBattleStage(); },
            onStart: () => this.runBattleTroopEvents(troopId, 'start'),
            onTurn: () => { this.battleTurn++; return this.runBattleTroopEvents(troopId, 'turn'); },
            onAction: ({ action, turn }) => this.runBattleTroopEvents(troopId, 'afterAction', { actorId: action?.subject?.actorId, enemyIndex: action?.subject?.isActor ? undefined : action?.subject?.index, sourceKind: action?.subject?.isActor ? 'actor' : 'enemy', turn, battlerTurn: action?.subject?.battleTurn }),
            gainGold: amount => { this.rpgExtra.gold = Math.max(0, (this.rpgExtra.gold || 0) + amount); },
            gainItem: (kind, id, count) => { const store = this.rpgExtra[stores[kind]] ||= {}; store[String(id)] = (store[String(id)] || 0) + count; }
          }
        });
      } finally { engine?.end(); this.battleEnemies = null; this.battleActors = null; this.battleHero = null; this.battleControls = null; this.activeBattleOptions = null; this.destroyBattleStage(); }
      if (result.outcome === 'win') this.rpgExtra.winCount = (this.rpgExtra.winCount || 0) + 1;
      else if (result.outcome === 'escape') this.rpgExtra.escapeCount = (this.rpgExtra.escapeCount || 0) + 1;
      else if (result.outcome === 'lose') this.rpgExtra.defeatCount = (this.rpgExtra.defeatCount || 0) + 1;
      if (this.audio) {
        const me = result.outcome === 'win' ? (this.rpgExtra.system?.victoryMe !== undefined ? this.rpgExtra.system.victoryMe : audioSystem.victoryMe)
          : result.outcome === 'lose' ? (this.rpgExtra.system?.defeatMe !== undefined ? this.rpgExtra.system.defeatMe : audioSystem.defeatMe) : null;
        if (me) this.playMe(me);
        this.resumeBgm(true);
      }
      // MV: losing without "can lose" ends the game; with it, the event's defeat branch runs.
      if (result.outcome === 'lose' && spec.canLose !== true) await this.gameOver();
      return result.outcome;
    }
    async startDuelBattle(spec, database) {
      const troopId = spec.troopVariable
        ? Number(this.gameState.variable(String(spec.troopVariable)) || 0)
        : Number(spec.troopId || 0);
      const troop = database.troops?.[troopId];
      const enemies = (troop?.members || [])
        .map((member, index) => {
          const enemy = database.enemies?.[Number(member.enemyId)];
          return enemy ? { ...makeBattleEnemy(enemy), appeared: member.hidden !== true, index } : null;
        })
        .filter(Boolean);
      if (!enemies.some(enemy => enemy.appeared)) {
        await this.presentDialogue({ text: `Combat ${troopId} impossible : le groupe d'ennemis est introuvable.` });
        this.unsupportedCommand('battle', spec);
        return 'lose';
      }
      const actorId = Number(this.rpgExtra.party?.[0]) || findPlayerActor(project);
      const actor = database.actors?.[actorId];
      const klass = database.classes?.[Number(actor?.classId)];
      const level = Math.max(1, Number(actor?.initialLevel || 1));
      // The same rule as the battle runner (actorParamBase): XP tables, MV class curves, editor scalars/bparams.
      const params = [0, 1, 2, 3].map(id => actorParamBase(actor, klass, id, level));
      const hero = {
        name: actor?.name || 'Hero',
        hp: Number(params[0] || 100),
        maxHp: Number(params[0] || 100),
        atk: Number(params[2] || 20),
        def: Number(params[3] || 10)
      };
      this.battleEnemies = enemies;
      this.battleHero = hero;
      this.battleTurn = 0;
      this.battleTriggeredPages = new Set();
      await this.runBattleTroopEvents(troopId, 'start');
      try { return await runBattleFallback({ hero, enemies, canEscape: spec.canEscape === true, onTurn: () => { this.battleTurn++; return this.runBattleTroopEvents(troopId, 'turn'); } }, request => this.presentDialogue(request)); }
      finally { this.battleEnemies = null; this.battleHero = null; }
    }
    async runLoop(body) {
      // MV loops are unbounded unless a Break Loop fires; the cap only guards against a
      // malformed/never-breaking loop freezing the tab, it is not gameplay-visible.
      // A parallel event gets one interpreter slice per frame in the engine, so its
      // loops cannot spin five figures there — cap them low enough that an infinite
      // parallel loop costs milliseconds instead of seconds of timer churn.
      const cap = this.currentTrigger === 'parallel' ? 400 : 100000;
      for (let iteration = 0; iteration < cap; iteration++) {
        // Keep malformed or plugin-dependent loops cooperative. Without this
        // yield, even the safety cap would still freeze input/rendering first.
        if (iteration > 0 && iteration % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        try {
          await this.runBranch(body);
        } catch (error) {
          if (error instanceof BreakLoopSignal) return;
          throw error;
        }
      }
      if (cap >= 100000) console.warn('MWGP loop exceeded 100000 iterations without a Break Loop; stopping it');
    }
    copyVariable(state, command) {
      const value = command.random
        ? Math.floor(Math.random() * (command.random[1] - command.random[0] + 1)) + command.random[0]
        : state.game.variable(command.variable);
      state.game.setVariable(command.copyVariable, value);
    }
    async modifyVariable(state, command) {
      const spec = command.modifyVariable || {};
      const operandSpec = spec.operand;
      const resolveGameData = data => {
        const key = data?.kind === 'actor' ? 'actor' : ['event', 'unifiedItemCount'].includes(data?.kind) ? 'id' : 'index';
        if (!['actor', 'enemy', 'partyActor', 'event', 'unifiedItemCount'].includes(data?.kind) || !data[key] || typeof data[key] !== 'object') return data;
        const selector = data[key];
        let index = selector.value !== undefined ? Number(selector.value)
          : selector.variable !== undefined ? Number(state.game.variable(String(selector.variable)) || 0)
            : selector.variableVariable !== undefined ? Number(state.game.variable(String(state.game.variable(String(selector.variableVariable)))) || 0)
              : selector.switch !== undefined ? Number(selector.indirect
                ? state.game.variable(String(selector.switch)) : selector.switch) : 0;
        if (selector.switch !== undefined) index = state.game.switch(String(index)) ? 1 : 0;
        return { ...data, [key]: index };
      };
      const readLcfValue = value => {
        if (value?.value !== undefined) return Number(value.value) || 0;
        if (value?.variable !== undefined) return Number(state.game.variable(String(value.variable)) || 0);
        if (value?.variableVariable !== undefined) return Number(state.game.variable(String(state.game.variable(String(value.variableVariable)))) || 0);
        if (value?.switch !== undefined) {
          const id = value.indirect ? state.game.variable(String(value.switch)) : value.switch;
          return state.game.switch(String(id)) ? 1 : 0;
        }
        return 0;
      };
      const evaluateLcfExpression = expression => {
        if (expression?.value !== undefined) return Number(expression.value) | 0;
        if (expression?.ref !== undefined) {
          const id = evaluateLcfExpression(expression.id);
          const read = rawId => {
            const numericId = Math.trunc(Number(rawId) || 0);
            if (expression.ref === 8) return Number(state.game.variable(String(numericId)) || 0) | 0;
            if (expression.ref === 9) return state.game.switch(String(numericId)) ? 1 : 0;
            const indirectId = Math.trunc(Number(state.game.variable(String(numericId)) || 0)) | 0;
            if (expression.ref === 13) return Number(state.game.variable(String(indirectId)) || 0) | 0;
            if (expression.ref === 14) return state.game.switch(String(indirectId)) ? 1 : 0;
            return 0;
          };
          return Array.isArray(id) ? id.map(read) : read(id);
        }
        if (Array.isArray(expression?.array)) return expression.array.flatMap(item => {
          const value = evaluateLcfExpression(item);
          return Array.isArray(value) ? value : [value];
        });
        const scalar = value => Array.isArray(value) ? Number(value[0] || 0) : Number(value || 0);
        const clampInt32 = value => Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)));
        if (expression?.op >= 34 && expression.op <= 44) {
          const target = expression.args?.[0];
          if (![8, 9, 13, 14].includes(target?.ref)) {
            const rightSide = evaluateLcfExpression(expression.args?.[1]);
            console.warn('MWGP Maniac expression assignment has no supported variable/switch target; no value written', expression);
            return Array.isArray(rightSide) ? rightSide : [rightSide];
          }
          const rawIds = evaluateLcfExpression(target.id), ids = (Array.isArray(rawIds) ? rawIds : [rawIds]).map(id => {
            const numeric = Math.trunc(Number(id) || 0);
            return target.ref === 13 || target.ref === 14 ? Math.trunc(Number(state.game.variable(String(numeric)) || 0)) : numeric;
          });
          const rightSide = evaluateLcfExpression(expression.args?.[1]);
          const values = Array.isArray(rightSide) ? rightSide : [rightSide], assigned = [];
          for (let index = 0; index < ids.length; index++) {
            const id = ids[index], variableTarget = target.ref === 8 || target.ref === 13;
            const current = variableTarget ? Number(state.game.variable(String(id)) || 0) : state.game.switch(String(id)) ? 1 : 0;
            const operand = Number(expression.op === 34 ? (values[index] ?? 0) : (values[index] ?? values[values.length - 1] ?? 0));
            let value = operand;
            switch (expression.op) {
              case 35: value = clampInt32(current + operand); break;
              case 36: value = clampInt32(current - operand); break;
              case 37: value = clampInt32(current * operand); break;
              case 38: value = operand === 0 ? current : Math.trunc(current / operand); break;
              case 39: value = operand === 0 ? 0 : current % operand; break;
              case 40: value = current | operand; break;
              case 41: value = current & operand; break;
              case 42: value = current ^ operand; break;
              case 43: value = current << operand; break;
              case 44: value = (current >>> operand) | 0; break;
            }
            if (variableTarget) state.game.setVariable(String(id), value | 0);
            else state.game.setSwitch(String(id), value > 0);
            assigned.push(value | 0);
          }
          return assigned;
        }
        if (expression?.op === 66) {
          const start = scalar(evaluateLcfExpression(expression.args[0])), end = scalar(evaluateLcfExpression(expression.args[1]));
          const step = start <= end ? 1 : -1, values = [];
          for (let value = start; step > 0 ? value <= end : value >= end; value += step) values.push(value | 0);
          return values;
        }
        if (expression?.op === 67) {
          const values = evaluateLcfExpression(expression.args[0]), index = scalar(evaluateLcfExpression(expression.args[1]));
          return Array.isArray(values) && index >= 0 && index < values.length ? scalar(values[index]) : 0;
        }
        if (expression?.op === 64) {
          const first = scalar(evaluateLcfExpression(expression.args[0]));
          return first || scalar(evaluateLcfExpression(expression.args[1])) ? 1 : 0;
        }
        if (expression?.op === 65) {
          const first = scalar(evaluateLcfExpression(expression.args[0]));
          return first && scalar(evaluateLcfExpression(expression.args[1])) ? 1 : 0;
        }
        if (expression?.op === 72) {
          return scalar(evaluateLcfExpression(expression.args[0]))
            ? evaluateLcfExpression(expression.args[1]) : evaluateLcfExpression(expression.args[2]);
        }
        const evaluatedArgs = (expression?.args || []).map(evaluateLcfExpression).map(scalar);
        const [left = 0, right = 0, third = 0, fourth = 0] = evaluatedArgs;
        if (expression?.fn !== undefined) {
          const args = [left, right, third, fourth], [a, b, c, d] = args;
          switch (Number(expression.fn)) {
            case 0: { const low = Math.min(a, b), high = Math.max(a, b); return Math.floor(Math.random() * (high - low + 1)) + low; }
            case 1: {
              const itemId = String(b), kind = Number(project.itemKinds?.[itemId] || 0);
              const store = kind === 1 ? 'weapons' : kind >= 2 && kind <= 5 ? 'armors' : 'items';
              if (a === 0) return Number(this.rpgExtra?.[store]?.[itemId] || 0);
              if (a === 1) return (this.rpgExtra?.party || []).reduce((count, actorId) => {
                const equips = this.actorRecord(actorId).equips || {};
                return count + Object.values(equips).filter(equip => Number(equip?.id) === b && (store === 'items' ? equip?.kind !== 'weapon' && equip?.kind !== 'armor' : equip?.kind === (store === 'weapons' ? 'weapon' : 'armor'))).length;
              }, 0);
              console.warn('MWGP Maniac item expression uses an unsupported item query; reading 0', { operation: a, itemId: b }); return 0;
            }
            case 2: {
              const eventId = b === 10001 ? 'player' : b === 10005 || b === 0 ? 'self' : String(b);
              return Number(this.eventData(eventId, a) || 0);
            }
            case 3: return a === 15 ? b : Number(this.actorStat(b, a) || 0);
            case 4: return Number(this.partyActorStat(b, a) || 0);
            case 5: return Number(this.enemyStat(b, a) || 0);
            case 6: {
              const kinds = ['gold', 'timer', 'partySize', 'saveCount', 'battleCount', 'winCount', 'defeatCount', 'escapeCount', null, 'timer2', 'systemDate', 'systemTime', 'frameCount'];
              const kind = kinds[a];
              if (a === 8) return Number(this.audio?.midiTicksSync('bgm') || 0);
              return kind ? Number(resolveGameDataOperand(this.rpgExtra, { mapId: Number(mapEntry?.id) || 0 }, { kind }) || 0) : 0;
            }
            case 7: return Math.trunc(Math.pow(a, b)) | 0;
            case 8: return (a < 0 ? -1 : 1) * Math.trunc(Math.sqrt(Math.abs(a)) * b);
            case 9: case 10: {
              const angle = Math.fround(b === 0 ? a : Math.fround(a) / Math.fround(b));
              const radians = Math.fround(angle * Math.PI / 180);
              const trig = expression.fn === 9 ? Math.sin(radians) : Math.cos(radians);
              return Math.trunc(Math.fround(Math.fround(trig) * Math.fround(c)));
            }
            case 11: return Math.trunc(Math.atan2(a, b) * 180 / Math.PI * c);
            case 12: return Math.min(a, b);
            case 13: return Math.max(a, b);
            case 14: return Math.abs(a);
            case 15: return a < b ? b : a > c ? c : a;
            case 16: { const denominator = BigInt(Math.trunc(c)) || 1n; return Number(BigInt(Math.trunc(a)) * BigInt(Math.trunc(b)) / denominator); }
            case 17: return Math.trunc(a / (b || 1) * c);
            case 18: return a >= Math.min(b, c) && a <= Math.max(b, c) ? 1 : 0;
            case 19: {
              if (!d) return a;
              return Number(BigInt(Math.trunc(a)) + (BigInt(Math.trunc(b)) - BigInt(Math.trunc(a))) * BigInt(Math.trunc(c)) / BigInt(Math.trunc(d)));
            }
            case 20: case 21: case 22: {
              const start = Math.trunc(a), length = Math.max(0, Math.trunc(b));
              if (!length) return 0;
              let value = expression.fn === 21 ? Infinity : expression.fn === 22 ? -Infinity : 0;
              for (let offset = 0; offset < length; offset++) {
                const item = Number(state.game.variable(String(start + offset)) || 0);
                value = expression.fn === 20 ? value + item : expression.fn === 21 ? Math.min(value, item) : Math.max(value, item);
              }
              return expression.fn === 20 ? clampInt32(value) : value;
            }
            default: console.warn('MWGP Maniac expression function is unsupported; reading 0', expression); return 0;
          }
        }
        switch (Number(expression?.op)) {
          case 24: return -left | 0;
          case 25: return left ? 0 : 1;
          case 26: return ~left;
          case 48: return clampInt32(left + right);
          case 49: return clampInt32(left - right);
          case 50: return clampInt32(left * right);
          case 51: return right === 0 ? left : Math.trunc(left / right);
          case 52: return right === 0 ? 0 : left % right;
          case 53: return left | right;
          case 54: return left & right;
          case 55: return left ^ right;
          case 56: return left << right;
          case 57: return (left >>> right) | 0;
          case 58: return left === right ? 1 : 0;
          case 59: return left >= right ? 1 : 0;
          case 60: return left <= right ? 1 : 0;
          case 61: return left > right ? 1 : 0;
          case 62: return left < right ? 1 : 0;
          case 63: return left !== right ? 1 : 0;
          case 64: return left || right ? 1 : 0;
          case 65: return left && right ? 1 : 0;
          case 72: return left ? right : third;
          default: console.warn('MWGP Maniac expression opcode is unsupported; reading 0', expression); return 0;
        }
      };
      const evaluateLcfMath = math => {
        const args = (math.args || []).map(readLcfValue);
        const [first = 0, second = 0] = args;
        const multiplier = Number(math.multiplier || 0);
        const clampInt32 = value => Math.max(-2147483648, Math.min(2147483647, Math.trunc(value)));
        switch (math.kind) {
          case 'pow': return Math.trunc(Math.pow(first, second));
          case 'sqrt': return (first < 0 ? -1 : 1) * Math.trunc(Math.sqrt(Math.abs(first)) * multiplier);
          case 'sin': case 'cos': {
            const angle = second === 0 ? Math.fround(first) : Math.fround(Math.fround(first) / Math.fround(second));
            const radians = Math.fround(angle * Math.PI / 180);
            const trig = math.kind === 'sin' ? Math.sin(radians) : Math.cos(radians);
            return Math.trunc(Math.fround(Math.fround(trig) * Math.fround(multiplier)));
          }
          case 'atan2': return Math.trunc(Math.atan2(first, second) * 180 / Math.PI * multiplier);
          case 'min': return Math.min(first, second);
          case 'max': return Math.max(first, second);
          case 'abs': return Math.abs(first);
          case 'binary': {
            let value;
            switch (Number(math.operation)) {
              case 1: value = first + second; break;
              case 2: value = first - second; break;
              case 3: value = first * second; break;
              case 4: value = second === 0 ? first : Math.trunc(first / second); break;
              case 5: value = second === 0 ? 0 : first % second; break;
              case 6: value = first | second; break;
              case 7: value = first & second; break;
              case 8: value = first ^ second; break;
              case 9: value = first << second; break;
              case 10: value = first >>> second; break;
              default: console.warn('MWGP LCF binary operand has an unsupported operation; reading 0', math); return 0;
            }
            return clampInt32(value);
          }
          case 'ternary': {
            const [third = 0, fourth = 0] = args.slice(2);
            const matches = [first === second, first >= second, first <= second, first > second, first < second, first !== second][Number(math.operation)];
            return matches ? third : fourth;
          }
          case 'lerp': {
            const [start = 0, end = 0, numerator = 0, denominator = 0] = args;
            if (!denominator) return start;
            const delta = BigInt(Math.trunc(end)) - BigInt(Math.trunc(start));
            return Number(BigInt(Math.trunc(start)) + delta * BigInt(Math.trunc(numerator)) / BigInt(Math.trunc(denominator)));
          }
          case 'arraySum': case 'arrayMin': case 'arrayMax': {
            const start = Math.trunc(first), length = Math.max(0, Math.trunc(second));
            if (!length) return 0;
            let value = math.kind === 'arrayMin' ? Infinity : math.kind === 'arrayMax' ? -Infinity : 0;
            for (let offset = 0; offset < length; offset++) {
              const item = Number(state.game.variable(String(start + offset)) || 0);
              if (math.kind === 'arraySum') value += item;
              else if (math.kind === 'arrayMin') value = Math.min(value, item);
              else value = Math.max(value, item);
            }
            return math.kind === 'arraySum' ? clampInt32(value) : value;
          }
          default: console.warn('MWGP LCF math operand is unsupported; reading 0', math); return 0;
        }
      };
      const operand = operandSpec?.lcfMath !== undefined
        ? evaluateLcfMath(operandSpec.lcfMath)
        : operandSpec?.lcfRandom !== undefined
          ? (() => {
            const [first, second] = (operandSpec.lcfRandom || []).map(readLcfValue);
            const low = Math.min(first, second), high = Math.max(first, second);
            return Math.floor(Math.random() * (high - low + 1)) + low;
          })()
        : operandSpec?.lcfExpression !== undefined
          ? evaluateLcfExpression(operandSpec.lcfExpression)
        : operandSpec?.variable !== undefined
        ? Number(state.game.variable(String(operandSpec.variable)) || 0)
        : operandSpec?.variableVariable !== undefined
          ? Number(state.game.variable(String(state.game.variable(String(operandSpec.variableVariable)))) || 0)
        : operandSpec?.switch !== undefined
          ? state.game.switch(String(operandSpec.indirect ? state.game.variable(String(operandSpec.switch)) : operandSpec.switch)) ? 1 : 0
        : operandSpec?.random
          ? Math.floor(Math.random() * (Number(operandSpec.random[1]) - Number(operandSpec.random[0]) + 1)) + Number(operandSpec.random[0])
          : operandSpec?.gameData
          ? operandSpec.gameData.kind === 'midiTicks'
            ? Number(await this.audio?.midiTicks('bgm') || 0)
            : resolveGameDataOperand(this.rpgExtra, { playerX: this.mover?.x ?? 0, playerY: this.mover?.y ?? 0, mapId: Number(mapEntry?.id) ?? 0, itemKinds: project.itemKinds, eventData: (id, sub) => this.eventData(id, sub), actorStat: (id, sub) => this.actorStat(id, sub), enemyStat: (index, sub) => this.enemyStat(index, sub), partyActorStat: (index, sub) => this.partyActorStat(index, sub) }, resolveGameData(operandSpec.gameData))
        : operandSpec?.script
          ? await this.evalScriptOperand(operandSpec.script, state)
          : Number(operandSpec?.value ?? operandSpec ?? 0);
      let range = Array.isArray(spec.targetRange) ? spec.targetRange.map(Number) : null;
      if (Array.isArray(spec.targetRangeVariables)) range = spec.targetRangeVariables
        .map(id => Number(state.game.variable(String(state.game.variable(String(id)))) || 0));
      if (range) { if (range[0] > range[1]) range.reverse(); if (range[0] < 1) return; }
      const indirectTarget = spec.targetVariable !== undefined
        ? Number(state.game.variable(String(state.game.variable(String(spec.targetVariable)))) || 0) : null;
      if (indirectTarget !== null && indirectTarget < 1) return;
      const rubySemantics = spec.semantics === 'ruby';
      const first = range ? range[0] : 0, last = range ? range[1] : 0;
      for (let id = first; id <= last; id++) {
        const target = range ? String(id) : String(indirectTarget ?? spec.target);
        const current = Number(state.game.variable(target) || 0);
        const value = spec.operation === 'set' ? operand
          : spec.operation === 'add' ? current + operand
            : spec.operation === 'subtract' ? current - operand
              : spec.operation === 'multiply' ? current * operand
                : spec.operation === 'divide' ? (rubySemantics ? rubyDivide(current, operand) : operand === 0 ? 0 : current / operand)
                : spec.operation === 'modulo' ? (rubySemantics ? rubyModulo(current, operand) : operand === 0 ? 0 : current % operand)
                  : spec.operation === 'bitOr' ? current | operand
                    : spec.operation === 'bitAnd' ? current & operand
                      : spec.operation === 'bitXor' ? current ^ operand
                        : spec.operation === 'shiftLeft' ? current << operand
                          : spec.operation === 'shiftRight' ? (current >>> operand) | 0 : current;
        state.game.setVariable(target, value);
      }
    }
    async evalScriptOperand(script, state) {
      // Control Set > Script: the raw eval result (not a truthiness test), so
      // strings assign as strings exactly like the engine's operateVariable.
      // Failures read as 0 with a loud warning, matching the engine's catch
      // (which resets the variable to 0) instead of aborting the event.
      try {
        const value = script?.async && this.rgss.evaluateValueAsync ? await this.rgss.evaluateValueAsync(script, state, this.currentEvent) : this.rgss.evaluateValue(script, state, this.currentEvent);
        return value ?? 0;
      } catch (error) {
        console.warn('MWGP script operand failed and read as 0', script?.source ?? script, error);
        return 0;
      }
    }
    startMoveRoute(route) {
      const key = String(route.target || 'player');
      if (this.backgroundRoutes.has(key)) return undefined;
      const task = this.runMoveRoute(route.target, route.steps, route)
        .catch(error => console.error(`MWGP background movement route failed for ${key}`, error))
        .finally(() => this.backgroundRoutes.delete(key));
      this.backgroundRoutes.set(key, task);
      return undefined;
    }
    setRouteOption(route) {
      const target = String(route?.target || 'player');
      const current = this.routeOptions.get(target) || {};
      const option = String(route.option);
      let value = route.value;
      if (route.delta !== undefined) {
        // Relative speed/frequency (2000/2003 move commands 28-31): speed runs 1-6 (default 4), frequency 1-8 (default 3).
        const [base, max] = option === 'speed' ? [4, 6] : [3, 8];
        value = Math.min(max, Math.max(1, Number(current[option] ?? base) + Number(route.delta)));
      }
      this.routeOptions.set(target, { ...current, [option]: value });
      if (option === 'speed' && target === 'player') this.playerRouteSpeed = Number(value);
      if (option === 'layer') this.refreshEventSprites();
    }
    eventLayerOffset(event) {
      const layer = this.routeOptions.get(`event:${event.id}`)?.layer;
      return layer === 0 ? -500 : layer === 2 ? 500 : 0;
    }
    movementAction(state, spec) {
      const value = operand => operand?.variable !== undefined
        ? Number(state.game.variable(String(operand.variable)) || 0) : Number(operand?.value || 0);
      const id = Math.trunc(value(spec.target));
      const target = id === 10001 ? 'player' : id === 0 || id === 10005 ? (this.currentEvent ? `event:${this.currentEvent.id}` : 'self') : `event:${id}`;
      const parameter = spec.parameter === undefined ? 0 : value(spec.parameter);
      switch (spec.action) {
        case 'SetMoveSpeed': this.setRouteOption({ target, option: 'speed', value: Math.max(1, Math.min(6, parameter)) }); break;
        case 'SetMoveFrequency': this.setRouteOption({ target, option: 'frequency', value: Math.max(1, Math.min(8, parameter)) }); break;
        case 'SetTransparency': this.setTransparent({ target, value: parameter !== 0 }); break;
        case 'SetFacingLocked': this.setRouteOption({ target, option: 'directionFix', value: parameter !== 0 }); break;
        case 'SetLayer':
          if (target === 'player' || ![0, 1, 2].includes(parameter)) { this.unsupportedCommand('movementAction', spec); break; }
          this.setRouteOption({ target, option: 'layer', value: parameter });
          break;
        case 'SetAnimationType': {
          if (![0, 1, 2, 3].includes(parameter)) { this.unsupportedCommand('movementAction', spec); break; }
          this.setRouteOption({ target, option: 'walkAnimation', value: parameter === 0 || parameter === 1 });
          this.setRouteOption({ target, option: 'stepAnimation', value: parameter === 2 });
          this.setRouteOption({ target, option: 'directionFix', value: parameter === 1 || parameter === 3 });
          break;
        }
        case 'StopMovement': {
          for (const route of [...this.activeRoutes]) if (route.key === target) { this.activeRoutes.delete(route); route.resolve(); }
          this.backgroundRoutes?.delete(target);
          break;
        }
        case 'Event2Event': case 'FaceTowards': case 'FaceAway': {
          const secondId = Math.trunc(parameter);
          const secondTarget = secondId === 10001 ? 'player' : secondId === 0 || secondId === 10005 ? (this.currentEvent ? `event:${this.currentEvent.id}` : 'self') : `event:${secondId}`;
          const entity = key => {
            if (key === 'player') return { x: this.mover?.x ?? position.x, y: this.mover?.y ?? position.y, get facing() { return this._facing; }, set facing(value) { this._facing = value; } };
            const eventId = key === 'self' ? String(this.currentEvent?.id ?? '') : key.startsWith('event:') ? key.slice(6) : '';
            return (mapEntry?.mwgEvents || []).find(item => String(item.id) === eventId) || null;
          };
          const first = entity(target), second = entity(secondTarget);
          if (!first || !second) { console.warn(`MWGP ${spec.action}: movement target is unavailable`, target, secondTarget); break; }
          if (spec.action === 'Event2Event') { first.x = second.x; first.y = second.y; first.facing = second.facing || 'down'; }
          else {
            const dx = second.x - first.x, dy = second.y - first.y;
            first.facing = facingOf(dx, dy);
            if (spec.action === 'FaceAway') first.facing = facingOf(-dx, -dy);
          }
          if (target === 'player') {
            this.facing = first.facing;
            if (this.mover) { this.mover.x = first.x; this.mover.y = first.y; this.mover.facing = first.facing; }
            position.x = first.x; position.y = first.y;
          } else if (target.startsWith('event:')) {
            const moving = this.eventMovers.get(String(target.slice(6)));
            if (moving) { moving.x = first.x; moving.y = first.y; moving.facing = first.facing; }
          }
          this.refreshEventSprites();
          break;
        }
        case 'SetFlying': case 'ChangeCharset/actor1':
          this.unsupportedCommand('movementAction', spec);
          break;
        default: this.unsupportedCommand('movementAction', spec);
      }
    }
    // 2000/2003 Control Variables > Event data: map id, position, facing (8 up, 6 right, 2 down, 4 left) and the position on
    // the screen in the engine's 16-pixel tiles (x at the middle of the tile, y at its foot).
    eventData(id, sub) {
      let vehicleName = null;
      if (id !== 'player' && id !== 'self') {
        const specialId = Number(id);
        if (specialId === 10001) id = 'player';
        else if (specialId === 0 || specialId === 10005) id = 'self';
        else if (specialId >= 10002 && specialId <= 10004) {
          vehicleName = ['boat', 'ship', 'airship'][specialId - 10002];
          id = `vehicle:${vehicleName}`;
        }
      }
      const event = id === 'player' ? { x: this.mover?.x ?? position.x, y: this.mover?.y ?? position.y, facing: this.facing }
        : vehicleName ? this.rpgExtra?.vehicles?.[vehicleName] ? { ...this.rpgExtra.vehicles[vehicleName], facing: this.activeVehicle === vehicleName ? this.facing : Number(this.rpgExtra.vehicles[vehicleName].facing || 2) } : null
        : id === 'self' ? this.currentEvent : (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === String(id));
      if (!event) return 0;
      if (sub === 0) {
        if (vehicleName) return Number(event.mapId || 0);
        if (project.source?.engine === 'rpg-maker-2000' && id !== 'player') return 0;
        return Number(event.mapId ?? mapEntry?.id) || 0;
      }
      if (sub === 1) return event.x;
      if (sub === 2) return event.y;
      if (sub === 3) return Number.isFinite(Number(event.facing)) && Number(event.facing) !== 0
        ? Number(event.facing) : ({ up: 8, right: 6, down: 2, left: 4 }[event.facing || 'down'] || 2);
      const world = this.camera?.world || this.stage;
      const unit = tileSize * (world?.scale?.x || 1);
      return Math.round(sub === 4 ? ((world?.x || 0) / unit + event.x + 0.5) * 16 : ((world?.y || 0) / unit + event.y + 1) * 16);
    }
    // 2000/2003 Control Variables > Hero (kind 5): level, exp, current/max HP/MP,
    // parameters and equipment ids — like the engine's ControlVariables::Actor.
    actorStat(id, sub) {
      const actor = project.database?.actors?.[Number(id)];
      if (!actor) { console.warn(`MWGP actor operand names unknown actor ${id}; reading 0`); return 0; }
      const record = this.actorRecord(id);
      const klass = project.database?.classes?.[Number(actor?.classId)];
      const level = Math.max(1, Number(record.level || 1));
      switch (Number(sub)) {
        case 0: return level;
        case 1: return Number(record.exp ?? expForLevel(klass, level));
        case 2: return Number(record.hp ?? 0);
        case 3: return Number(record.mp ?? 0);
        case 4: return Number(record.maxHp ?? 0);
        case 5: return Number(record.maxMp ?? 0);
        case 6: case 7: case 8: case 9: return Number(actorParamBase(actor, klass, { 6: 2, 7: 3, 8: 4, 9: 6 }[Number(sub)], level) || 0);
        case 10: case 11: case 12: case 13: case 14: return Number(record.equips?.[String(Number(sub) - 9)]?.id || 0);
        case 15: return Number(id);
        case 16: return Number(this.battleActors?.find(battler => Number(battler.actorId) === Number(id))?.atbGauge || 0);
        case 17: return level >= Number(actor.maxLevel || 99) ? -1 : Number(expForLevel(klass, level));
        default: console.warn(`MWGP actor operand sub ${sub} has no player equivalent; reading 0`); return 0;
      }
    }
    // RM2003 Control Variables > Enemy (kind 8), from the active troop runner.
    enemyStat(index, sub) {
      const enemy = this.battleEnemies?.[Number(index)];
      if (!enemy) { console.warn(`MWGP enemy operand names unknown troop member ${index}; reading 0`); return 0; }
      switch (Number(sub)) {
        case 0: return Number(enemy.hp || 0);
        case 1: return Number(enemy.mp || 0);
        case 2: return Number(enemy.mhp || 0);
        case 3: return Number(enemy.mmp || 0);
        case 4: return Number(enemy.atk || 0);
        case 5: return Number(enemy.def || 0);
        case 6: return Number(enemy.mat || 0);
        case 7: return Number(enemy.agi || 0);
        case 8: return Number(enemy.member?.enemyId ?? enemy.source?.id ?? 0);
        case 9: return Number(enemy.atbGauge || 0);
        default: return 0;
      }
    }
    partyActorStat(index, sub) {
      const actorId = this.rpgExtra.party?.[Number(index)];
      if (actorId === undefined) { console.warn(`MWGP party-member operand names unknown member ${index}; reading 0`); return 0; }
      return this.actorStat(actorId, sub);
    }
    // 2000/2003 Key Input Processing (CommandKeyInputProc / KeyInputState.CheckInput): the value of the key asked for goes to the
    // variable - arrows 1-4 (down, left, right, up), decision 5, cancel 6, shift 7, digits 10-19, operators 20-24. Without
    // waiting it reads the keys held now; waiting it clears the variable, resets the triggers and waits for a fresh press, and
    // a timed command stores the wait in tenths of a second.
    async keyInput(state, spec) {
      const input = mwg.Input, keys = spec.keys || {};
      const check = action => (spec.wait ? input.justPressed(action) : input.isDown(action));
      const poll = () => {
        if (keys.operators) for (let i = 4; i >= 0; i--) if (check(`rm2kOperator${i}`)) return 20 + i;
        if (keys.numbers) for (let i = 9; i >= 0; i--) if (check(`rm2kDigit${i}`)) return 10 + i;
        if (keys.shift && check('dash')) return 7;
        if (keys.cancel && check('rm2kCancel')) return 6;
        if (keys.decision && check('confirm')) return 5;
        for (const [name, value, action] of [['up', 4, 'up'], ['right', 3, 'right'], ['left', 2, 'left'], ['down', 1, 'down']]) if (keys[name] && check(action)) return value;
        return 0;
      };
      if (!spec.wait) { state.game.setVariable(spec.variable, poll()); return; }
      state.game.setVariable(spec.variable, 0);
      await new Promise(resolve => requestAnimationFrame(resolve));   // RPG_RT always waits one frame: held keys do not count
      let frames = 0;
      while (!this.disposed) {
        const key = poll();
        if (key) {
          state.game.setVariable(spec.variable, key);
          if (spec.timeVariable !== undefined) state.game.setVariable(spec.timeVariable, Math.floor(frames * 10 / 60));
          return;
        }
        frames++;
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    }
    // 2000/2003 Halt All Movement: every running route (the player's and the events') ends where it stands.
    haltMovement() {
      for (const route of [...this.activeRoutes]) { this.activeRoutes.delete(route); route.resolve(); }
    }
    setRouteThrough(route) {
      this.routeThrough.set(String(route.target || 'player'), route.value === true);
    }
    refreshPartyVisuals({ refreshLeader = true } = {}) {
      if (refreshLeader) {
        const leaderId = Number(this.rpgExtra.party?.[0] || 0);
        const leader = leaderId ? project.database?.actors?.[leaderId] : null;
        const record = leaderId ? this.actorRecord(leaderId) : null;
        const name = String(record?.characterName ?? leader?.characterName ?? '');
        const index = Number(record?.characterIndex ?? leader?.characterIndex ?? 0);
        if (!name) {
          this.playerRouteImage = null;
          if (this.player) this.player.visible = false;
        } else {
          const image = { name, index, direction: 2, pattern: 1 };
          const sheet = eventSheets.get(name), geom = eventGeoms.get(name);
          if (sheet && geom) {
            this.setRouteImage({ target: 'player', image }, { rememberRoute: false });
            if (this.player) this.player.visible = true;
          } else console.warn(`MWGP party leader character sheet '${name}' is unavailable; keeping the current player sprite`);
        }
      }
      this.buildFollowers(this.world);
      this.updateCamera();
    }
    setRouteImage(route, { rememberRoute = true } = {}) {
      const target = String(route?.target || 'player');
      if (target === 'player') {
        const image = route?.image;
        const sheet = image?.name && eventSheets.get(image.name), geom = image?.name && eventGeoms.get(image.name);
        if (!sheet || !geom) { console.warn('MWGP movement route image asset is unavailable for the player', image); return; }
        const direction = this.mover?.facing || this.facing || 'down';
        const directionCode = { down: 2, left: 4, right: 6, up: 8 }[direction] || Number(image.direction) || 2;
        const pattern = Math.max(0, Math.min(2, Number(image.pattern ?? 1)));
        const texture = safeCharacterCell(sheet, characterCellIndex(geom, image.index, directionCode, pattern), image.name);
        const sprite = new mwg.AnimatedSprite({ texture });
        (isXp ? addXpCharacterAnimations : addCharacterAnimations)(sprite, sheet, Number(image.index) || 0, geom.big);
        sprite.play(`idle-${direction}`);
        sprite.alpha = this.activeVehicle ? 0.45 : (this.player?.alpha ?? 1);
        const size = characterPixelSize(geom, tileSize);
        sprite.width = size.w; sprite.height = size.h; sprite.tint = 0xffffff;
        const previous = this.player;
        if (previous?.parent) {
          sprite.zIndex = previous.zIndex;
          previous.parent.addChild(sprite); previous.parent.removeChild(previous); previous.destroy?.();
          this.player = sprite; this.playerSize = size;
          if (this.mover) this.mover = new mwg.Rpg.GridMover(sprite, this.mover.x, this.mover.y, { tileWidth: tileSize, tileHeight: tileSize, speed: PLAYER_MOVE_SPEED, walkAnimation: d => `walk-${d}`, idleAnimation: d => `idle-${d}` });
          this.playerRouteImage = rememberRoute ? { ...image } : null;
        }
        return;
      }
      const eventId = target.startsWith('event:') ? target.slice(6) : '';
      const event = (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === eventId);
      if (!event || !route.image?.name) { console.warn('MWGP movement route image target is unavailable', target); return; }
      event.routeImage = { ...route.image };
      this.refreshEventSprites();
    }
    async runMoveRoute(target, steps, options = {}) {
      // A route with script or transparency steps runs as segments: movement chunks through
      // the library runner, script steps through the script runtime, transparency steps applied
      // to the route's sprite, in order (and around again when the route repeats). The runner
      // itself has no such step, so a mixed route cannot be one runner.
      const segments = routeSegments(steps);
      if (segments.some(segment => segment.script || segment.transp !== undefined || segment.addMove || segment.addFace || segment.addJump || segment.addToggle || segment.addSetting || segment.addSwitch || segment.addGraphic || segment.addSound || segment.routeOption || segment.routeThrough || segment.routeImage || segment.routeSwitch || segment.sound)) {
        const generation = this.routeGeneration || 0;
        const transparentTarget = target === 'self' && this.currentEvent ? `event:${this.currentEvent.id}` : target;
        const read = operand => Math.trunc(Number(operand.variable !== undefined ? this.gameState.variable(String(operand.variable))
          : operand.variableVariable !== undefined ? this.gameState.variable(String(this.gameState.variable(String(operand.variableVariable)))) : operand.value) || 0);
        const directionStep = direction => ({
          0: { dx: 0, dy: -1 }, 1: { dx: 1, dy: 0 }, 2: { dx: 0, dy: 1 }, 3: { dx: -1, dy: 0 },
          4: { dx: 1, dy: -1 }, 5: { dx: 1, dy: 1 }, 6: { dx: -1, dy: 1 }, 7: { dx: -1, dy: -1 },
          8: { random: true }, 9: { toward: true }, 10: { away: true }, 11: { forward: true },
        })[direction];
        const facings = ['up', 'right', 'down', 'left', 'right90', 'left90', 'around', 'random', 'random', 'toward', 'away'];
        do {
          for (const segment of segments) {
            if ((this.routeGeneration || 0) !== generation) return;
            if (segment.script) await this.runScript(segment.script, { game: this.gameState });
            else if (segment.transp !== undefined) this.setTransparent({ target: transparentTarget, value: segment.transp });
            else if (segment.addMove) {
              const direction = read(segment.addMove.direction), count = read(segment.addMove.count), step = directionStep(direction);
              if (!step || count < 0 || count > 256) { console.warn('MWGP AddMoveRoute has an invalid direction or count', segment.addMove); await new Promise(resolve => requestAnimationFrame(resolve)); continue; }
              await this.runRouteSegment(target, Array.from({ length: count }, () => step), { ...options, segmented: true });
            }
            else if (segment.addFace) {
              const turn = facings[read(segment.addFace)];
              if (!turn) { console.warn('MWGP AddMoveRoute has an invalid facing', segment.addFace); await new Promise(resolve => requestAnimationFrame(resolve)); continue; }
              await this.runRouteSegment(target, [{ turn }], { ...options, segmented: true });
            }
            else if (segment.addJump) await this.runRouteSegment(target, [{ jump: { dx: read(segment.addJump.dx), dy: read(segment.addJump.dy) } }], { ...options, segmented: true });
            else if (segment.addToggle) {
              const type = read(segment.addToggle.type), enabled = read(segment.addToggle.value) !== 0;
              if (type === 1) this.setRouteOption({ target, option: 'directionFix', value: enabled });
              else if (type === 2) this.setRouteThrough({ target, value: enabled });
              else if (type === 3) this.setRouteOption({ target, option: 'walkAnimation', value: !enabled });
              else console.warn('MWGP AddMoveRoute has an unsupported toggle', segment.addToggle);
            }
            else if (segment.addSetting) {
              const type = read(segment.addSetting.type), value = read(segment.addSetting.value);
              if (type === 0) this.setRouteOption({ target, option: 'speed', value: Math.max(1, Math.min(6, value + 4)) });
              else if (type === 1) this.setRouteOption({ target, option: 'frequency', value: Math.max(1, Math.min(8, value)) });
              else if (type === 2) this.setTransparent({ target, value: value !== 0 });
              else console.warn('MWGP AddMoveRoute has an unsupported setting', segment.addSetting);
            }
            else if (segment.addSwitch) this.gameState.setSwitch(String(read(segment.addSwitch.id)), read(segment.addSwitch.value) !== 0);
            else if (segment.addGraphic) {
              const graphic = segment.addGraphic;
              const name = graphic.name?.variable !== undefined ? String(this.rpgExtra.strings?.[Math.trunc(Number(this.gameState.variable(String(graphic.name.variable))))] || '') : graphic.name?.value;
              const index = read(graphic.index);
              if (!name) console.warn('MWGP AddMoveRoute graphic name is empty', graphic);
              else this.setRouteImage({ target, image: { name, index, direction: 2, pattern: 1 } });
            }
            else if (segment.addSound) {
              const sound = segment.addSound;
              const name = sound.name?.variable !== undefined ? String(this.rpgExtra.strings?.[Math.trunc(Number(this.gameState.variable(String(sound.name.variable))))] || '') : sound.name?.value;
              if (name) this.playSound({ name, volume: read(sound.volume), pitch: read(sound.pitch), pan: read(sound.pan) });
              else console.warn('MWGP AddMoveRoute sound name is empty', sound);
            }
            else if (segment.routeOption) this.setRouteOption(segment.routeOption);
            else if (segment.routeThrough) this.setRouteThrough(segment.routeThrough);
            else if (segment.routeImage) this.setRouteImage(segment.routeImage);
            else if (segment.routeSwitch) this.gameState.setSwitch(String(segment.routeSwitch.id), segment.routeSwitch.value === true);
            else if (segment.sound) this.playSound(segment.sound);
            else await this.runRouteSegment(target, segment.steps, { ...options, segmented: true });
            // These route effects are synchronous, but RPG Maker consumes route
            // commands over map updates. Yield so repeated effect-only routes do
            // not spin forever in one JavaScript task.
            if (!segment.steps) await new Promise(resolve => requestAnimationFrame(resolve));
          }
        } while (options.repeat === true);
        return;
      }
      return this.runRouteSegment(target, steps, options);
    }
    runRouteSegment(target, steps, options = {}) {
      const isPlayer = target === 'player';
      const eventId = target === 'self' && this.currentEvent ? String(this.currentEvent.id)
        : String(target || '').startsWith('event:') ? String(target).slice(6) : null;
      const event = eventId ? (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === eventId) : null;
      if (!isPlayer && !event) { console.warn(`MWGP movement route target "${target}" is not on this map; skipping`); return Promise.resolve(); }
      // A route step aiming at "the player" (toward/away) is meaningless for the player's own route and is dropped.
      // On looping maps, give MoveRouteRunner the nearest periodic copy of the player so its directional choice
      // crosses the seam in the short direction just like Game_Character.deltaXFrom/deltaYFrom.
      const routeSteps = toRouteSteps(steps, isPlayer ? null : () => {
        let x = this.mover.x, y = this.mover.y;
        if (loopX) { if (x - mover.x > map.width / 2) x -= map.width; else if (mover.x - x > map.width / 2) x += map.width; }
        if (loopY) { if (y - mover.y > map.height / 2) y -= map.height; else if (mover.y - y > map.height / 2) y += map.height; }
        return { x, y };
      });
      if (!routeSteps.length) return Promise.resolve();
      const key = String(target);
      const mover = isPlayer ? this.mover : this.eventMover(event);
      const runner = new mwg.Rpg.MoveRouteRunner(mover, { steps: routeSteps, repeat: options.repeat === true && !options.segmented, skippable: true }, {
        // A blocked step is skipped (the runner is skippable), as the player's routes always were; Through ignores passability.
        canMove: (dx, dy) => this.routeThrough.get(key) === true || this.canStep(mover.x + dx, mover.y + dy, dx, dy)
      });
      return new Promise(resolve => this.activeRoutes.add({ runner, mover, isPlayer, event, key, resolve }));
    }
    // Map events are plain records; a route moves them through a GridMover over a bare sprite that finishes each step within
    // the frame (events have always jumped tile to tile), and the record follows the mover in updateRoutes.
    eventMover(event) {
      let mover = this.eventMovers.get(event.id);
      if (!mover) {
        mover = new mwg.Rpg.GridMover({ x: 0, y: 0 }, event.x, event.y, { tileWidth: 1, tileHeight: 1, speed: 1e6 });
        this.eventMovers.set(event.id, mover);
      }
      mover.x = event.x; mover.y = event.y;
      mover.facing = event.facing || 'down';
      return mover;
    }
    // Walking towards a door: once a transfer whose destination is fixed is within PRELOAD_DISTANCE cells, its map is built in
    // the background so the switch finds it ready.
    updatePreload(dt) {
      this.preloadTimer -= dt;
      if (this.preloadTimer > 0 || this.transferring || !this.mover) return;
      this.preloadTimer = 0.5;
      let nearest = null, nearestDistance = PRELOAD_DISTANCE + 1;
      // Only an unambiguous door counts: an event whose active page can send the player to several places says nothing about
      // where they are going.
      for (const event of mapEntry.mwgEvents) {
        const distance = Math.abs(event.x - this.mover.x) + Math.abs(event.y - this.mover.y);
        if (distance >= nearestDistance || this.erasedEvents.has(event.id)) continue;
        const targets = transferTargetsOfPage(mwg.Rpg.activePage(event, this.gameState));
        const first = targets[0];
        if (!first || Number(first.mapId) === Number(mapEntry.id) || targets.some(t => t.mapId !== first.mapId || t.x !== first.x || t.y !== first.y)) continue;
        nearest = first; nearestDistance = distance;
      }
      if (!nearest) return;
      const next = new URLSearchParams(globalThis.location?.search || '');
      next.set('map', String(nearest.mapId)); next.set('x', String(nearest.x)); next.set('y', String(nearest.y)); next.delete('tileset');
      const changed = this.rpgExtra.mapTilesets?.[String(nearest.mapId)];
      if (changed !== undefined) next.set('tileset', String(changed));
      preloadMap(next);
    }
    // The map's events as the scene holds them (positions change with movement).
    eventsOnMap() { return (mapEntry?.mwgEvents || []).map(event => ({ id: event.id, x: event.x, y: event.y })); }
    // Autonomous movement of events (the page's "Autonomous Movement"): random and approach decide a step every
    // move-time-plus-stop-time (speed and frequency; a route's Change Speed/Frequency overrides the page); a custom
    // route runs as a background route. Events hop a tile at a time and wait while anything else is happening.
    updateSelfMovement(dt) {
      if (this.dialogue || this.eventRunning || this.menuOpen || this.transferring || this.encounterBusy || !this.mover) return;
      this.selfMovement ||= new Map();
      this.customRoutes ||= new Map();
      let moved = false;
      for (const event of mapEntry?.mwgEvents || []) {
        if (this.erasedEvents.has(event.id)) continue;
        const movement = mwg.Rpg.activePage(event, this.gameState)?.movement;
        const key = `event:${event.id}`;
        if (!movement || !movement.type) { this.selfMovement.delete(event.id); continue; }
        if (movement.type === 3) {
          const page = mwg.Rpg.activePage(event, this.gameState);
          if (movement.route && this.customRoutes.get(event.id) !== page) {
            this.customRoutes.set(event.id, page);
            const steps = movement.route.steps;
            // A route made only of turns takes no time: looping it would spin, so the first fixed direction is applied once.
            if (steps.every(step => step.turn)) {
              const facing = steps.map(step => step.turn).find(direction => DIRECTION_STEPS[direction]);
              if (facing && !(this.routeOptions.get(key)?.directionFix ?? movement.directionFix)) { event.facing = facing; moved = true; }
            } else this.startMoveRoute({ ...movement.route, target: key });
          }
          continue;
        }
        if (this.activeRoutes.size && [...this.activeRoutes].some(route => route.key === key)) continue;
        const wait = (this.selfMovement.get(event.id) ?? Math.random() * 0.5) - dt;
        if (wait > 0) { this.selfMovement.set(event.id, wait); continue; }
        const options = this.routeOptions.get(key) || {};
        const speed = Number(options.speed ?? movement.speed ?? DEFAULT_SPEED), frequency = Number(options.frequency ?? movement.frequency ?? DEFAULT_FREQUENCY);
        const page = mwg.Rpg.activePage(event, this.gameState);
        const rm2k = movement.rules === 'rm2k';
        const mapGeometry = { width: map.width, height: map.height, loopX, loopY };
        const wrappedDistance = (a, b, size, loops) => {
          let distance = Math.abs(a - b);
          if (loops && size > 0) distance = Math.min(distance, size - distance);
          return distance;
        };
        const inSight = wrappedDistance(event.x, position.x, map.width, loopX) <= 12
          && wrappedDistance(event.y, position.y, map.height, loopY) <= 9;
        const directions = rm2k
          ? chooseRm2kDirections({ type: movement.type, event, player: position, facing: event.facing || 'down', inSight, map: mapGeometry })
          : chooseDirections({ type: movement.type, event, player: position, facing: event.facing || 'down', map: mapGeometry });
        const step = directions.map(direction => [direction, ...DIRECTION_STEPS[direction]]).find(([, dx, dy]) => this.eventCanStepTo(event, page, dx, dy));
        if (!step) { this.selfMovement.set(event.id, directions.length ? 0.05 : Math.max(0.05, (rm2k ? rm2kStopFrames(frequency) : stopFrames(frequency)) / 60)); continue; }
        const [direction, dx, dy] = step;
        const [wx, wy] = wrapCell(event.x + dx, event.y + dy);
        event.x = wx; event.y = wy; if (!(this.routeOptions.get(key)?.directionFix ?? movement.directionFix)) event.facing = this.tileFlagAt(event.x, event.y, TILE_FLAG_LADDER, [0, 1, 2, 3]) ? 'up' : direction; moved = true; this.eventWalkUntil ||= new Map(); this.eventWalkUntil.set(event.id, performance.now() / 1000 + (rm2k ? rm2kMoveFrames(speed) : moveFrames(speed)) / 60); this.checkEventTouch(event);
        this.selfMovement.set(event.id, rm2k ? rm2kInterval(speed, frequency, { random: movement.type === 1 }) : moveInterval(speed, frequency));
      }
      if (moved) this.refreshEventSprites();
    }
    // Game_CharacterBase.updateAnimation: an event cycles its walking pattern 0-1-2-1 while it moves (walking animation on) and
    // all the time when the page has "stepping animation"; one pattern lasts (9 - speed) * 3 frames. Otherwise it keeps the
    // pattern its page shows.
    updateEventAnimation(dt) {
      this.eventWalkUntil ||= new Map();
      this.eventAnimClock = (this.eventAnimClock || 0) + dt;
      const now = performance.now() / 1000;
      for (const entry of this.eventSprites || []) {
        const { event, sprite } = entry;
        const page = mwg.Rpg.activePage(event, this.gameState);
        const movement = page?.movement;
        const image = event.routeImage || page?.image;
        const sheet = image && eventSheets.get(image.name), geom = image && eventGeoms.get(image.name);
        if (!sheet || !geom) continue;
        const options = this.routeOptions.get(`event:${event.id}`) || {};
        const walking = (options.walkAnimation ?? movement?.walkAnime) !== false && (this.eventWalkUntil.get(event.id) || 0) > now;
        const animated = (options.stepAnimation ?? movement?.stepAnime) === true || walking;
        let pattern = image.pattern;
        if (animated) {
          const speed = Number(options.speed ?? movement?.speed ?? DEFAULT_SPEED);
          const wait = (9 - Math.min(6, Math.max(1, speed))) * 3 / 60;
          pattern = [0, 1, 2, 1][Math.floor(this.eventAnimClock / wait) % 4];
        }
        if (entry.pattern === pattern) continue;
        entry.pattern = pattern;
        const direction = event.facing ? ({ down: 2, left: 4, right: 6, up: 8 }[event.facing] || image.direction) : image.direction;
        sprite.texture = sheet.get(safeCharacterCell(sheet, characterCellIndex(geom, image.index, direction, pattern), image.name));
      }
    }
    // Whether an autonomous step of this event fits: inside the map, passable (unless the page is Through), clear of the
    // player and of other solid events.
    eventCanStepTo(event, page, dx, dy) {
      const [x, y] = wrapCell(event.x + dx, event.y + dy);
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      if (page?.through === true) return true;
      if (x === position.x && y === position.y && (page?.priorityType ?? 1) === 1) return false;
      return this.eventAllowsStep(x, y) && this.tilesAllowStep(x, y, dx, dy);
    }
    updateRoutes(dt) {
      for (const route of [...this.activeRoutes]) {
        const { runner, mover, isPlayer, event, key } = route;
        runner.update(dt);
        const fixed = this.routeOptions.get(key)?.directionFix === true;
        if (isPlayer) {
          if (!mover.isMoving) {
            // A route step that landed on a new tile counts as a step, like the
            // engine's increaseSteps on every completed player move; keyboard
            // walks count at their own landing (pendingStep) above.
            if (route.lastLanded && (route.lastLanded.x !== mover.x || route.lastLanded.y !== mover.y)) this.rpgExtra.steps = (this.rpgExtra.steps || 0) + 1;
            route.lastLanded = { x: mover.x, y: mover.y };
            position.x = mover.x; position.y = mover.y;
          }
          if (!fixed) this.facing = mover.facing;
        } else {
          mover.update(dt);
          const changed = event.x !== mover.x || event.y !== mover.y || (!fixed && event.facing !== mover.facing);
          const [wx, wy] = wrapCell(mover.x, mover.y);
          event.x = wx; event.y = wy;
          if (!fixed) event.facing = mover.facing;
          if (changed) { this.eventWalkUntil ||= new Map(); this.eventWalkUntil.set(event.id, performance.now() / 1000 + 0.3); this.refreshEventSprites(); this.checkEventTouch(event); }
        }
        if (runner.done && !mover.isMoving) { this.activeRoutes.delete(route); route.resolve(); }
      }
    }
    turnPlayer(direction) {
      const vectors = { down: [0, 1], left: [-1, 0], right: [1, 0], up: [0, -1] };
      const order = ['up', 'right', 'down', 'left'];
      const at = order.indexOf(this.facing);
      let facing = direction;
      if (direction === 'around') facing = order[(at + 2) % 4];
      else if (direction === 'left90') facing = order[(at + 3) % 4];
      else if (direction === 'right90') facing = order[(at + 1) % 4];
      else if (direction === 'random') facing = order[Math.floor(Math.random() * 4)];
      // toward/away are degenerate for a player-target route (the target is the
      // player itself), so the facing is kept.
      else if (direction === 'toward' || direction === 'away') facing = this.facing;
      const vector = vectors[facing];
      if (vector) { this.facing = facing; this.mover?.turnTo(...vector); }
    }
    turnRoute(route) {
      if (!route || route.target === 'player') { this.turnPlayer(route?.direction || route); return; }
      const eventId = String(route.target || '').startsWith('event:') ? String(route.target).slice(6) : '';
      const event = (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === eventId);
      if (event) { event.facing = route.direction; this.refreshEventSprites(); }
    }
    presentScroll(scroll) {
      // MV scrolls lines upward full-screen; the widget has no scroller, so the
      // honest equivalent is a centered box that reveals and auto-advances at
      // the converted speed. noFast (disallow skip) has no widget equivalent —
      // manual confirm still advances — so only the timing is preserved.
      const speed = Math.max(1, scroll.speed) * 20;
      const hold = scroll.text.length / speed + 2;
      return new Promise(resolve => {
        this.dialogue = true;
        const box = createDialogueBox(mwg, { width: Math.max(320, game.width - 48), height: this.messageBoxHeight('scroll'), pages: [{ text: this.resolveEscapeCodes(scroll.text) }], speed, autoAdvance: hold, dims: !isXp && this.messageOptions.frame === 1, anchor: this.messageAnchor(), onDone: () => { this.windows.pop(); this.dialogue = null; this.confirmLock = true; this.confirmLockUntil = performance.now() + 180; resolve(); } });
        this.windows.push(box);
      });
    }
    // Pictures live in mwg's PictureLayer, addressed by name; the name is the RPG Maker picture id.
    // MV/MZ draw pictures in id order (Spriteset_Base creates a Sprite_Picture for every slot up to
    // maxPictures), so the layer's zIndex is the id there; XP and 2000/2003 draw them in show order,
    // which is the layer's insertion order. `Picture` carries the real RGSS/MV tone (a per-channel
    // offset plus a gray desaturation, applied as a colour matrix) instead of a multiply wash, and
    // registers the XP `subtract` blend mode on first use.
    picture(id) { return this.pictures.get(String(id)); }
    pictureBlendMode(value) {
      // Game_Picture.blendMode is 0 normal / 1 additive / 2 multiply / 3 screen; XP, VX, Ace and
      // 2000/2003 instead use the RGSS blend types 0 normal / 1 addition / 2 subtraction.
      return ((isRgssAssets || is2k3 ? PICTURE_BLEND_MODES_RGSS : PICTURE_BLEND_MODES)[Number(value) || 0]) || 'normal';
    }
    pictureOptions(options) {
      // MV/MZ stack by picture id; the RGSS engines keep the order pictures were shown in, so the
      // zIndex is left undefined there (Picture.moveTo applies it only when it is set).
      return isRgssAssets || is2k3 ? { ...options, zIndex: undefined } : options;
    }
    showPicture(picture) {
      const texture = pictureTextures.get(picture.name);
      if (!texture) return;
      // A fresh Show Picture resets every piece of state, including the tone and the rotation speed.
      this.cancelPictureTween(picture.id);
      const origin = picture.origin === 1 ? 0.5 : 0;
      const sprite = this.pictures.show(String(picture.id), this.pictureOptions({
        texture, x: picture.x, y: picture.y, originX: origin, originY: origin,
        scaleX: picture.scaleX / 100, scaleY: picture.scaleY / 100,
        alpha: picture.opacity / 255, rotation: 0,
        blendMode: this.pictureBlendMode(picture.blendMode),
        zIndex: Number(picture.id),
      }));
      sprite.setTone(null);
      sprite.pictureRotateSpeed = 0;
      sprite.mwgpCanvas = null;   // a Maniac Edit Picture starts again from the fresh art
    }
    erasePicture(id) {
      this.cancelPictureTween(id);
      this.pictures.erase(String(id));
    }
    cancelPictureTween(id, slot = null) {
      // A replaced tween must release its waiter: MV lets the new command take
      // over, it never leaves the old wait hanging. One slot per animated property group, like
      // Game_Picture's own targets: a Move Picture never undoes the tone a Tint Picture is easing.
      const slots = this.pictureTweens.get(id);
      if (!slots) return;
      for (const key of slot ? [slot] : ['move', 'tone']) {
        const tween = slots[key];
        if (!tween) continue;
        delete slots[key];
        tween.resolve?.();
      }
      if (!slots.move && !slots.tone) this.pictureTweens.delete(id);
    }
    startPictureTween(id, slot, from, to, duration, resolve) {
      this.cancelPictureTween(id, slot);
      const slots = this.pictureTweens.get(id) || {};
      this.pictureTweens.set(id, slots);
      slots[slot] = { from, to, duration, elapsed: 0, resolve };
    }
    // The state a picture tween interpolates: placement, scale, opacity and the tone, which the
    // layer applies per picture. `tone` is the MV [red, green, blue, gray] quadruple.
    pictureVisual(sprite) {
      const tone = sprite?.tone || {};
      return {
        x: sprite?.x ?? 0, y: sprite?.y ?? 0,
        scaleX: (sprite?.scale?.x ?? 1) * 100, scaleY: (sprite?.scale?.y ?? 1) * 100,
        opacity: (sprite?.alpha ?? 1) * 255,
        tone: [tone.red || 0, tone.green || 0, tone.blue || 0, tone.gray || 0],
      };
    }
    applyPictureVisual(sprite, visual) {
      sprite.x = visual.x; sprite.y = visual.y;
      sprite.scale.set(visual.scaleX / 100, visual.scaleY / 100);
      sprite.alpha = visual.opacity / 255;
      const [red, green, blue, gray] = visual.tone;
      sprite.setTone(red || green || blue || gray ? { red, green, blue, gray } : null);
    }
    movePicture(command) {
      const sprite = this.picture(command.id);
      if (sprite && command.blendMode !== undefined) sprite.setBlendMode(this.pictureBlendMode(command.blendMode));
      const target = { x: command.x, y: command.y, scaleX: command.scaleX, scaleY: command.scaleY, opacity: command.opacity };
      // MV still blocks the full duration on wait even when the picture is gone.
      if (!sprite || !(command.duration > 0)) {
        if (sprite) this.applyPictureVisual(sprite, { ...this.pictureVisual(sprite), ...target });
        return command.wait ? new Promise(resolve => setTimeout(resolve, Math.max(0, command.duration) * 1000)) : Promise.resolve();
      }
      return new Promise(resolve => {
        this.startPictureTween(command.id, 'move', this.pictureVisual(sprite), target, command.duration, command.wait ? resolve : null);
        if (!command.wait) resolve();
      });
    }
    tintPicture(command) {
      const sprite = this.picture(command.id);
      const target = { tone: (command.tone || [0, 0, 0, 0]).map(value => Number(value) || 0) };
      if (!sprite || !(command.duration > 0)) {
        if (sprite) this.applyPictureVisual(sprite, { ...this.pictureVisual(sprite), tone: target.tone });
        return command.wait ? new Promise(resolve => setTimeout(resolve, Math.max(0, command.duration) * 1000)) : Promise.resolve();
      }
      return new Promise(resolve => {
        this.startPictureTween(command.id, 'tone', this.pictureVisual(sprite), target, command.duration, command.wait ? resolve : null);
        if (!command.wait) resolve();
      });
    }
    updatePictures(dt) {
      for (const sprite of this.pictures.container.children) if (sprite.pictureRotateSpeed) sprite.rotation += sprite.pictureRotateSpeed * dt;
      for (const [id, slots] of this.pictureTweens) {
        const sprite = this.picture(id);
        for (const key of ['move', 'tone']) {
          const tween = slots[key];
          if (!tween) continue;
          tween.elapsed += dt;
          const t = tween.duration > 0 ? Math.min(1, tween.elapsed / tween.duration) : 1;
          if (sprite) {
            // Start from the live picture state so the two slots never undo each other.
            const visual = this.pictureVisual(sprite);
            const mix = (from, to) => from + (to - from) * t;
            if (key === 'move') for (const field of ['x', 'y', 'scaleX', 'scaleY', 'opacity']) visual[field] = mix(tween.from[field], tween.to[field]);
            else visual.tone = tween.to.tone.map((to, index) => Math.round(mix(tween.from.tone[index], to)));
            this.applyPictureVisual(sprite, visual);
          }
          if (t >= 1) { delete slots[key]; tween.resolve?.(); }
        }
        if (!slots.move && !slots.tone) this.pictureTweens.delete(id);
      }
    }
    installParallax(spec, url) {
      if (this.parallax) { this.stage.removeChild(this.parallax); this.parallax.destroy?.(); this.parallax = null; }
      this.parallaxState = { name: String(spec.name || ''), loopX: spec.loopX === true, loopY: spec.loopY === true, sx: Number(spec.sx || 0), sy: Number(spec.sy || 0), driftX: 0, driftY: 0 };
      if (!url) return;
      this.parallax = new mwg.TiledSprite({ texture: mwg.Resources.texture(url), width: game.width, height: game.height });
      if (this.stage.addChildAt) this.stage.addChildAt(this.parallax, 0); else this.stage.addChild(this.parallax);
    }
    // 284 Change Parallax. The image loads on demand; an empty name removes the layer.
    async changeParallax(spec) {
      if (isXp || !mwg.TiledSprite) return;
      const url = parallaxUrlFor(spec.name);
      if (spec.name && !url) { console.warn(`MWGP parallax '${spec.name}' needs decoded parallax art (convert with --copy-assets)`); return; }
      if (url) { try { await loadResource(url); } catch { console.warn(`MWGP parallax image is missing: ${spec.name}`); return; } }
      this.installParallax(spec, url);
    }
    // Game_Map.parallaxOx: the image drifts at half the map's scroll when it loops (all of it when the name starts
    // with '!'), plus the configured speed; without a loop flag it stays fixed to the screen.
    updateParallax(dt) {
      const state = this.parallaxState;
      if (!this.parallax || !state) return;
      if (state.loopX) state.driftX += state.sx * 0.625 * dt;
      if (state.loopY) state.driftY += state.sy * 0.625 * dt;
      const scrollTX = (this.camera ? -(this.world?.x || 0) : -(this.tileMap?.x || 0)) / tileSize;
      const scrollTY = (this.camera ? -(this.world?.y || 0) : -(this.tileMap?.y || 0)) / tileSize;
      const zero = state.name.startsWith('!');
      this.parallax.tilePosition = { x: tileOrigin(state.loopX, zero, scrollTX, state.driftX, tileSize), y: tileOrigin(state.loopY, zero, scrollTY, state.driftY, tileSize) };
    }
    // ---- audio (BGM/BGS/ME/SE): thin wrappers over the AudioManager -------------------
    applyMapAudio() {
      const track = entry => ({ name: entry?.name || '', volume: entry?.volume ?? 90, pitch: entry?.pitch ?? 100, pan: entry?.pan ?? 0 });
      if (map.autoplayBgm !== false && map.bgm) this.audio.playBgm(track(map.bgm));
      if (map.autoplayBgs === true && map.bgs) this.audio.playBgs(track(map.bgs));
    }
    playSound(sound) { this.audio?.playSe(sound); }
    stopSound() { this.audio?.stopSe(); }
    playTrack(kind, track) { if (kind === 'bgs') this.audio?.playBgs(track); else this.audio?.playBgm(track); }
    saveBgm(both = false) {
      // MV's Save BGM memorizes the BGM; XP's Memorize BGM/BGS memorizes both.
      this.audio?.saveBgm();
      if (both) this.audio?.saveBgs();
    }
    resumeBgm(both = false) {
      this.audio?.replayBgm();
      if (both) this.audio?.replayBgs();
    }
    playMe(me) { this.audio?.playMe(me); }
    unimplementedScene(scene) {
      console.warn(`MWGP open-${scene} has no player scene; the menu/save UI does not exist outside RPG Maker`);
    }
    // The full menu (Item / Skill / Equip / Status / Save / Options / Game End, src/player/menu.js) when the project
    // has the MV/MZ database; the small Save/Close box below otherwise (XP conversions carry no database).
    // Window_MapName: the map's display name fades in across the top on a transfer or a new game, holds for about two
    // and a half seconds, and fades out. Command 281 can switch it off; the menu and a battle close it.
    showMapName(arrival) {
      const name = String(mapEntry?.data?.displayName || '');
      if (!name || (arrival !== 'transfer' && arrival !== 'new') || this.rpgExtra.system?.mapNameDisplay === false) return;
      this.hideMapName();
      const width = 360, height = 36;
      const band = new mwg.TintedSprite({ texture: gradientTexture(mwg) });
      band.width = width; band.height = height;
      const label = new mwg.Label(name);
      label.x = Math.max(0, (width - label.width) / 2); label.y = Math.max(0, (height - label.height) / 2);
      const box = new mwg.Container2D();
      box.addChild(band);
      box.addChild(label);
      box.alpha = 0;
      this.stage.addChild(box);
      this.mapName = { box, frames: 0 };
    }
    updateMapName(dt) {
      const map = this.mapName;
      if (!map) return;
      map.frames += dt * 60;
      // Fade in over 16 frames, hold, fade out over 16 frames from frame 166 (the window's +16 steps and 150-frame hold).
      const fadeIn = Math.min(1, map.frames / 16);
      const fadeOut = Math.max(0, 1 - Math.max(0, map.frames - 166) / 16);
      map.box.alpha = Math.min(fadeIn, fadeOut);
      if (map.frames >= 182) this.hideMapName();
    }
    hideMapName() {
      if (!this.mapName) return;
      this.mapName.box.removeFromParent?.();
      this.mapName.box.destroy?.({ children: true });
      this.mapName = null;
    }
    async openMenu() {
      this.hideMapName();
      const database = project.database || {};
      if (!(database.actors && database.classes && database.items && database.skills)) return this.openSimpleMenu();
      if (this.menuOpen) return undefined;
      this.menuOpen = true;
      const menuCommonEvents = [];
      try {
        if (!this.rpgExtra.party?.length) { const fallbackActor = findPlayerActor(project); if (fallbackActor) this.rpgExtra.party = [fallbackActor]; }
        const party = [...(this.rpgExtra.party || [])];
        const records = Object.fromEntries(party.map(id => [id, this.actorRecord(id)]));
        const present = request => this.presentDialogue(request);
        const menuState = { gold: this.rpgExtra.gold || 0 };
        await runMenu({
          database, records, party, items: this.rpgExtra.items, weapons: this.rpgExtra.weapons ||= {}, armors: this.rpgExtra.armors ||= {}, gold: menuState.gold, present,
          variable: key => this.gameState.variable(String(key)),
          hooks: {
            listOrder: (className, entries) => this.rgss?.listHook?.(className, entries),
            commonEvent: eventId => menuCommonEvents.push(Number(eventId)),
            maxBattleMembers: this.maxBattleMembers(),
            formation: this.rpgExtra.system?.formationAccess === false ? null : { get: () => this.rpgExtra.formation || 'default', set: name => { this.rpgExtra.formation = name; } },
            save: this.rpgExtra.system?.saveAccess === false ? null : async () => { const slot = await this.pickSlot(present, { forSave: true }); if (slot) this.saveGame(slot); return Boolean(slot); },
            load: this.savedSlots().size ? async () => { const slot = await this.pickSlot(present, { forSave: false }); if (slot) this.loadGame(slot); } : null,
            options: () => this.optionsMenu(present),
            toTitle: () => { try { this.saves.delete('runtime-transition'); } catch { /* headless */ } const url = new URL(globalThis.location.href); url.search = ''; url.searchParams.set('id', new URLSearchParams(globalThis.location.search).get('id') || ''); globalThis.location.href = url.toString(); }
          }
        });
        this.rpgExtra.party = party;   // the Formation screen reorders it in place
      } finally { this.menuOpen = false; this.confirmLock = true; this.confirmLockUntil = performance.now() + 180; }
      for (const eventId of menuCommonEvents) await this.runCommonEvent(eventId);
      return 'close';
    }
    // ConfigManager-style options that persist across sessions (localStorage), shared with the title screen.
    playerOptions() {
      if (this._playerOptions) return this._playerOptions;
      let saved = {};
      try { saved = JSON.parse(globalThis.localStorage?.getItem('mwgp.options') || '{}') || {}; } catch { saved = {}; }
      this._playerOptions = { alwaysDash: saved.alwaysDash === true, commandRemember: saved.commandRemember === true };
      return this._playerOptions;
    }
    setPlayerOption(key, value) {
      this.playerOptions()[key] = value;
      try { globalThis.localStorage?.setItem('mwgp.options', JSON.stringify(this._playerOptions)); } catch { /* storage unavailable */ }
    }
    // Options: the audio mixer (master / BGM / BGS / ME / SE, cycling 0-100 %, plus mute) and Always Dash.
    async optionsMenu(present) {
      if (!this.audio) {
        const pickDash = createPicker(present, project.database?.system?.terms);
        for (;;) { const entry = await pickDash('Options', [{ kind: 'alwaysDash', label: `Always Dash: ${this.playerOptions().alwaysDash ? 'on' : 'off'}` }]); if (!entry) return; this.setPlayerOption('alwaysDash', !this.playerOptions().alwaysDash); }
      }
      const pick = createPicker(present, project.database?.system?.terms);
      const rows = [['master', 'Master'], ['bgm', project.database?.system?.terms?.messages?.bgmVolume || 'BGM Volume'], ['bgs', project.database?.system?.terms?.messages?.bgsVolume || 'BGS Volume'], ['me', project.database?.system?.terms?.messages?.meVolume || 'ME Volume'], ['se', project.database?.system?.terms?.messages?.seVolume || 'SE Volume']];
      for (;;) {
        const entry = await pick('Options', [...rows.map(([kind, label]) => ({ kind, label: `${label}: ${Math.round(this.audio.volumes[kind] * 100)}%` })), { kind: 'mute', label: `Mute: ${this.audio.volumes.muted ? 'on' : 'off'}` }, { kind: 'alwaysDash', label: `Always Dash: ${this.playerOptions().alwaysDash ? 'on' : 'off'}` }, { kind: 'commandRemember', label: `Command Remember: ${this.playerOptions().commandRemember ? 'on' : 'off'}` }]);
        if (!entry) return;
        if (entry.kind === 'alwaysDash') { this.setPlayerOption('alwaysDash', !this.playerOptions().alwaysDash); continue; }
        if (entry.kind === 'commandRemember') { this.setPlayerOption('commandRemember', !this.playerOptions().commandRemember); continue; }
        if (entry.kind === 'mute') this.audio.toggleMute();
        else { const next = (Math.round(this.audio.volumes[entry.kind] * 4) + 1) % 5; this.audio.setVolume(entry.kind, next / 4); }
      }
    }
    openSimpleMenu() {
      return new Promise(resolve => {
        this.dialogue = true;
        const box = createDialogueBox(mwg, {
          width: Math.max(320, game.width - 48),
          height: 126,
          pages: [{ text: 'Menu' }],
          choices: [{ text: 'Save', value: 'save' }, { text: 'Close', value: 'close' }],
          dims: !isXp && this.messageOptions.frame === 1,
          anchor: 'center',
          onDone: chosen => {
            this.windows.pop();
            this.dialogue = null;
            this.confirmLock = true;
            this.confirmLockUntil = performance.now() + 180;
            if (chosen === 'save') this.saveGame();
            resolve(chosen);
          }
        });
        this.windows.push(box);
      });
    }
    scrollMap(command) {
      const distance = Math.max(0, Number(command.distance || 0));
      // Screen offset is the negative of the viewed tile delta: revealing
      // tiles below means the tile layer moves up.
      const vector = { 2: [0, -1], 4: [1, 0], 6: [-1, 0], 8: [0, 1] }[Number(command.direction)] || [0, 0];
      // Engine scroll velocity is 2^speed pixels per frame at 256px tiles,
      // i.e. 2^speed*60/256 tiles per second at any tile size.
      const tilesPerSecond = Math.pow(2, Number(command.speed ?? 4)) * 60 / 256;
      const duration = tilesPerSecond > 0 ? distance / tilesPerSecond : 0;
      const to = { x: this.cameraPan.x + vector[0] * distance * tileSize, y: this.cameraPan.y + vector[1] * distance * tileSize };
      if (!(duration > 0) || !distance) { this.cameraPan = to; this.panTween = null; this.updateCamera(); return Promise.resolve(); }
      return this.startPanTween(to, duration, command.wait === true);
    }
    // A camera move: resolves when it ends if the command waits (Scroll Map with its wait flag, Pan Screen "wait until done").
    startPanTween(to, duration, wait) {
      this.panTween?.resolve?.();
      const tween = { from: { ...this.cameraPan }, to, elapsed: 0, duration };
      this.panTween = tween;
      return wait ? new Promise(resolve => { tween.resolve = resolve; }) : Promise.resolve();
    }
    // A called common event whose list has labels: its passages run as a story of their own inside the calling event.
    runInlineStory(story) {
      return this.runNestedPage({ story }, this.currentEvent);
    }
    // 2000/2003 Flash Sprite: a coloured, additive copy of the character's sprite that fades out over the duration (colour and
    // strength run 0-31).
    flashSprite(spec, state) {
      const resolve = operand => {
        if (!operand || typeof operand !== 'object') return operand;
        let id = Number(operand.variable !== undefined ? state?.game?.variable?.(String(operand.variable)) ?? 0
          : operand.switch !== undefined ? operand.indirect
            ? state?.game?.variable?.(String(operand.switch)) ?? 0
            : operand.switch : operand.value ?? 0);
        if (operand.variable !== undefined && operand.indirect) id = Number(state?.game?.variable?.(String(id)) ?? 0);
        if (operand.switch !== undefined) return state?.game?.switch?.(String(id)) ? 1 : 0;
        return id;
      };
      let { target, color, power, duration, wait } = spec;
      target = resolve(target);
      color = (color || []).map(resolve);
      power = resolve(power);
      if (typeof target === 'number') target = target === 10001 ? 'player'
        : target === 10002 ? 'vehicle:boat' : target === 10003 ? 'vehicle:ship'
          : target === 10004 ? 'vehicle:airship'
            : target === 10005 || target === 0 ? String(this.currentEvent?.id ?? 'player') : String(target);
      const source = target === 'player' ? this.player
        : String(target).startsWith('vehicle:')
          ? this.vehicleSprites?.find(entry => entry.name === String(target).slice('vehicle:'.length))?.sprite
          : (this.eventSprites || []).find(entry => String(entry.event.id) === String(target))?.sprite;
      if (!source?.texture || !(duration > 0)) return Promise.resolve();
      const to255 = value => Math.min(255, Math.round(value * 255 / 31));
      const overlay = new mwg.TintedSprite({ texture: source.texture });
      overlay.width = source.width; overlay.height = source.height; overlay.x = source.x; overlay.y = source.y;
      overlay.anchor?.set(source.anchor?.x ?? 0, source.anchor?.y ?? 0);
      overlay.tint = (to255(color[0]) << 16) | (to255(color[1]) << 8) | to255(color[2]);
      overlay.blendMode = 'add';
      overlay.zIndex = (source.zIndex || 0) + 1;
      const strength = Math.min(1, power / 31);
      overlay.alpha = strength;
      this.world.addChild(overlay);
      this.spriteFlashes ||= [];
      return new Promise(resolve => {
        this.spriteFlashes.push({ overlay, source, strength, duration, elapsed: 0, resolve });
        if (!wait) resolve();
      });
    }
    updateSpriteFlashes(dt) {
      for (let index = (this.spriteFlashes?.length || 0) - 1; index >= 0; index--) {
        const flash = this.spriteFlashes[index];
        flash.elapsed += dt;
        flash.overlay.x = flash.source.x; flash.overlay.y = flash.source.y;
        flash.overlay.alpha = flash.strength * Math.max(0, 1 - flash.elapsed / flash.duration);
        if (flash.elapsed >= flash.duration) {
          flash.overlay.removeFromParent?.(); flash.overlay.destroy?.();
          this.spriteFlashes.splice(index, 1);
          flash.resolve();
        }
      }
    }
    // 2000/2003 Pan Screen: Lock freezes the camera where it is while the hero walks on, Unlock lets it follow again, and Return
    // brings the camera back onto the hero (unlocking it) at the given speed.
    setCameraLock(locked) {
      if (locked) {
        if (!this.cameraLock) this.cameraLock = { x: ((this.mover?.x ?? position.x) + 0.5) * tileSize - this.cameraPan.x, y: ((this.mover?.y ?? position.y) + 0.5) * tileSize - this.cameraPan.y };
        return;
      }
      if (this.cameraLock) {
        // The offset that keeps the camera where it is while following the hero again.
        this.cameraPan = { x: ((this.mover?.x ?? position.x) + 0.5) * tileSize - this.cameraLock.x, y: ((this.mover?.y ?? position.y) + 0.5) * tileSize - this.cameraLock.y };
        this.cameraLock = null;
      }
      this.updateCamera();
    }
    resetPan({ speed, wait }) {
      this.setCameraLock(false);
      const distance = Math.max(Math.abs(this.cameraPan.x), Math.abs(this.cameraPan.y)) / tileSize;
      const duration = distance / (Math.pow(2, Number(speed ?? 4)) * 60 / 256);
      if (!(duration > 0)) { this.cameraPan = { x: 0, y: 0 }; this.updateCamera(); return Promise.resolve(); }
      return this.startPanTween({ x: 0, y: 0 }, duration, wait === true);
    }
    relocate(state, command) {
      const target = command.relocate;
      const x = target.varX !== undefined ? state.game.variable(String(target.varX)) : Number(target.x || 0);
      const y = target.varY !== undefined ? state.game.variable(String(target.varY)) : Number(target.y || 0);
      // Mutating the event's own x/y moves its sprite (positions derive from
      // them every frame) and its trigger cell — matching MV's locate.
      const event = target.target === 'self' && this.currentEvent ? this.currentEvent
        : (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === String(target.target));
      if (target.target === 'player') {
        this.mover.x = x; this.mover.y = y;
        position.x = x; position.y = y;
        if (target.facing) this.turnPlayer(target.facing);
        this.updateCamera();
        return;
      }
      if (!event) { console.warn(`MWGP relocate target event "${target.target}" is not on this map; skipping`); return; }
      event.x = x; event.y = y;
      this.updateCamera();
    }
    // EasyRPG Clone Map Event: copies an event of this map onto a cell under a new id (an event already holding that id is
    // replaced). A source on another map is not read. The copy's pages keep the source's own-switch conditions, so they
    // answer the source event's self switches.
    cloneMapEvent(state, spec) {
      const read = operand => Math.trunc(Number(operand.variable !== undefined ? state.game.variable(operand.variable) : operand.value) || 0);
      const mapId = read(spec.map), sourceId = read(spec.source), targetId = read(spec.target);
      if (mapId !== 0 && mapId !== Number(mapEntry?.id)) { this.unsupportedCommand('cloneMapEvent', { map: mapId }); return; }
      const events = mapEntry?.mwgEvents || [];
      const source = events.find(event => Number(event.id) === sourceId);
      if (!source || !(targetId > 0)) { console.warn(`MWGP cloneMapEvent: event ${sourceId} is not on this map or the new id ${targetId} is invalid; skipping`); return; }
      const copy = JSON.parse(JSON.stringify(source));
      copy.id = typeof source.id === 'string' ? String(targetId) : targetId;
      copy.x = read(spec.x); copy.y = read(spec.y);
      if (spec.name) copy.name = spec.name;
      const existing = events.findIndex(event => Number(event.id) === targetId);
      if (existing >= 0) {
        const index = (this.eventSprites || []).findIndex(item => item.event === events[existing]);
        if (index >= 0) { const [item] = this.eventSprites.splice(index, 1); for (const copy of item.wrapCopies || []) { copy.removeFromParent?.(); copy.destroy?.(); } item.sprite.removeFromParent?.(); item.sprite.destroy?.(); }
        events.splice(existing, 1);
      }
      this.erasedEvents.delete(copy.id);
      events.push(copy);
      this.refreshEventSprites();
    }
    // EasyRPG Pathfinder: finds a route for an event to a cell (breadth first over the cells the event may enter, other
    // events blocking unless ignored, at most `searchMax` cells examined) and walks it, up to `lengthMax` steps; the command
    // waits for the walk when asked to. No route found: the event stays where it is.
    async pathfind(state, spec) {
      const read = operand => Math.trunc(Number(operand.variable !== undefined ? state.game.variable(operand.variable) : operand.value) || 0);
      let id = read(spec.event);
      if (id === 0 || id === 10005) id = Number(this.currentEvent?.id);
      const event = (mapEntry?.mwgEvents || []).find(candidate => Number(candidate.id) === id);
      if (!event) { console.warn(`MWGP pathfind: no event ${id} on this map; skipping`); return; }
      const key = `event:${event.id}`;
      if ([...this.activeRoutes].some(route => route.key === key)) { if (spec.skipWhileMoving) return; if (spec.wait) await this.waitForMovement(state, { target: key }); }
      const [toX, toY] = [read(spec.x), read(spec.y)];
      const ignored = new Set([Number(event.id), ...(spec.ignore || []).map(Number)]);
      const blockedByEvent = (x, y) => (mapEntry?.mwgEvents || []).some(other => !ignored.has(Number(other.id)) && other.x === x && other.y === y && !this.erasedEvents.has(other.id) && (mwg.Rpg.activePage(other, this.gameState)?.priorityType ?? 1) === 1 && mwg.Rpg.activePage(other, this.gameState)?.through !== true);
      const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0], ...(spec.diagonal ? [[1, -1], [1, 1], [-1, 1], [-1, -1]] : [])];
      const open = (x, y, dx, dy) => x >= 0 && y >= 0 && x < map.width && y < map.height && this.tilesAllowStep(x, y, dx, dy) && !blockedByEvent(x, y);
      const previous = new Map([[event.y * map.width + event.x, null]]);
      const queue = [[event.x, event.y]];
      let found = event.x === toX && event.y === toY, examined = 0;
      for (let head = 0; head < queue.length && !found && (!spec.searchMax || examined < spec.searchMax); head++, examined++) {
        const [x, y] = queue[head];
        for (const [dx, dy] of dirs) {
          const nx = x + dx, ny = y + dy;
          if (previous.has(ny * map.width + nx) || !open(nx, ny, dx, dy)) continue;
          if (dx && dy && !(open(x + dx, y, dx, 0) || open(x, y + dy, 0, dy))) continue; // a diagonal needs one open side
          previous.set(ny * map.width + nx, [x, y]);
          if (nx === toX && ny === toY) { found = true; break; }
          queue.push([nx, ny]);
        }
      }
      if (!found) return;
      const cells = tracePath(previous, map.width, event.x, event.y, toX, toY);
      const steps = []; let at = [event.x, event.y];
      for (const cell of cells.slice(0, spec.lengthMax > 0 ? spec.lengthMax : undefined)) { steps.push({ dx: cell[0] - at[0], dy: cell[1] - at[1] }); at = cell; }
      if (!steps.length) return;
      const walk = this.runMoveRoute(key, steps);
      if (spec.wait) await walk;
    }
    // Maniac Key Input Proc Ex, one key: stores 1 in the variable while the key named by its Windows virtual-key code is down,
    // else 0. Codes with no browser key (a mouse button, an unmapped OEM key) read as not pressed.
    keyState(state, spec) {
      const vk = Math.trunc(Number(spec.keyVar !== undefined ? state.game.variable(spec.keyVar) : spec.key) || 0);
      const codes = virtualKeyCodes(vk);
      state.game.setVariable(spec.variable, codes.some(code => this.rawKeys?.has(code)) ? 1 : 0);
    }
    // EasyRPG Animate Variable (2052). Its easing string may name one curve for
    // the whole transition or a start/end pair separated by `/`.
    async animateVariable(state, spec) {
      const read = operand => Number(operand?.variable !== undefined ? state.game.variable(operand.variable) : operand?.value) || 0;
      const target = Math.trunc(read(spec.target));
      if (target <= 0) return;
      const from = read(spec.start), to = read(spec.end);
      const frames = Math.max(0, Math.min(36000, Math.trunc(read(spec.duration))));
      const pause = Math.max(0, Math.min(3600, Math.trunc(read(spec.pause))));
      const startEase = spec.easingStart || 'linear', endEase = spec.easingEnd || startEase;
      const curve = (name, t) => {
        const curves = {
          linear: [.25,.25,.75,.75], ease: [.25,.1,.25,1], easeIn: [.42,0,1,1], easeOut: [0,0,.58,1], easeInOut: [.42,0,.58,1],
          quadIn: [.55,.085,.68,.53], quadOut: [.25,.46,.45,.94], quadInOut: [.455,.03,.515,.955],
          cubicIn: [.55,.055,.675,.19], cubicOut: [.215,.61,.355,1], cubicInOut: [.645,.045,.355,1],
          quartIn: [.895,.03,.685,.22], quartOut: [.165,.84,.44,1], quartInOut: [.77,0,.175,1],
          quintIn: [.755,.05,.855,.06], quintOut: [.23,1,.32,1], quintInOut: [.86,0,.07,1],
          sineIn: [.47,0,.745,.715], sineOut: [.39,.575,.565,1], sineInOut: [.445,.05,.55,.95],
          expoIn: [.95,.05,.795,.035], expoOut: [.19,1,.22,1], expoInOut: [1,0,0,1],
          circIn: [.6,.04,.98,.335], circOut: [.075,.82,.165,1], circInOut: [.785,.135,.15,.86],
          backIn: [.6,-.28,.735,.045], backOut: [.175,.885,.32,1.275], backInOut: [.68,-.55,.265,1.55]
        };
        name = name.toLowerCase();
        const match = name.match(/^(elastic|bounce)(in|out|inout)$/);
        if (match?.[1] === 'bounce') {
          const out = x => x < 1/2.75 ? 7.5625*x*x : x < 2/2.75 ? 7.5625*(x-=1.5/2.75)*x+.75 : x < 2.5/2.75 ? 7.5625*(x-=2.25/2.75)*x+.9375 : 7.5625*(x-=2.625/2.75)*x+.984375;
          if (match[2] === 'out') return out(t);
          if (match[2] === 'in') return 1 - out(1 - t);
          return t < .5 ? (1 - out(1 - 2*t))/2 : (1 + out(2*t - 1))/2;
        }
        if (match?.[1] === 'elastic') {
          if (t === 0 || t === 1) return t;
          const phase = (t - .075) * 2 * Math.PI / .3;
          if (match[2] === 'in') return -(2 ** (10 * (t - 1))) * Math.sin(phase);
          if (match[2] === 'out') return 2 ** (-10 * t) * Math.sin(phase) + 1;
          return t < .5 ? -(2 ** (20*t - 10)) * Math.sin((2*t - 1.075) * 2 * Math.PI / .3) / 2 : 2 ** (-20*t + 10) * Math.sin((2*t - 1.075) * 2 * Math.PI / .3) / 2 + 1;
        }
        const bezier = name.match(/^bezier\(([^)]+)\)$/);
        const points = bezier ? bezier[1].split(',').map(Number) : curves[name] || curves.linear;
        const [x1,y1,x2,y2] = points;
        const sample = (a, b, u) => 3*(1-u)**2*u*a + 3*(1-u)*u**2*b + u**3;
        const slope = u => 3*(1-u)**2*x1 + 6*(1-u)*u*(x2-x1) + 3*u*u*(1-x2);
        let u = t;
        for (let i = 0; i < 5; i++) {
          const error = sample(x1, x2, u) - t, dx = slope(u);
          if (Math.abs(error) < .001 || Math.abs(dx) < .0001) break;
          u -= error / dx;
        }
        return sample(y1, y2, u);
      };
      const set = value => state.game.setVariable(String(target), Math.round(value));
      if (!frames) { set(to); return; }
      set(from);
      for (let frame = 1; frame <= frames; frame++) {
        const t = frame / frames;
        const amount = t < .5 ? curve(startEase, t * 2) * .5 : .5 + curve(endEase, (t - .5) * 2) * .5;
        set(from + (to - from) * amount);
        if (frame < frames) await new Promise(resolve => setTimeout(resolve, Math.max(1, pause) * 1000 / 60));
      }
    }
    // Maniac Get Save Info: the date (YYMMDD) and time (HHMMSS, UTC like the engine's gmtime) a file was saved, its leader's level
    // and HP, in four variables; zeros for an empty or invalid file. The save's face pictures are not shown.
    getSaveInfo(state, spec) {
      const slot = this.slotFromSpec(state, spec);
      const item = slot >= 1 && slot <= SLOT_COUNT ? this.savedSlots().get(slot) : null;
      const values = [0, 0, 0, 0];
      if (item) {
        const when = new Date(item.meta?.savedAt);
        if (!Number.isNaN(when.getTime())) {
          values[0] = (when.getUTCFullYear() % 100) * 10000 + (when.getUTCMonth() + 1) * 100 + when.getUTCDate();
          values[1] = when.getUTCHours() * 10000 + when.getUTCMinutes() * 100 + when.getUTCSeconds();
        }
        const leader = item.meta?.preview?.leader ?? item.meta?.leader;
        values[2] = Number(leader?.level || 0); values[3] = Number(leader?.hp || 0);
      }
      values.forEach((value, index) => state.game.setVariable(spec.vars[index], value));
    }
    // EasyRPG Wait For Single Movement: the event waits until the character has no move route running, then stores 1 in the
    // result variable. The engine's failure limit (cancel a route that keeps bumping) has no counterpart here: a route is
    // simply waited out.
    waitForMovement(state, spec) {
      const raw = spec.targetVar !== undefined ? Number(state.game.variable(spec.targetVar)) : null;
      const key = raw === null ? (spec.target === 'self' && this.currentEvent ? `event:${this.currentEvent.id}` : spec.target)
        : raw === 0 || raw === 10001 ? 'player' : raw === 10005 && this.currentEvent ? `event:${this.currentEvent.id}` : `event:${raw}`;
      const running = () => [...this.activeRoutes].some(route => route.key === key);
      return new Promise(resolve => {
        const finish = () => { if (spec.resultVar !== undefined) state.game.setVariable(spec.resultVar, 1); resolve(); };
        if (!running()) { finish(); return; }
        const timer = setInterval(() => { if (!running()) { clearInterval(timer); finish(); } }, 33);
      });
    }
    // EasyRPG Trigger Event At: starts the Action page of the event standing on a cell, as if the decision key had been pressed
    // in front of it (nothing happens on an empty cell or an event whose active page is not an Action page).
    triggerEventAt(state, spec) {
      const x = Math.trunc(Number(spec.xVar !== undefined ? state.game.variable(spec.xVar) : spec.x) || 0);
      const y = Math.trunc(Number(spec.yVar !== undefined ? state.game.variable(spec.yVar) : spec.y) || 0);
      this.runEventAt(x, y, 'action');
    }
    // Maniac Get Game Info, the parts that exist here: map size (width, then height in the next variable) and the map's tileset id.
    getGameInfo(state, spec) {
      const first = Number(spec.variable);
      if (spec.info === 'mapSize') { state.game.setVariable(String(first), map.width); state.game.setVariable(String(first + 1), map.height); }
      else if (spec.info === 'tileset') state.game.setVariable(String(first), Number(map.tilesetId || 0));
    }
    // Maniac Get Picture Info (EasyRPG's CommandManiacGetPictureInfo): writes the picture's position (and size) into four
    // variables; a missing picture writes zeros. info 0 = current position at the image's natural size, 1 = current position and
    // scaled size, 2 = where a running move ends. origin 0 keeps the point, 1 turns a centre into a top-left corner, 2 gives
    // left, top, right, bottom.
    getPictureInfo(state, spec) {
      const id = Number(spec.pictureVar !== undefined ? state.game.variable(spec.pictureVar) : spec.picture);
      const sprite = id > 0 ? this.picture(id) : null;
      let x = 0, y = 0, width = 0, height = 0;
      if (sprite) {
        const tween = this.pictureTweens.get(id)?.move?.to;
        const natural = { width: sprite.texture?.width ?? sprite.width / Math.abs(sprite.scale.x || 1), height: sprite.texture?.height ?? sprite.height / Math.abs(sprite.scale.y || 1) };
        const from = spec.info === 2 && tween ? tween : { x: sprite.x, y: sprite.y, scaleX: sprite.scale.x * 100, scaleY: sprite.scale.y * 100 };
        x = Math.round(from.x); y = Math.round(from.y); width = natural.width; height = natural.height;
        if (spec.info >= 1) { width = Math.round(width * Math.abs(from.scaleX) / 100); height = Math.round(height * Math.abs(from.scaleY) / 100); }
        if (spec.origin >= 1) { x -= Math.trunc(width / 2); y -= Math.trunc(height / 2); }
        if (spec.origin === 2) { width += x; height += y; }
      }
      [x, y, width, height].forEach((value, index) => state.game.setVariable(spec.vars[index], value));
    }
    // Maniac Change Picture Id: re-keys displayed pictures (move onto an id, swap two ids, slide a block by a distance), a
    // range at a time, walking from the far end when the ranges overlap like EasyRPG's loop. A picture moved onto an
    // occupied id replaces it. Ids below 1 are ignored.
    changePictureId({ op, from, size, arg }) {
      const target = op === 'slide' ? from + arg : arg;
      // The layer addresses a picture by name, so a re-key captures the old picture, erases both
      // ids and shows the captured art, placement, tone, rotation and blend mode under the new one.
      // A picture moved onto an occupied id replaces it, and re-showing puts it on top, which is
      // what the old map-plus-container did for a replaced id.
      const capture = id => {
        const sprite = this.picture(id);
        if (!sprite) return null;
        return {
          texture: sprite.texture, x: sprite.x, y: sprite.y,
          originX: sprite.anchor.x, originY: sprite.anchor.y,
          scaleX: sprite.scale.x, scaleY: sprite.scale.y, alpha: sprite.alpha,
          rotation: sprite.rotation, blendMode: sprite.blendMode, tone: { ...sprite.tone },
          canvas: sprite.mwgpCanvas, rotateSpeed: sprite.pictureRotateSpeed,
        };
      };
      const restore = (id, saved) => {
        if (!saved) return;
        const { tone, canvas, rotateSpeed, ...options } = saved;
        const sprite = this.pictures.show(String(id), this.pictureOptions({ ...options, zIndex: Number(id) }));
        sprite.setTone(tone.red || tone.green || tone.blue || tone.gray ? tone : null);
        sprite.mwgpCanvas = canvas;
        sprite.pictureRotateSpeed = rotateSpeed || 0;
      };
      const takeOut = id => {
        // Erase without cancelling the running tween: the old map kept it and re-keyed it.
        const tween = this.pictureTweens.get(id) || null;
        this.pictureTweens.delete(id);
        this.pictures.erase(String(id));
        return tween;
      };
      const move = (a, b) => {
        if (a < 1 || b < 1 || a === b) return;
        const saved = capture(a), tween = takeOut(a);
        takeOut(b);
        restore(b, saved);
        if (tween) this.pictureTweens.set(b, tween);
      };
      const swap = (a, b) => {
        if (a < 1 || b < 1 || a === b) return;
        const first = capture(a), second = capture(b);
        const tweenA = takeOut(a), tweenB = takeOut(b);
        restore(a, second); restore(b, first);
        if (tweenB) this.pictureTweens.set(a, tweenB);
        if (tweenA) this.pictureTweens.set(b, tweenA);
      };
      for (let i = 0; i < Math.max(0, size); i++) {
        const index = target > from ? size - 1 - i : i;
        (op === 'swap' ? swap : move)(from + index, target + index);
      }
    }
    // Maniac Save / Load into a numbered file: this player keeps SLOT_COUNT files, so a slot outside 1..SLOT_COUNT is refused
    // (a save stores 0 in its result variable, a load does nothing); a load of an empty file does nothing too.
    slotFromSpec(state, spec) { return Math.trunc(Number(spec.slotVar !== undefined ? state.game.variable(spec.slotVar) : spec.slot) || 0); }
    saveSlot(state, spec) {
      const slot = this.slotFromSpec(state, spec);
      let saved = false;
      if (slot >= 1 && slot <= SLOT_COUNT) { this.saveGame(slot); saved = this.savedSlots().has(slot); }
      else console.warn(`MWGP Maniac save: slot ${slot} is outside 1..${SLOT_COUNT}`);
      if (spec.resultVar !== undefined) state.game.setVariable(spec.resultVar, saved ? 1 : 0);
    }
    loadSlot(state, spec) {
      const slot = this.slotFromSpec(state, spec);
      if (slot >= 1 && slot <= SLOT_COUNT && this.savedSlots().has(slot)) this.loadGame(slot);
    }
    // Maniac Get Mouse Position: the pointer's last position over the canvas (0, 0 until it has moved over it).
    mousePosition(state, spec) {
      const point = this.pointerPosition || { x: 0, y: 0 };
      state.game.setVariable(spec.xVar, point.x);
      state.game.setVariable(spec.yVar, point.y);
    }
    // 2000/2003 Tile Substitution: every cell of the layer showing the `from` tile shows `to` instead, for the rest of the visit.
    // Redrawn through the same tile-to-frame path the map was built with; passability follows the new tile's flags.
    substituteTile({ layer, from, to }) {
      const size = map.width * map.height;
      for (let cell = 0; cell < size; cell++) {
        if (Number(map.data?.[layer * size + cell]) !== Number(from)) continue;
        this.paintTile(layer, cell % map.width, Math.floor(cell / map.width), to);
      }
    }
    // One cell of a tile layer: the map data (passability reads it) and both drawn layers.
    paintTile(layer, x, y, tile) {
      map.data[layer * map.width * map.height + y * map.width + x] = tile;
      const above = isAboveTile(tile) && !isNativeAutotile(tile);
      const frame = isNativeAutotile(tile) ? mwg.EMPTY : tileToFrame(tile, renderSheetEntries, sheets, mwg, isXp, tilesetFlags, frameBase);
      this.tileMap.setTile(`rpgm-${layer}`, x, y, above ? mwg.EMPTY : frame);
      this.aboveMap.setTile('rpgm-above-0', x, y, above ? frame : mwg.EMPTY);
    }
    // Maniac Control ATB Gauge. This player's battle is turn based, but each battler carries a gauge (0..300000) that orders the actions
    // of a turn (the fullest acts first, speed breaks ties): the command sets, adds to or subtracts from it, as a value or as a percentage
    // of the full gauge. No gauge is drawn and nothing fills it during a turn.
    controlAtbGauge(state, spec) {
      const actors = this.battleActors, enemies = this.battleEnemies;
      if (!actors || !enemies) { this.unsupportedCommand('controlAtbGauge', spec); return; }
      const read = operand => Math.trunc(Number(operand.variable !== undefined ? state.game.variable(operand.variable) : operand.value) || 0);
      const reference = read(spec.ref), full = 300000;
      const raw = read(spec.amount), amount = spec.percent ? Math.trunc(raw / 100 * full) : raw;
      const apply = battler => {
        if (!battler) { console.warn(`MWGP controlAtbGauge: no battler for target ${spec.target} reference ${reference}; skipping`); return; }
        const current = Number(battler.atbGauge) || 0;
        const next = spec.operation === 'set' ? amount : spec.operation === 'add' ? current + amount : current - amount;
        battler.atbGauge = Math.max(0, Math.min(full, next));
      };
      if (spec.target === 0) apply(actors.find(candidate => Number(candidate.source?.id) === reference));
      else if (spec.target === 1) apply(actors[reference]);
      else if (spec.target === 2) actors.forEach(apply);
      else if (spec.target === 3) apply(enemies[reference]);
      else enemies.forEach(apply);
    }
    // Maniac Control Battle: registers (or clears, with common event 0) the common event a battle hook runs. Only the "state added"
    // hook is fired by this player's battle; the others are stored but never run (no ATB gauge, no damage pop or targeting stage).
    controlBattleHook(state, spec) {
      const common = spec.commonEvent !== undefined ? spec.commonEvent : Math.trunc(Number(state.game.variable(spec.commonEventVar)) || 0);
      ((this.rpgExtra.system ||= {}).maniacHooks ||= {})[spec.hook] = { commonEvent: common, variable: spec.variable };
    }
    controlMessageHook(spec) {
      const system = this.rpgExtra.system ||= {};
      if (spec.reset) { delete system.maniacMessageHook; return; }
      const hook = system.maniacMessageHook ||= { flags: 0 };
      if (spec.flag && spec.commonEvent === undefined) { hook.flags |= Number(spec.flag); return; }
      Object.assign(hook, { commonEvent: Number(spec.commonEvent) || 0, systemVariable: Number(spec.systemVariable) || 0,
        systemString: Number(spec.systemString) || 0, userVariable: Number(spec.userVariable) || 0, userString: Number(spec.userString) || 0 });
      if (spec.flag) hook.flags |= Number(spec.flag);
    }
    async runManiacMessageHook(flag) {
      const hook = this.rpgExtra.system?.maniacMessageHook;
      if (this.maniacMessageHookDepth || !(Number(hook?.flags) & flag) || !(Number(hook?.commonEvent) > 0)) return;
      this.maniacMessageHookDepth = 1;
      try { await this.runCommonEvent(hook.commonEvent); }
      finally { this.maniacMessageHookDepth = 0; }
    }
    async runManiacHook(type, values) {
      const hook = this.rpgExtra.system?.maniacHooks?.[type];
      if (!hook || !(hook.commonEvent > 0)) return;
      values.forEach((value, index) => this.gameState.setVariable(String(hook.variable + index), value));
      await this.runCommonEvent(hook.commonEvent);
    }
    // Maniac Change Battle Command Ex is a battle-only override. Older manifests
    // carry only `escape`, which remains supported as a legacy setting.
    battleOptions(spec) {
      if (spec.commands) {
        if (!this.battleControls) return;
        this.activeBattleOptions = { rowCommand: spec.rowCommand === true, commands: { ...spec.commands } };
        this.battleControls.setEscape?.(spec.commands.escape !== false);
      } else {
        (this.rpgExtra.system ||= {}).battleEscape = spec.escape !== false;
        this.battleControls?.setEscape?.(spec.escape !== false);
      }
    }
    // Maniac Control ATB Gauge (3010). The event command is intentionally battle-only;
    // target selectors mirror EasyRPG: actor id, party member index, party, enemy index, troop.
    atbGauge(state, spec) {
      if (!this.battleActors || !this.battleEnemies) { this.unsupportedCommand('atbGauge', spec); return; }
      const operand = item => item.variableNumber !== undefined
        ? Number(state.game.variable(String(state.game.variable(String(item.variableNumber)) || 0)) || 0)
        : item.variable !== undefined ? Number(state.game.variable(String(item.variable)) || 0) : Number(item.value || 0);
      const selector = Math.trunc(operand(spec.target));
      const targets = spec.targetType === 0 ? [this.battleActors.find(actor => Number(actor.source?.id) === selector)].filter(Boolean)
        : spec.targetType === 1 ? [this.battleActors[selector]].filter(Boolean)
          : spec.targetType === 2 ? this.battleActors
            : spec.targetType === 3 ? [this.battleEnemies[selector]].filter(Boolean) : this.battleEnemies;
      const raw = operand(spec.value);
      const amount = Math.round(spec.valueType === 1 ? raw * 3000 : raw);
      if (!targets.length) { console.warn(`MWGP Maniac ATB gauge: no target for type ${spec.targetType}, selector ${selector}`); return; }
      for (const battler of targets) {
        const next = spec.operation === 0 ? amount : spec.operation === 1 ? battler.atbGauge + amount : battler.atbGauge - amount;
        battler.atbGauge = Math.max(0, Math.min(300000, next));
      }
      this.refreshBattleStage();
    }
    // Maniac Get Battle Info, during a battle: stat modifiers, states or flags of one battler, or a head count of a side, written to
    // variables (a battler that is not there leaves them untouched, like EasyRPG's warning path). Battle positions are not modelled
    // (x and y read 0) and element resistance shifts are not read; a modifier is the buff level, -2..2.
    getBattleInfo(state, spec) {
      const actors = this.battleActors, enemies = this.battleEnemies;
      if (!actors || !enemies) { this.unsupportedCommand('getBattleInfo', spec); return; }
      const reference = Math.trunc(Number(spec.ref.variable !== undefined ? state.game.variable(spec.ref.variable) : spec.ref.value) || 0);
      const first = Number(spec.variable), set = (offset, value) => state.game.setVariable(String(first + offset), Number(value));
      const canAct = battler => battler.alive && battler.canMove !== false;
      if (spec.target === 2 || spec.target === 4) {
        const side = spec.target === 2 ? actors : enemies;
        set(0, side.filter(battler => spec.info === 0 ? true : spec.info === 1 ? !battler.dead : canAct(battler)).length);
        return;
      }
      const battler = spec.target === 0 ? actors.find(candidate => Number(candidate.source?.id) === reference)
        : spec.target === 1 ? actors[reference] : enemies[reference];
      if (!battler) { console.warn(`MWGP getBattleInfo: no battler for target ${spec.target} reference ${reference}; skipping`); return; }
      if (spec.info === 0) [2, 3, 4, 6].forEach((param, index) => set(index, battler.buffs?.[param] || 0));
      else if (spec.info === 1) {
        const total = Math.max(0, (this.project?.database?.states?.length ?? 1) - 1);
        set(0, total);
        for (let id = 1; id <= total; id++) set(id, battler.states?.some(entry => Number(entry.id) === id) ? 1 : 0);
      } else [0, 0, canAct(battler) ? 1 : 0, battler.guarding ? 1 : 0, 0, battler.appeared === false ? 0 : 1].forEach((value, index) => set(index, value));
    }
    // Maniac Edit Picture: writes width x height pixels, one 0xAARRGGBB value per variable starting at `firstVariable`, into the
    // picture's own canvas (an image picture is first copied onto one, so the shared texture stays untouched). Flags: opaque replaces
    // the area with fully opaque pixels, over draws without clearing, neither clears the area then draws over.
    editPicture(state, spec) {
      const sprite = this.picture(spec.id);
      if (!sprite) return;
      if (!sprite.mwgpCanvas) {
        const resource = sprite.texture?.source?.resource;
        const width = Math.round(sprite.texture?.width || resource?.width || 0), height = Math.round(sprite.texture?.height || resource?.height || 0);
        if (!(width > 0 && height > 0)) return;
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        if (resource) canvas.getContext('2d').drawImage(resource, 0, 0);
        sprite.mwgpCanvas = canvas;
        sprite.setTexture(mwg.Texture2D.from(canvas));
      }
      const canvas = sprite.mwgpCanvas, context = canvas.getContext('2d');
      const patch = context.createImageData(spec.width, spec.height);
      for (let i = 0; i < spec.width * spec.height; i++) {
        const value = Math.trunc(Number(state.game.variable(String(spec.firstVariable + i)))) | 0;
        patch.data.set([(value >> 16) & 255, (value >> 8) & 255, value & 255, spec.opaque ? 255 : (value >>> 24) & 255], i * 4);
      }
      if (spec.opaque) context.putImageData(patch, spec.x, spec.y);
      else {
        const layer = document.createElement('canvas');
        layer.width = spec.width; layer.height = spec.height;
        layer.getContext('2d').putImageData(patch, 0, 0);
        if (!spec.over) context.clearRect(spec.x, spec.y, spec.width, spec.height);
        context.drawImage(layer, spec.x, spec.y);
      }
      sprite.texture.source?.update?.();
    }
    // Maniac Edit Picture (Tile): draw map-chip tiles into a picture in the chipset's native 16px grid.
    drawTilePicture(state, spec) {
      const sprite = this.picture(Number(spec.id));
      if (!sprite || !is2k3) { if (!is2k3) this.unsupportedCommand('drawTilePicture', spec); return; }
      if (Number(spec.tilesetId || 0) !== Number(map.tilesetId || 0)) { this.unsupportedCommand('drawTilePicture.tilesetId', spec); return; }
      if (spec.pattern !== -1 && spec.pattern !== 0) { console.warn('MWGP Edit Picture (Tile) uses chipset animation frame 0; ignoring pattern', spec.pattern); }
      if (!sprite.mwgpCanvas) {
        const resource = sprite.texture?.source?.resource;
        const width = Math.round(sprite.texture?.width || resource?.width || 0), height = Math.round(sprite.texture?.height || resource?.height || 0);
        if (!(width > 0 && height > 0)) return;
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        if (resource) canvas.getContext('2d').drawImage(resource, 0, 0);
        sprite.mwgpCanvas = canvas; sprite.texture = mwg.Texture2D.from(canvas);
      }
      const canvas = sprite.mwgpCanvas, ctx = canvas.getContext('2d'), width = Math.min(128, Math.max(0, Math.trunc(spec.width))), height = Math.min(128, Math.max(0, Math.trunc(spec.height)));
      const x = Math.trunc(spec.x) * 16, y = Math.trunc(spec.y) * 16;
      if (spec.wipe) ctx.clearRect(x, y, width * 16, height * 16);
      const rawSource = chipsetAtlasCanvas ? null : (mwg.Texture2D.from(renderSheetEntries.find(entry => entry.slot === 5)?.url || '')?.source?.resource);
      const chipIdForIndex = raw => {
        const index = Math.max(0, Math.min(305, Math.trunc(Number(raw) || 0)));
        const tile = spec.layer === 1 ? (index + 162 >= 306 ? 162 : index + 162) : Math.min(index, 161);
        return tile < 2 ? tile * 1000 : tile < 3 ? 2000 : tile < 6 ? 3000 + (tile - 3) * 50 : tile < 18 ? 4000 + (tile - 6) * 50 : tile < 162 ? 5000 + tile - 18 : 10000 + tile - 162;
      };
      const drawChip = (chipId, dx, dy) => {
        if (chipsetAtlasCanvas) {
          const frame = chipsetFrameFor(chipId) - 1;
          if (frame >= 0) ctx.drawImage(chipsetAtlasCanvas, (frame % CHIPSET_COLS) * 16, Math.floor(frame / CHIPSET_COLS) * 16, 16, 16, dx, dy, 16, 16);
          return;
        }
        if (!rawSource) return;
        const quads = chipsetTileQuads(chipId);
        if (quads && !spec.disableAutoTile) { quads.forEach((q, i) => ctx.drawImage(rawSource, q.x, q.y, 8, 8, dx + (i % 2) * 8, dy + Math.floor(i / 2) * 8, 8, 8)); return; }
        const cell = chipsetCellFor(chipId) || chipsetFillCellFor(chipId);
        ctx.drawImage(rawSource, cell.x * 16, cell.y * 16, 16, 16, dx, dy, 16, 16);
      };
      for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
        const value = spec.tileMode === 'range' ? state.game.variable(String(Number(spec.tile || 0) + row * width + column)) : spec.tile;
        drawChip(chipIdForIndex(value), x + column * 16, y + row * 16);
      }
      sprite.setTexture(mwg.Texture2D.from(canvas));
      sprite.texture.source?.update?.();
    }
    // Maniac Show String Picture: the text drawn onto a canvas and shown as picture `id` (so Move, Tint, Erase and Change Picture Id
    // act on it). The window skin, gradient text, letter and line spacing, effects and blend modes are not drawn; a dark translucent
    // frame stands for the window frame.
    showStringPicture(state, spec) {
      const strings = this.rpgExtra.strings || {};
      const text = spec.text.literal !== undefined ? spec.text.literal
        : spec.text.ref !== undefined ? String(strings[Number(spec.text.ref)] ?? '')
          : String(strings[Math.trunc(Number(state.game.variable(spec.text.refVar)))] ?? '');
      const lines = text.split('\n');
      const size = spec.fontSize > 0 ? spec.fontSize : 12, lineHeight = Math.round(size * 1.4), margin = spec.frame ? 6 : 0;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.font = `${spec.bold ? 'bold ' : ''}${size}px sans-serif`;
      const textWidth = Math.ceil(Math.max(1, ...lines.map(line => ctx.measureText(line).width)));
      canvas.width = Math.max(1, spec.width > 0 ? spec.width : textWidth + margin * 2);
      canvas.height = Math.max(1, spec.height > 0 ? spec.height : lines.length * lineHeight + margin * 2);
      const draw = canvas.getContext('2d');
      if (spec.frame) { draw.fillStyle = 'rgba(16, 16, 40, 0.75)'; draw.fillRect(0, 0, canvas.width, canvas.height); }
      draw.font = ctx.font; draw.textBaseline = 'top';
      lines.forEach((line, index) => {
        const y = margin + index * lineHeight;
        if (spec.shadow) { draw.fillStyle = 'rgba(0, 0, 0, 0.8)'; draw.fillText(line, margin + 1, y + 1); }
        draw.fillStyle = '#ffffff'; draw.fillText(line, margin, y);
      });
      this.cancelPictureTween(spec.id);
      const origin = spec.origin === 1 ? 0.5 : 0;
      const sprite = this.pictures.show(String(spec.id), this.pictureOptions({
        texture: mwg.Texture2D.from(canvas), x: spec.x, y: spec.y, originX: origin, originY: origin,
        scaleX: spec.magnify / 100, scaleY: spec.magnify / 100,
        alpha: Math.max(0, Math.min(1, (100 - spec.transparency) / 100)), rotation: 0,
        zIndex: Number(spec.id),
      }));
      sprite.mwgpCanvas = canvas;
      sprite.setTone(null);
      sprite.pictureRotateSpeed = 0;
    }
    // Maniac string variables t[n] (Control Strings): kept in rpgExtra.strings so a save carries them; \T[n] in a message
    // prints one. Supported here: assign or append text, numbers, switch states and three-piece concatenations, string to
    // number, string length. Ranges, searching, splitting, files and the other functions are not read.
    controlString(state, spec) {
      const strings = this.rpgExtra.strings ||= {};
      const intOf = operand => operand.value !== undefined ? Number(operand.value)
        : operand.variable !== undefined ? Number(state.game.variable(operand.variable))
          : Number(state.game.variable(String(Number(state.game.variable(operand.variableVariable)))));
      const target = spec.target.id !== undefined ? Number(spec.target.id) : Math.trunc(Number(state.game.variable(spec.target.idVar)));
      if (!(target > 0)) return;
      if (spec.op === 'toNum' || spec.op === 'length') {
        const text = String(strings[target] ?? '');
        const value = spec.op === 'length' ? [...text].length : (Number.parseInt(text, spec.hex ? 16 : 10) || 0);
        state.game.setVariable(spec.variable, value);
        return;
      }
      const textOf = part => part.text !== undefined ? part.text
        : part.ref !== undefined ? String(strings[Number(part.ref)] ?? '')
          : part.refVar !== undefined ? String(strings[Math.trunc(Number(state.game.variable(part.refVar)))] ?? '')
            : part.number !== undefined ? String(Math.trunc(intOf(part.number)))
              : state.game.switch(String(Math.trunc(intOf(part.switchState)))) ? 'ON' : 'OFF';
      let result = spec.parts.map(textOf).join('');
      if (spec.pad) {   // PrependMin: a negative size pads on the right, a positive one on the left
        const size = Math.trunc(intOf(spec.pad.size)), width = Math.abs(size), have = [...result].length;
        if (have < width) result = size < 0 ? result + spec.pad.char.repeat(width - have) : spec.pad.char.repeat(width - have) + result;
      }
      strings[target] = spec.op === 'cat' ? String(strings[target] ?? '') + result : result;
    }
    // Maniac Rewrite Map: cells outside the map are left alone; range mode reads one tile index per cell.
    rewriteMap(state, spec) {
      const read = operand => Math.trunc(Number(typeof operand === 'number' ? operand : operand.value !== undefined ? operand.value
        : operand.variable !== undefined ? state.game.variable(operand.variable)
          : state.game.variable(String(Math.trunc(Number(state.game.variable(operand.variableVariable)))))) || 0);
      const x = read(spec.x), y = read(spec.y);
      const width = Math.max(0, Math.min(400, read(spec.width))), height = Math.max(0, Math.min(400, read(spec.height)));
      const firstVariable = spec.tileMode === 'range' ? read(spec.tile) : 0;
      const chipIdForIndex = (raw, upper) => {
        const index = Math.max(0, Math.min(305, Math.trunc(Number(raw) || 0)));
        const atlasIndex = upper ? (index + 162 >= 306 ? 162 : index + 162) : Math.min(index, 161);
        return atlasIndex < 2 ? atlasIndex * 1000 : atlasIndex < 3 ? 2000 : atlasIndex < 6 ? 3000 + (atlasIndex - 3) * 50 : atlasIndex < 18 ? 4000 + (atlasIndex - 6) * 50 : atlasIndex < 162 ? 5000 + (atlasIndex - 18) : 10000 + (atlasIndex - 162);
      };
      for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
        const mapX = x + column, mapY = y + row;
        if (mapX < 0 || mapY < 0 || mapX >= map.width || mapY >= map.height) continue;
        const raw = spec.frame !== undefined && spec.tile === undefined ? 0
          : spec.tileMode === 'range' ? state.game.variable(String(firstVariable + row * width + column)) : read(spec.tile);
        const tileFrame = spec.frame !== undefined ? spec.frame : chipsetFrameFor(chipIdForIndex(raw, spec.layer === 1));
        this.paintTile(spec.layer, mapX, mapY, tileFrame);
      }
    }
    // 2000/2003 Control Switches whose target id is held in a variable.
    setSwitchIndirect(state, spec) {
      const id = String(state.game.variable(String(spec.variable)) ?? 0);
      if (!(Number(id) > 0)) { console.warn(`MWGP setSwitchIndirect: variable ${spec.variable} holds ${id}, not a switch id; skipping`); return; }
      state.game.setSwitch(id, spec.mode === 'toggle' ? !state.game.switch(id) : spec.mode === 'on');
    }
    // 2000/2003 Simulated Attack: the engine uses the actor's current DEF/SPI,
    // including equipment and states, then applies its single integer variance roll.
    simulatedAttack(state, spec) {
      for (const id of this.actorTargets(state, { scope: spec.scope, actor: spec.actor })) {
        const record = this.actorRecord(id);
        const battle = { database: project.database || {}, rng: Math.random, variable: key => state.game.variable(String(key)), terms: project.database?.system?.terms || {}, items: this.rpgExtra.items || {} };
        const battler = new ActorBattler(battle, Number(id), record, 0);
        let damage = Math.max(0, Number(spec.atk || 0)
          - Math.trunc(battler.param(3) * Number(spec.def || 0) / 400)
          - Math.trunc(battler.param(5) * Number(spec.spi || 0) / 800));
        const variance = Number(spec.variance || 0);
        if (variance > 0 && damage > 0) {
          const adjustment = Math.max(1, Math.trunc(variance * damage / 10));
          damage += Math.floor(Math.random() * (adjustment + 1)) - Math.floor(adjustment / 2);
        }
        damage = Math.max(0, damage);
        record.hp = Math.max(0, record.hp - damage);
        record.dead = record.hp <= 0;
        if (spec.variable !== undefined) state.game.setVariable?.(String(spec.variable), damage);
      }
    }
    swapEvents({ a, b }) { // 2000/2003 Trade Event Locations: the two characters trade cells, like the engine's MoveTo pair
      if (a === b) return;
      const at = id => id === 'player' ? { x: this.mover.x, y: this.mover.y }
        : (id === 'self' && this.currentEvent ? this.currentEvent
          : (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === String(id)));
      const first = at(a), second = at(b);
      if (!first || !second) { console.warn(`MWGP swapEvents target is not on this map ("${a}", "${b}"); skipping`); return; }
      const x = first.x, y = first.y;
      if (a === 'player') { this.mover.x = second.x; this.mover.y = second.y; position.x = second.x; position.y = second.y; }
      else { first.x = second.x; first.y = second.y; }
      if (b === 'player') { this.mover.x = x; this.mover.y = y; position.x = x; position.y = y; }
      else { second.x = x; second.y = y; }
      this.updateCamera();
    }
    playBgm(track) { this.playTrack('bgm', track); }
    playBgs(track) { this.playTrack('bgs', track); }
    fadeoutBgm({ duration }) { this.audio?.fadeOutBgm(duration); }
    fadeoutBgs({ duration }) { this.audio?.fadeOutBgs(duration); }
    resolveAmount(state, amount) {
      if (typeof amount === 'number') return amount;
      const value = state.game.variable(String(amount.variable));
      return amount.op === 'sub' ? -value : value;
    }
    applyInventory(state, command) {
      const extra = this.rpgExtra;
      if (command.changeGold !== undefined) extra.gold = Math.max(0, extra.gold + this.resolveAmount(state, command.changeGold));
      for (const [key, store] of [['changeItem', 'items'], ['changeWeapon', 'weapons'], ['changeArmor', 'armors']]) {
        const change = command[key];
        if (change === undefined) continue;
        // An id named by a variable (2000/2003): the shared id space says which store holds it.
        const named = change.idVariable !== undefined ? Number(state.game.variable(String(change.idVariable)) ?? 0) : null;
        const kindOfId = named === null ? null : Number(project.itemKinds?.[named] || 0);
        if (named !== null && key === 'changeItem' && kindOfId) { this.applyInventory(state, { [kindOfId === 1 ? 'changeWeapon' : 'changeArmor']: { id: named, amount: change.amount } }); continue; }
        const id = String(named ?? change.id);
        extra[store][id] = Math.max(0, (extra[store][id] || 0) + this.resolveAmount(state, change.amount));
        if (extra[store][id] === 0) delete extra[store][id];
      }
      if (command.changeParty) {
        const id = command.changeParty.actorVariable !== undefined ? Number(state.game.variable(String(command.changeParty.actorVariable)) ?? 0) : Number(command.changeParty.actorId);
        const party = command.changeParty.add
          ? (extra.party.includes(id) ? extra.party : [...extra.party, id])
          : extra.party.filter(member => member !== id);
        if (party.length !== extra.party.length || party.some((member, index) => member !== extra.party[index])) {
          extra.party = party;
          // Game_Followers.refresh runs whenever the party changes. Rebuild now so
          // added/removed members and a new leader are reflected immediately.
          this.refreshPartyVisuals();
        }
      }
    }
    actorRecord(id) {
      const key = String(id);
      if (!this.rpgExtra.actors[key]) {
        const actor = project.database?.actors?.[Number(id)];
        const klass = project.database?.classes?.[Number(actor?.classId)];
        const level = Math.max(1, Number(actor?.initialLevel || 1));
        // Parameters resolve through the one rule the battle uses too (battle.js actorParamBase):
        // XP's per-actor tables, MV's class curves, a Studio scalar edit, plus the MV `bparams` bonus.
        const maxHp = Math.max(1, actorParamBase(actor, klass, 0, level) || 100);
        const maxMp = Math.max(0, actorParamBase(actor, klass, 1, level));
        // The database profile is the actor's starting profile text (Game_Actor#initialize); Change
        // Actor Text events overwrite the record, and the Status screen shows it.
        this.rpgExtra.actors[key] = { states: [], skills: [], equips: startingEquips(actor), profile: String(actor?.profile || ''), level, classId: Number(actor?.classId || 0), hp: maxHp, maxHp, mp: maxMp, maxMp };
      }
      return this.rpgExtra.actors[key];
    }
    refreshActorStats(id, record) {
      const actor = project.database?.actors?.[Number(id)];
      const classId = Number(record.classId || actor?.classId || 0);
      const klass = project.database?.classes?.[classId];
      const level = Math.max(1, Number(record.level || actor?.initialLevel || 1));
      record.maxHp = Math.max(1, actorParamBase(actor, klass, 0, level) || record.maxHp || 100);
      record.maxMp = Math.max(0, actorParamBase(actor, klass, 1, level) || record.maxMp || 0);
      record.hp = Math.max(0, Math.min(record.maxHp, Number(record.hp ?? record.maxHp)));
      record.mp = Math.max(0, Math.min(record.maxMp, Number(record.mp ?? record.maxMp)));
      record.dead = record.hp <= 0;
    }
    actorTargets(state, scope) {
      // MV's iterateActorEx scope: 0 = entire party, 1 = one actor id,
      // 2 = actor id read from a variable.
      if (scope.scope === 0) return [...this.rpgExtra.party];
      if (scope.scope === 2) return [Number(state.game.variable(String(scope.actor)))];
      return [Number(scope.actor)];
    }
    applyActor(state, command) {
      // Only states/skills/equipment/profile are modeled: the corpus never
      // touches HP/MP/EXP/levels through these codes, and Recover All's HP/MP
      // half has no model — it clears states, which is the observable part.
      if (command.changeHp) {
        const spec = command.changeHp;
        for (const id of this.actorTargets(state, spec)) {
          const record = this.actorRecord(id);
          let amount = this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1);
          if (amount < 0 && spec.allowDeath !== true && record.hp <= -amount) amount = 1 - record.hp;
          record.hp = Math.max(0, Math.min(record.maxHp, record.hp + amount));
          record.dead = record.hp <= 0;
        }
      }
      if (command.changeLevel) {
        const spec = command.changeLevel;
        for (const id of this.actorTargets(state, spec)) {
          const record = this.actorRecord(id);
          record.level = Math.max(1, Number(record.level || 1) + this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1));
          this.refreshActorStats(id, record);
        }
      }
      if (command.changeClass) {
        const spec = command.changeClass;
        const ids = spec.party ? [...(this.rpgExtra.party || [])] : [spec.actorVariable !== undefined ? Number(state.game.variable(String(spec.actorVariable)) ?? 0) : spec.actor];
        for (const id of ids) { const record = this.actorRecord(id);
          record.classId = Number(spec.classId);
          if (project.database?.classes?.[record.classId]?.battleCommands) record.battleCommands = [...project.database.classes[record.classId].battleCommands];
          this.refreshActorStats(id, record); }
      }
      if (command.changeState) {
        for (const id of this.actorTargets(state, command.changeState)) {
          const record = this.actorRecord(id);
          record.states = command.changeState.add
            ? (record.states.includes(command.changeState.state) ? record.states : [...record.states, command.changeState.state])
            : record.states.filter(stateId => stateId !== command.changeState.state);
        }
      }
      if (command.recoverAll) for (const id of this.actorTargets(state, command.recoverAll)) {
        const record = this.actorRecord(id);
        record.states = []; record.hp = record.maxHp; record.mp = record.maxMp; record.dead = false;
      }
      if (command.changeSkill) {
        for (const id of this.actorTargets(state, command.changeSkill)) {
          const skill = command.changeSkill.skillVariable !== undefined ? Number(state.game.variable(String(command.changeSkill.skillVariable)) ?? 0) : command.changeSkill.skill;
          if (!Number.isInteger(skill) || skill <= 0) { console.warn(`MWGP changeSkill names an invalid skill id ${skill}; skipping`); continue; }
          const record = this.actorRecord(id);
          record.skills = command.changeSkill.learn
            ? (record.skills.includes(skill) ? record.skills : [...record.skills, skill])
            : record.skills.filter(skillId => skillId !== skill);
        }
      }
      if (command.changeEquipment) {
        let { actor, slot, item } = command.changeEquipment;
        if (command.changeEquipment.itemVariable !== undefined) {
          item = Number(state.game.variable(String(command.changeEquipment.itemVariable)) ?? 0);
          const itemKind = Number(project.itemKinds?.[item] || 0);
          slot = itemKind === 1 ? 1 : itemKind;
          if (!itemKind) { console.warn('MWGP equipment variable names an id that is not a weapon or armor', item); return; }
        }
        const { party, actorVariable } = command.changeEquipment;
        const ids = party ? [...(this.rpgExtra.party || [])] : [actorVariable !== undefined ? Number(state.game.variable(String(actorVariable)) ?? 0) : actor];
        for (const id of ids) {
          const record = this.actorRecord(id);
          if (Number(slot) === 6) record.equips = {};   // take off everything
          else if (item) record.equips[String(slot)] = { id: Number(item), kind: Number(slot) === 1 ? 'weapon' : 'armor' };
          else delete record.equips[String(slot)];
        }
      }
      if (command.changeProfile) this.actorRecord(command.changeProfile.actor).profile = command.changeProfile.profile;
    }
    // ---- system settings (commands 132-140, 216, 281, 323 and the access flags 134-137) ------------------
    // Game_System keeps these; saves round-trip them through rpgExtra.system. Only menuAccess, saveAccess and
    // the battle/victory/defeat audio have a consumer here; see the compatibility notes in convert-mv.js.
    setSystemFlag({ key, value }) {
      if (key === 'changeBattleCommands') {
        const mode = Number(value?.mode || 0);
        const actorIds = mode === 0 ? [...(this.rpgExtra.party || [])]
          : [mode === 2 ? Number(this.gameState.variable(String(value.actorId)) ?? 0) : Number(value.actorId)];
        const commandId = Number(value?.commandId || 0);
        const definition = project.database?.battleCommands?.[commandId];
        for (const id of actorIds) {
          const actor = project.database?.actors?.[Number(id)];
          if (!actor || !id) continue;
          const record = this.actorRecord(id);
          const commands = [...(record.battleCommands ?? actor.battleCommands ?? [])].filter(command => Number(command) > 0);
          if (value?.add) {
            if (!definition) { console.warn(`MWGP Change Battle Commands: invalid command ${commandId}`); continue; }
            if (!commands.includes(commandId) && commands.length < 6) commands.push(commandId);
          } else if (commandId === 0) commands.length = 0;
          else { const index = commands.indexOf(commandId); if (index >= 0) commands.splice(index, 1); }
          record.battleCommands = commands;
        }
        return;
      }
      const comboActor = /^battleCombo:(\d+)$/.exec(String(key));
      if (is2k3 && comboActor) {
        const actorId = Number(comboActor[1]);
        // Game_Interpreter_Battle::CommandEnableCombo ignores actors outside the party.
        if ((this.rpgExtra.party || []).some(id => Number(id) === actorId)) {
          const record = this.actorRecord(actorId);
          record.battleCombo = {
            command: Math.trunc(Number(value?.command ?? -1)),
            multiple: Math.max(1, Math.trunc(Number(value?.multiple ?? 1)) || 1),
          };
        }
        return;
      }
      if (key === 'atbMode' && is2k3) {
        const system = this.rpgExtra.system ||= {};
        system.atbMode = system.atbMode !== true;
        return;
      }
      (this.rpgExtra.system ||= {})[key] = value;
      if (key === 'encounterAccess') this.rearmEncounter();
      if (/^vehicleImage:[012]$/.test(String(key))) this.refreshVehicleSprites();
    }
    // 312 MP, 315 EXP, 317 parameter, 326 TP. TP has no battle model, so it is only recorded on the actor.
    applyActorStat(state, spec) {
      for (const id of this.actorTargets(state, spec)) {
        const record = this.actorRecord(id);
        const amount = this.resolveAmount(state, spec.amount) * (Number(spec.sign) < 0 ? -1 : 1);
        if (spec.stat === 'mp') record.mp = Math.max(0, Math.min(record.maxMp, Number(record.mp ?? record.maxMp) + amount));
        else if (spec.stat === 'tp') record.tp = Math.max(0, Math.min(100, Number(record.tp || 0) + amount));
        else if (spec.stat === 'param') { const bonus = (record.paramPlus ||= {}); bonus[spec.param] = Number(bonus[spec.param] || 0) + amount; }
        else if (spec.stat === 'exp') {
          // Game_Actor.changeExp(currentExp + value): the level follows the experience table.
          const klass = project.database?.classes?.[Number(record.classId || 0)];
          const before = Number(record.level || 1);
          record.exp = Math.max(0, Number(record.exp ?? expForLevel(klass, before)) + amount);
          const max = Number(project.database?.actors?.[Number(id)]?.maxLevel || 99);
          while (record.level < max && record.exp >= expForLevel(klass, record.level + 1)) record.level++;
          while (record.level > 1 && record.exp < expForLevel(klass, record.level)) record.level--;
          if (record.level !== before) this.refreshActorStats(id, record);
        }
      }
    }
    changeActorText({ actor, field, text }) { this.actorRecord(actor)[field] = text; }
    changeActorImages(spec) {
      Object.assign(this.actorRecord(spec.actor), { characterName: spec.characterName, characterIndex: spec.characterIndex, faceName: spec.faceName, faceIndex: spec.faceIndex, battlerName: spec.battlerName });
      const partyIndex = (this.rpgExtra.party || []).findIndex(id => Number(id) === Number(spec.actor));
      if (partyIndex === 0) this.refreshPartyVisuals();
      else if (partyIndex > 0) this.buildFollowers(this.world);
    }
    // 124 Control Timer: counts down in seconds while the map runs; condition 111/timer reads it, and
    // Sprite_Timer shows the remaining time at the top right of the screen while it works.
    // 124 Control Timer: counts down in seconds while the map runs; condition 111/timer reads it, and
    // Sprite_Timer shows the remaining time at the top right of the screen while it works. RPG2003 has
    // two independent timers: id 0 lives in rpgExtra.timer (existing saves keep working), id 1 in
    // rpgExtra.timer2. Conditions and the kind-7 operand read the first unless the command names id 1.
    setTimer(spec, state) {
      const key = Number(spec.id) >= 1 ? 'timer2' : 'timer';
      const get = () => this.rpgExtra[key];
      if (spec.stop) { const t = get(); if (t) t.working = false; this.hideTimer(spec.id); return; }
      // RM2000/2003 split the engine's one timer command in three: set the time (without starting), start, stop.
      if (spec.set !== undefined || spec.setVariable !== undefined) {
        const seconds = spec.set !== undefined ? Number(spec.set) : Number(state?.game?.variable(String(spec.setVariable)) || 0);
        const t = get();
        this.rpgExtra[key] = { seconds: Math.max(0, seconds), working: Boolean(t?.working) };
        return;
      }
      if (spec.resume) { const t = get(); if (t) { t.working = true; this.showTimer(spec.id); } return; }
      this.rpgExtra[key] = { seconds: Math.max(0, Number(spec.start || 0)), working: true };
      this.showTimer(spec.id);
    }
    tickTimer(dt) {
      for (const id of [0, 1]) {
        const timer = this.rpgExtra[Number(id) >= 1 ? 'timer2' : 'timer'];
        if (!timer?.working) { this.hideTimer(id); continue; }
        timer.seconds = Math.max(0, timer.seconds - dt);
        if (timer.seconds <= 0) timer.working = false;   // the engine's onExpire aborts a battle; on the map nothing else happens
        this.updateTimerDisplay(id);
      }
    }
    // Sprite_Timer: a small dark band with the M:SS count, top right, above the map and below the windows;
    // the second timer stacks underneath while it works.
    showTimer(id = 0) {
      this.timerBoxes ||= {};
      if (this.timerBoxes[id] || typeof mwg === 'undefined' || !this.stage) return;
      try {
        const slot = this.rpgExtra[Number(id) >= 1 ? 'timer2' : 'timer'];
        const band = new mwg.TintedSprite({ texture: gradientTexture(mwg) });
        band.width = 110; band.height = 32;
        const label = new mwg.Label({ text: formatTimer(slot?.seconds), size: 20, color: 0xffffff, align: 'right' });
        label.anchor?.set(1, 0); label.x = 102; label.y = 5;
        const box = new mwg.Container2D();
        box.addChild(band); box.addChild(label);
        box.x = Math.max(0, (game.width || 816) - 118); box.y = 8 + Number(id) * 40;
        this.stage.addChild(box);
        this.timerBoxes[id] = { box, label, shown: null };
        this.updateTimerDisplay(id, true);
      } catch { this.timerBoxes[id] = null; }
    }
    updateTimerDisplay(id = 0, force = false) {
      const timer = this.rpgExtra[Number(id) >= 1 ? 'timer2' : 'timer'];
      if (!timer?.working) { this.hideTimer(id); return; }
      this.timerBoxes ||= {};
      if (!this.timerBoxes[id]) { this.showTimer(id); return; }
      const text = formatTimer(timer.seconds);
      const shown = this.timerBoxes[id];
      if (force || text !== shown.shown) { shown.shown = text; try { shown.label.setText ? shown.label.setText(text) : (shown.label.text = text); } catch { /* label gone */ } }
    }
    hideTimer(id) {
      const ids = id === undefined ? Object.keys(this.timerBoxes || {}) : [id];
      for (const key of ids) {
        const box = this.timerBoxes?.[key];
        if (!box) continue;
        box.box.removeFromParent?.();
        box.box.destroy?.({ children: true });
        delete this.timerBoxes[key];
      }
    }
    // 206 Get on/off Vehicle, the same action as pressing the vehicle key facing one.
    boardVehicle() { this.tryVehicleAction(); }
    // 261 Play Movie: a full-screen <video> over the canvas, awaited to its end. A missing file or a blocked
    // playback resolves at once with a warning, so an event never hangs on it. A click skips it.
    playMovie({ name }) {
      const url = project.assets ? `${project.assets.root}/movies/${encodeURIComponent(name)}.webm` : null;
      if (!url || typeof document === 'undefined') { console.warn(`MWGP movie '${name}' cannot be played here`); return Promise.resolve(); }
      return new Promise(resolve => {
        const video = document.createElement('video');
        Object.assign(video.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', background: '#000', zIndex: 9999, objectFit: 'contain' });
        video.src = assetUrl(url); video.autoplay = true; video.playsInline = true;
        let finished = false;
        const done = () => { if (finished) return; finished = true; video.remove(); resolve(); };
        video.addEventListener('ended', done);
        video.addEventListener('click', done);
        video.addEventListener('error', () => { console.warn(`MWGP movie '${name}' failed to load`); done(); });
        document.body.appendChild(video);
        video.play?.().catch(() => { console.warn(`MWGP movie '${name}' was blocked from playing`); done(); });
      });
    }
    // 339 Force Action (only inside a troop event; elsewhere the engine has no battler to act).
    async forceAction(spec) {
      if (!this.battleControls?.forceAction) { this.unsupportedCommand('forceAction', spec); return; }
      await this.battleControls.forceAction(spec);
      this.refreshBattleStage();
    }
    // ---- battle status panel: name, HP / MP / TP gauges (the engine's gauge colours) -------------------------------
    // Top right of the stage, clear of the message box at the bottom. One row per battle member.
    buildBattleStatus(stage, actors) {
      const palette = gaugePalette();
      const scale = game.height / Number(project.display?.height || 624);
      const rowHeight = 30 * scale, gaugeHeight = (project.source?.engine === 'rpg-maker-mz' ? 12 : 6) * scale;
      const showTp = project.database?.system?.optDisplayTp !== false;
      const width = (showTp ? 560 : 430) * scale;
      const panel = new mwg.Container2D();
      const back = new mwg.TintedSprite({ texture: this.battleShadeTexture });
      back.width = width; back.height = actors.length * rowHeight + 12 * scale; back.alpha = 0.6;
      panel.addChild(back);
      const gradient = (from, to) => {
        const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 1;
        const context = canvas.getContext('2d');
        const fill = context.createLinearGradient(0, 0, 64, 0);
        const css = value => `#${value.toString(16).padStart(6, '0')}`;
        fill.addColorStop(0, css(from)); fill.addColorStop(1, css(to));
        context.fillStyle = fill; context.fillRect(0, 0, 64, 1);
        return mwg.Texture2D.from(canvas);
      };
      const rows = actors.map((actor, index) => {
        const y = 6 * scale + index * rowHeight;
        const name = new mwg.Label({ text: actor.name, size: 18 * scale, color: palette.text });
        name.x = 8 * scale; name.y = y; panel.addChild(name);
        const gauge = (label, x, w, colors) => {
          const caption = new mwg.Label({ text: label, size: 14 * scale, color: palette.crisis });
          caption.x = x; caption.y = y; panel.addChild(caption);
          const bar = new mwg.Bar({ width: w, height: gaugeHeight, value: 1, max: 1, fillTexture: gradient(colors[0], colors[1]), background: palette.gaugeBack });
          bar.x = x; bar.y = y + 20 * scale; panel.addChild(bar);
          const value = new mwg.Label({ text: '', size: 14 * scale, color: palette.text, align: 'right' });
          value.anchor?.set(1, 0); value.x = x + w; value.y = y; panel.addChild(value);   // right-aligned to the gauge's end
          return { bar, value, w };
        };
        return { actor, hp: gauge('HP', 150 * scale, 120 * scale, palette.hp), mp: gauge('MP', 290 * scale, 120 * scale, palette.mp), tp: showTp ? gauge('TP', 430 * scale, 110 * scale, palette.tp) : null, name };
      });
      panel.x = game.width - width - 8 * scale; panel.y = 8 * scale;
      stage.addChild(panel);
      this.battleStatus = { panel, rows };
      this.refreshBattleStatus();
    }
    refreshBattleStatus() {
      const palette = gaugePalette();
      for (const row of this.battleStatus?.rows || []) {
        const { actor } = row;
        const set = (part, value, max) => {
          if (!part) return;
          part.bar.setValue(max > 0 ? Math.max(0, Math.min(1, value / max)) : 0, 1);
          part.value.setText(max > 0 ? `${Math.max(0, Math.round(value))}/${Math.round(max)}` : `${Math.round(value)}`);
        };
        set(row.hp, actor.hp, actor.mhp); set(row.mp, actor.mp, actor.mmp);
        if (row.tp) { row.tp.bar.setValue(Math.max(0, Math.min(1, actor.tp / 100)), 1); row.tp.value.setText(String(Math.round(actor.tp))); }
        // Window_Base.hpColor: knockout when dead, crisis under a quarter, else normal.
        row.name.setColor(actor.dead ? palette.knockout : actor.isDying ? palette.crisis : palette.text);
      }
    }
    // ---- actor poses (Sprite_Actor motions) -----------------------------------------------------------------------
    svEntry(actor) { return this.battleActorSprites?.find(entry => entry.actor === actor && entry.sheet) || null; }
    svMotion(actor, name) {
      const entry = this.svEntry(actor);
      if (entry) entry.motion = { name, elapsed: 0, oneShot: !SV_MOTIONS[name]?.loop };
    }
    updateBattlePoses(dt) {
      const database = project.database;
      for (const entry of this.battleActorSprites || []) {
        if (!entry.sheet) continue;
        entry.motion ||= { name: 'wait', elapsed: 0, oneShot: false };
        const current = entry.motion;
        if (!current.oneShot && !entry.hold) {
          // An idle pose follows the battler: dead, asleep, guarding, dying...
          const idle = svIdleMotion(entry.actor, database);
          if (current.name !== idle) { current.name = idle; current.elapsed = 0; }
        }
        current.elapsed += dt;
        const { pattern, done } = svPattern(current.name, current.elapsed);
        if (done) { entry.motion = { name: entry.hold || svIdleMotion(entry.actor, database), elapsed: 0, oneShot: false }; continue; }
        const texture = entry.sheet.get(svCell(current.name, pattern));
        if (texture && entry.sprite.texture !== texture) entry.sprite.texture = texture;
      }
    }
    // ---- battle effects: damage popups, hit shakes, attack steps, skill animations ---------------------------------
    // Popups use mwg' FloatingTextStack (stacked, rising, fading numbers). Motions are small offsets applied to
    // a sprite's stored home position and always return to it. None of this changes the battle's outcome: the runner
    // reports what happened through hooks.onUse / hooks.onEffect and this only draws it.
    battleSpriteFor(battler) {
      return (battler.isActor ? this.battleActorSprites : this.battleSprites)?.find(entry => (entry.actor || entry.enemy) === battler)?.sprite || null;
    }
    battlePointFor(battler) {
      const sprite = this.battleSpriteFor(battler);
      if (sprite) return { x: sprite.fxBase?.x ?? sprite.x, y: (sprite.fxBase?.y ?? sprite.y) - (sprite.height || 0) / 2, feetY: sprite.fxBase?.y ?? sprite.y, height: sprite.height || 0, sprite };
      const index = Number(battler.index || 0);
      return battler.isActor ? { x: game.width * 0.78, y: game.height * (0.45 + index * 0.06), feetY: game.height * (0.5 + index * 0.06), height: 0 } : { x: game.width * (0.25 + index * 0.1), y: game.height * 0.4, feetY: game.height * 0.45, height: 0 };
    }
    battleMotion(sprite, motion) {
      if (!sprite) return;
      sprite.fxBase ||= { x: sprite.x, y: sprite.y };
      this.battleFx.motions = this.battleFx.motions.filter(entry => entry.sprite !== sprite);   // a new motion replaces a running one
      this.battleFx.motions.push({ sprite, t: 0, ...motion });
    }
    battleUse({ subject, item, isItem }) {
      if (subject.isActor) this.svMotion(subject, svActionMotion(subject, item, isItem, project.database));
      // The attacker steps toward the enemy (actors move left, enemies right) and back.
      const sprite = this.battleSpriteFor(subject);
      if (sprite) this.battleMotion(sprite, { kind: 'step', dx: (subject.isActor ? -1 : 1) * 24 * (sprite.scale?.x || 1), dur: 0.35 });
    }
    battleEffect(effect) {
      if (!this.battleFx) return;
      const { target, kind } = effect;
      const point = this.battlePointFor(target);
      const push = (text, color, size = 22) => this.battleFx.stack.push({ text, color, size, x: point.x, y: point.y, key: target.isActor ? `a${target.index}` : `e${target.index}` });
      if (target.isActor) { if (kind === 'miss') this.svMotion(target, 'evade'); else if (effect.hp < 0) this.svMotion(target, 'damage'); }
      if (kind === 'miss') { push('Miss', 0xb0b0b0, 18); return; }
      if (effect.hp) {
        const amount = Math.abs(effect.hp);
        if (effect.hp < 0) { push(String(amount), target.isActor ? 0xff7070 : 0xffffff, effect.critical ? 30 : 22); this.battleMotion(point.sprite, { kind: 'shake', amp: 6 * (point.sprite?.scale?.x || 1), dur: 0.3 }); }
        else push(String(amount), 0x90ee90);
      }
      if (effect.mp) push(String(Math.abs(effect.mp)), effect.mp < 0 ? 0xc090ff : 0x80c8ff, 18);
      if (effect.animationId > 0) this.playBattleAnimation(effect.animationId, point).catch(error => console.warn('MWGP battle animation failed', error));
    }
    // The animation's sheets load on first use (only the current map's event animations are preloaded).
    async playBattleAnimation(id, point) {
      const animation = project.database?.animations?.[id];
      if (!animation || !this.battleStage || !project.assets?.animations) return;
      for (const name of [animation.animation1Name, animation.animation2Name].filter(Boolean)) {
        if (animationSheets.has(name)) continue;
        const url = `${project.assets.root}/img/animations/${encodeURIComponent(name)}.png`;
        if (await loadResource(url).then(() => true, () => false)) animationSheets.set(name, mwg.SpriteSheet.grid(url, 192));
      }
      if (!this.battleStage) return;   // the battle ended while the sheets loaded
      const y = animation.position === 3 ? game.height / 2 : animation.position === 2 ? point.feetY : animation.position === 0 ? point.feetY - point.height : point.y;
      await this.playAnimationAt({ animation: id, x: animation.position === 3 ? game.width / 2 : point.x, y, wait: false, parent: this.battleStage });
    }
    updateBattleFx(dt) {
      const fx = this.battleFx;
      if (!fx) return;
      fx.stack.update(dt);
      fx.motions = fx.motions.filter(motion => {
        motion.t += dt;
        const base = motion.sprite.fxBase || { x: motion.sprite.x, y: motion.sprite.y };
        const done = motion.t >= motion.dur;
        const k = Math.min(1, motion.t / motion.dur);
        if (done) { motion.sprite.x = base.x; motion.sprite.y = base.y; return false; }
        if (motion.kind === 'shake') motion.sprite.x = base.x + Math.sin(motion.t * 70) * motion.amp * (1 - k);
        else motion.sprite.x = base.x + motion.dx * Math.sin(Math.PI * k);
        return true;
      });
    }
    // 233 Rotate Picture: Game_Picture.rotate(speed) turns the picture speed / 2 degrees every frame (60 per second),
    // about its origin; a new Show Picture resets it (the sprite is recreated).
    rotatePicture({ id, speed }) {
      const sprite = this.picture(id);
      if (sprite) sprite.pictureRotateSpeed = Number(speed) / 2 * 60 * Math.PI / 180;
    }
    // 285 Get Location Info, evaluated with Game_Map's own rules: terrainTag is the first non-zero flags>>12 from
    // the top layer down, tileId(x, y, z) reads one layer, regionId is layer 5, eventIdXy is the first event there.
    locationInfo(state, spec) {
      const read = key => Number(state.game.variable(String(key)) ?? 0);
      const x = spec.x !== undefined ? spec.x : read(spec.xVar), y = spec.y !== undefined ? spec.y : read(spec.yVar);
      const inside = x >= 0 && y >= 0 && x < map.width && y < map.height;
      const size = map.width * map.height;
      const tile = layer => (inside ? map.data?.[layer * size + y * map.width + x] || 0 : 0);
      let value = 0;
      if (spec.info === 0) { for (const layer of [3, 2, 1, 0]) { const tag = Number(tilesetFlags[tile(layer)] ?? 0) >> 12; if (tag > 0) { value = tag; break; } } }
      else if (spec.info === 1) {
        // Game_Map::GetEventAt(..., false) walks the map event list backwards
        // and returns the first event at the coordinate, whether its page is
        // active or not. This matters when events overlap: the last map event
        // wins, and a moved/cloned event uses its current coordinates.
        const event = [...(mapEntry.mwgEvents || [])].reverse().find(candidate => Number(candidate.x) === x && Number(candidate.y) === y && !this.erasedEvents.has(candidate.id));
        value = Number(event?.id ?? 0) || 0;
      }
      else if (spec.info >= 2 && spec.info <= 5) value = tile(spec.info - 2);
      else value = tile(5);
      state.game.setVariable(String(spec.variable), value);
    }
    // 104 Select Item: picks from the inventory items of one item type (1 regular, 2 key, 3 hidden A, 4 hidden B)
    // and stores the item id in the variable, 0 when cancelled.
    async selectItem(state, spec) {
      const items = project.database?.items || {};
      const owned = Object.entries(this.rpgExtra.items || {}).filter(([id, count]) => count > 0 && Number(items[id]?.itypeId ?? 1) === Number(spec.itemType));
      if (!owned.length) { state.game.setVariable(String(spec.variable), 0); return; }
      const pick = createPicker(request => this.presentDialogue(request), project.database?.system?.terms);
      const chosen = await pick('', owned.map(([id, count]) => ({ label: `${items[id]?.name || `#${id}`} ×${count}`, id: Number(id) })));
      state.game.setVariable(String(spec.variable), chosen?.id ?? 0);
    }
    // 340 Abort Battle and 334 Enemy Recover All (troop events only).
    abortBattle() {
      if (!this.battleControls?.abort) { this.unsupportedCommand('abortBattle', {}); return; }
      this.battleControls.abort();
    }
    // 337 Show Battle Animation: drawn on each targeted enemy's sprite; the troop event does not wait for it.
    enemyAnimation(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'enemyAnimation')) {
        const point = this.battlePointFor(enemy);
        if (point && spec.animation > 0) this.playBattleAnimation(spec.animation, point).catch(error => console.warn('MWGP battle animation failed', error));
      }
    }
    enemyRecoverAll(spec) {
      for (const enemy of this.battleEnemyTargets(spec, 'enemyRecoverAll')) {
        for (const state of [...(enemy.states || [])]) enemy.removeState?.(state.id);
        enemy.hp = enemy.mhp; enemy.mp = enemy.mmp;
      }
    }
    // Game_Party.maxBattleMembers: 4 in the engine; a project or plugin setting (`system.maxBattleMembers`) may raise it.
    maxBattleMembers() { return Math.max(1, Number(this.rpgExtra.system?.maxBattleMembers ?? project.database?.system?.maxBattleMembers ?? 4)); }
    // 354 Return to Title Screen.
    returnToTitle() {
      try { this.saves.delete('runtime-transition'); } catch { /* headless */ }
      const url = new URL(globalThis.location.href); url.search = ''; url.searchParams.set('id', new URLSearchParams(globalThis.location.search).get('id') || '');
      globalThis.location.href = url.toString();
    }
    setTransparent(transparent) {
      // MV draws a transparent player at reduced opacity rather than hiding it.
      // Route opacity steps (code 42) carry an exact alpha instead of the flag.
      const target = transparent && typeof transparent === 'object' ? String(transparent.target || 'player') : 'player';
      const value = transparent && typeof transparent === 'object' ? transparent.value : transparent;
      const alpha = typeof value === 'number' ? Math.max(0, Math.min(1, value)) : (value ? 160 / 255 : 1);
      if (target === 'player') { if (this.player) this.player.alpha = alpha; return; }
      const eventId = target.startsWith('event:') ? target.slice(6) : '';
      const item = (this.eventSprites || []).find(entry => String(entry.event.id) === eventId);
      this.eventAlpha.set(eventId, alpha);
      if (item) item.sprite.alpha = alpha;
    }
    // EasyRPG Destroy Map Event: the same removal as Erase Event, for the event named by id (or by a variable's value).
    destroyMapEvent(state, spec) {
      let id = spec.idVar !== undefined ? Number(state.game.variable(spec.idVar)) : Number(spec.id);
      if (id === 0 || id === 10005) id = Number(this.currentEvent?.id);
      const event = (mapEntry?.mwgEvents || []).find(candidate => Number(candidate.id) === id);
      if (!event) { console.warn(`MWGP destroyMapEvent: no event ${id} on this map; skipping`); return; }
      this.eraseEvent(event);
    }
    eraseEvent(target) {
      const event = target || this.currentEvent;
      if (!event || this.erasedEvents.has(event.id)) return;
      this.erasedEvents.add(event.id);
      const index = (this.eventSprites || []).findIndex(item => item.event === event);
      if (index >= 0) {
        const [item] = this.eventSprites.splice(index, 1);
        this.stage.removeChild(item.sprite);
        item.sprite.destroy();
      }
    }
    screenTint({ tone, duration, wait }) {
      if (!this.screenEffects) return Promise.resolve();
      const [red = 0, green = 0, blue = 0, gray = 0] = tone || [];
      const value = { red: Number(red) || 0, green: Number(green) || 0, blue: Number(blue) || 0, gray: Number(gray) || 0 };
      // mwg's ScreenEffects.tone applies the exact RGSS/MV tone (a per-channel offset plus a gray
      // desaturation) as a live filter over the world layer, interpolated over the command's duration.
      if (!value.red && !value.green && !value.blue && !value.gray) this.screenEffects.clearTone?.();
      else if (typeof this.screenEffects.tone === 'function') this.screenEffects.tone(value, Math.max(0, Number(duration) || 0));
      else this.screenEffects.setTone?.(value);
      const seconds = Math.max(0, Number(duration) || 0);
      return wait ? new Promise(resolve => setTimeout(resolve, seconds * 1000)) : Promise.resolve();
    }
    screenShake({ power, speed, duration, wait }) {
      // mwg Camera.shake owns the offset; without a camera (pure-canvas path) the local jitter stays.
      const seconds = Math.max(0, Number(duration) || 0);
      const magnitude = Math.max(0, Number(power) || 0);
      if (this.camera?.shake) this.camera.shake(magnitude, seconds);
      else this.shake = { power: magnitude, speed: Number(speed || 5), until: Date.now() + seconds * 1000 };
      return wait ? new Promise(resolve => setTimeout(resolve, seconds * 1000)) : Promise.resolve();
    }
    // Event-script Ruby (XP/VX/Ace) that the converter transpiled to JS; see rgss-script.js.
    async runScript(script, state) {
      const result = await this.rgss.run(script, state, this.currentEvent);
      await this.runGameSceneRequest();
      return result;
    }
    // A scene the game's own script asked for (`$scene = Scene_Menu.new`):
    // run its main loop with the map paused underneath (its Sprites and
    // Windows draw on the RGSS screen, its Input reads the keyboard probe).
    // Returning to a Scene_Map, or a scene that fails, lands back on the map.
    async runGameSceneRequest() {
      if (this.gameSceneRunning) return;
      const request = this.rgss.takeSceneRequest?.();
      if (!request) return;
      const name = request?.constructor?.name || '';
      if (/map/i.test(name)) return;
      this.gameSceneRunning = true;
      this.gameScene = request;
      try { await request.main(); }
      catch (error) { console.warn(`MWGP game scene ${name || '(unnamed)'} failed; returning to the map`, error); }
      finally { this.gameScene = null; this.gameSceneRunning = false; }
      return this.runGameSceneRequest();
    }
    evalScriptCondition(script, state) { return script?.async && this.rgss.evaluateAsync ? this.rgss.evaluateAsync(script, state, this.currentEvent) : this.rgss.evaluate(script, state, this.currentEvent); }
    pluginCommand(command, state) {
      // The game's own plugins: MV's `Game_Interpreter#pluginCommand` chain, or the MZ command the named plugin registered.
      if (this.rgss.pluginCommand?.(command?.name, command?.args, state, this.currentEvent, { plugin: command?.plugin, params: command?.params })) return;
      this.unsupportedCommand('pluginCommand', command?.raw || command);
    }
    unsupportedCommand(kind, detail) {
      // MV script/plugin commands execute RPG Maker's own Ruby/JS context, which
      // a converted manifest cannot carry: warn loudly instead of pretending.
      console.warn(`MWGP ${kind} is not playable without RPG Maker and was skipped`, detail);
    }
    overlayTarget(target) {
      // Origins ride the sprite's center-x/feet (natural sprite height, not
      // one tile) so balloons and animations sit on tall characters' heads.
      if (target === -1) {
        if (!this.player || !this.mover) return null;
        return { x: this.player.x + this.playerSize.w / 2, feetY: this.player.y + this.playerSize.h, h: this.playerSize.h };
      }
      const id = target === 0 && this.currentEvent ? this.currentEvent.id : target;
      const item = (this.eventSprites || []).find(entry => String(entry.event.id) === String(id));
      if (!item) return null;
      return { x: item.sprite.x + item.w / 2, feetY: item.sprite.y + item.h, h: item.h };
    }
    showBalloon(command) {
      const origin = this.overlayTarget(command.target);
      const row = Math.max(0, Math.min(14, Number(command.balloon || 1) - 1));
      if (!origin || !balloonSheet) {
        console.warn(`MWGP balloon ${command.balloon} has no target or Balloon.png; skipping`);
        return Promise.resolve();
      }
      // The sheet is 8 frames per balloon row (measured 384x720 on real data).
      // MV bounces the icon for ~1.2s; here it rises slightly while cycling once.
      const container = new mwg.Container2D();
      container.x = origin.x; container.y = origin.feetY - origin.h - tileSize / 2;
      const sprite = new mwg.TintedSprite({ texture: balloonSheet.get(row * 8) });
      sprite.anchor?.set(0.5);
      sprite.width = tileSize; sprite.height = tileSize;
      container.addChild(sprite);
      this.overlayLayer.addChild(container);
      return new Promise(resolve => {
        this.overlayAnims.push({
          kind: 'balloon', container, sheet: balloonSheet, base: row * 8,
          frameCount: 8, fps: 8, elapsed: 0, duration: 1, rise: tileSize / 3,
          lastFrame: -1, resolve: command.wait ? resolve : null
        });
        if (!command.wait) resolve();
      });
    }
    playAnimation(command) {
      const origin = this.overlayTarget(command.target);
      const animation = project.database?.animations?.[command.animation];
      if (!origin || !animation) {
        console.warn(`MWGP animation ${command.animation} has no target or data; skipping`);
        return Promise.resolve();
      }
      const anchorY = animation.position === 3
        ? game.height / 2
        : animation.position === 2 ? origin.feetY : animation.position === 0 ? origin.feetY - origin.h : origin.feetY - origin.h / 2;
      return this.playAnimationAt({ ...command, x: animation.position === 3 ? game.width / 2 : origin.x, y: anchorY });
    }
    playAnimationAt(command) {
      const animation = project.database?.animations?.[command.animation];
      if (!animation) {
        console.warn(`MWGP animation ${command.animation} has no data; skipping`);
        return Promise.resolve();
      }
      const frames = animation.frames || [];
      const container = new mwg.Container2D();
      container.x = Number(command.x || 0);
      container.y = Number(command.y || 0);
      const parent = command.parent || this.overlayLayer;
      parent.addChild(container);
      // MV advances animation frames at ~12fps; timings (per-frame SE/flash)
      // have no player equivalent and are skipped.
      const duration = Math.max(0.1, frames.length / 12);
      return new Promise(resolve => {
        this.overlayAnims.push({
          kind: 'animation', container, parent, animation, frames, frameCount: frames.length,
          fps: 12, elapsed: 0, duration,
          lastFrame: -1, resolve: command.wait ? resolve : null
        });
        if (!command.wait) resolve();
      });
    }
    drawOverlayFrame(anim, frame) {
      if (anim.kind === 'balloon') {
        const sprite = anim.container.children[0];
        if (sprite) sprite.texture = anim.sheet.get(anim.base + Math.min(anim.frameCount - 1, frame));
        return;
      }
      // Rebuild the frame's cells. A cell is
      // [pattern, x, y, scale, rotation, mirror, opacity, blend]: pattern
      // indexes the 192px grid, x/y are pixel offsets at MV's 48px grid scale.
      // Rotation is editor degrees; mirror flips horizontally. Blend modes and
      // dual-sheet pattern selection (animation2) are approximated away: cells
      // always read the first available sheet.
      while (anim.container.children.length) {
        const child = anim.container.children[0];
        anim.container.removeChild(child);
        child.destroy();
      }
      const scale = tileSize / 48;
      for (const cell of anim.frames[frame] || []) {
        const [pattern, cx, cy, cscale, rotation, mirror, opacity] = cell;
        // Patterns 0-99 read animation1's sheet, 100 and up animation2's (pattern - 100).
        const second = Number(pattern) >= 100;
        const sheet = animationSheets.get(second ? anim.animation.animation2Name : anim.animation.animation1Name);
        if (!sheet) continue;
        const sprite = new mwg.TintedSprite({ texture: sheet.get(Math.max(0, (pattern || 0) - (second ? 100 : 0))) });
        sprite.anchor?.set(0.5);
        sprite.width = 4 * tileSize * (Number(cscale ?? 100) / 100);
        sprite.height = 4 * tileSize * (Number(cscale ?? 100) / 100);
        sprite.x = Number(cx || 0) * scale;
        sprite.y = Number(cy || 0) * scale;
        sprite.rotation = Number(rotation || 0) * Math.PI / 180;
        if (mirror) sprite.scale.x *= -1;
        sprite.alpha = Math.max(0, Math.min(1, Number(opacity ?? 255) / 255));
        anim.container.addChild(sprite);
      }
    }
    updateOverlayAnims(dt) {
      for (let index = this.overlayAnims.length - 1; index >= 0; index--) {
        const anim = this.overlayAnims[index];
        anim.elapsed += dt;
        const frame = Math.min(anim.frameCount - 1, Math.floor(anim.elapsed * anim.fps));
        if (frame !== anim.lastFrame) { anim.lastFrame = frame; this.drawOverlayFrame(anim, frame); }
        if (anim.kind === 'balloon') anim.container.y -= (anim.rise * dt) / anim.duration;
        if (anim.elapsed >= anim.duration) {
          (anim.parent || this.overlayLayer).removeChild(anim.container);
          anim.container.destroy({ children: true });
          this.overlayAnims.splice(index, 1);
          anim.resolve?.();
        }
      }
    }
    screenFade({ direction, duration }) {
      if (!this.screenEffects) return Promise.resolve();
      if (direction === 'out') this.screenEffects.fadeOut(duration, 0x000000);
      else this.screenEffects.fadeIn(duration, 0x000000);
      // MV always blocks the event until a screen fade completes.
      return new Promise(resolve => setTimeout(resolve, duration * 1000));
    }
    screenFlash({ color, peak, duration, wait }) {
      if (!this.screenEffects) return Promise.resolve();
      this.screenEffects.flash(duration, color, peak);
      return wait ? new Promise(resolve => setTimeout(resolve, duration * 1000)) : Promise.resolve();
    }
    transfer(target, state) {
      const resolved = resolveTransferTarget(target, id => state?.game.variable(String(id)), project.maps);
      if (!resolved) {
        console.warn('MWGP transfer target is invalid; staying on the current map', target);
        if (typeof this.flashTitle === 'function') this.flashTitle('Transfert impossible — voir console (F12)');
        return;
      }
      const { mapId, x, y } = resolved;
      // Transfer Player to the map the player is already on does not reload anything in RPG Maker: the player is moved and
      // the event that asked carries on with its next command. Reloading here would restart that event forever (an
      // autorun event whose first command is such a transfer never finished).
      if (Number(mapId) === Number(mapEntry.id)) {
        this.mover.x = x; this.mover.y = y;
        position.x = x; position.y = y;
        this.updateCamera();
        return;
      }
      try {
        this.saves.save('runtime-transition', this.runtimeState({ mapId, x, y, facing: this.facing, rpg: this.gameState.toJSON(), extra: this.rpgExtra }), { mapId, x, y });
      } catch (error) { console.warn('MWGP transfer save failed; continuing without carried state', error); }
      this.transferring = true;
      const params = new URLSearchParams(location.search);
      params.set('map', String(mapId)); params.set('x', String(x)); params.set('y', String(y));
      params.delete('tileset');
      const changed = this.rpgExtra.mapTilesets?.[String(mapId)];
      if (changed !== undefined) params.set('tileset', String(changed));
      switchMap(params);
      // The event that asked has nothing left to do on this map: unwind it (a reload used to cut it off).
      throw new ExitEventSignal();
    }
    // 282 Change Tileset: the map is rebuilt with the new tileset at the player's position, carrying all state through the
    // same save-and-reload a transfer uses. The event that asked restarts from its first command once after the reload (the
    // scene cannot be rebuilt in place), so it is best placed first in the event; asking again for the tileset already in
    // use does nothing, which is what ends that restart.
    changeTileset({ id }) {
      const target = Number(id);
      if (!project.tilesets?.[target]) { this.unsupportedCommand('changeTileset', { id }); return; }
      if (target === tilesetId) return;
      this.rpgExtra.mapTilesets = { ...(this.rpgExtra.mapTilesets || {}), [String(mapEntry.id)]: target };
      try {
        this.saves.save('runtime-transition', this.runtimeState({ mapId: mapEntry.id, x: this.mover.x, y: this.mover.y, facing: this.facing, rpg: this.gameState.toJSON(), extra: this.rpgExtra }), { mapId: mapEntry.id, x: this.mover.x, y: this.mover.y });
      } catch (error) { console.warn('MWGP tileset change could not carry state; continuing without it', error); }
      this.transferring = true;
      const query = new URLSearchParams(location.search);
      query.set('map', String(mapEntry.id)); query.set('x', String(this.mover.x)); query.set('y', String(this.mover.y)); query.set('tileset', String(target));
      switchMap(query);
      throw new ExitEventSignal();
    }
    // Save/load feedback is a title flash plus a console line: loud enough to
    // tell a working key from a swallowed one, with no new UI primitives.
    flashTitle(text) {
      try {
        const original = document.title;
        document.title = text;
        clearTimeout(this.titleTimer);
        this.titleTimer = setTimeout(() => { document.title = original; }, 1500);
      } catch { /* headless */ }
    }
    saveGame(slot = this.lastSlot || 1) {
      const key = `slot-${slot}`;
      if (slot > 0) this.lastSlot = slot;
      try {
        // Engine Game_System#saveCount: every successful save counts, and the
        // increment rides inside the save written below (Karryn's door scene
        // re-reads it after loading).
        this.rpgExtra.saveCount = (this.rpgExtra.saveCount || 0) + 1;
        this.noteEngineSave();
        this.saves.save(key, this.runtimeState({ mapId: mapEntry.id, x: this.mover.x, y: this.mover.y, facing: this.mover.facing, rpg: this.gameState.toJSON(), extra: this.rpgExtra }), { mapId: mapEntry.id, x: this.mover.x, y: this.mover.y, gold: this.rpgExtra.gold, leader: this.slotLeader() });
        console.info(`MWGP saved ${key} on map ${mapEntry.id} at (${this.mover.x}, ${this.mover.y})`);
        if (slot > 0) this.flashTitle(`✓ Saved (file ${slot})`);
      } catch (error) { console.error('MWGP save failed', error); this.flashTitle('✗ Save failed — see console (F12)'); }
    }
    // MV counts every successful save on `$gameSystem._saveCount` and events
    // gate on it (Karryn's door scene loops its save prompt until the count is
    // nonzero). evaluateValue snapshots the engine synchronously, so the count
    // rides inside the save written above and across transfers like the engine.
    noteEngineSave() {
      if (!this.rgss || this.engineSaveCounted === false) return;
      const count = { game: this.gameState };
      const probe = this.rgss.evaluateValue({ source: 'typeof $gameSystem', mv: true, js: "return (typeof $gameSystem !== 'undefined' && $gameSystem) ? 1 : 0;" }, count, this.currentEvent);
      if (!probe) { this.engineSaveCounted = false; return; }
      this.engineSaveCounted = true;
      this.rgss.evaluateValue({ source: '$gameSystem._saveCount = ($gameSystem._saveCount || 0) + 1;', mv: true, js: 'return ($gameSystem._saveCount = ($gameSystem._saveCount || 0) + 1);' }, count, this.currentEvent);
    }
    // MV's Open Save Screen (code 352) shows the file window: the player picks
    // a slot and cancelling saves nothing. Never a silent write to the last slot.
    async promptSaveGame() {
      const slot = await this.pickSlot(request => this.presentDialogue(request), { forSave: true });
      if (slot) this.saveGame(slot);
    }
    // 2000/2003 Open Load Menu (code 5001): the same file window as MV 352; cancelling loads nothing.
    async promptLoadGame() {
      const slot = await this.pickSlot(request => this.presentDialogue(request), { forSave: false });
      if (slot) this.loadGame(slot);
    }
    // ---- save files: SLOT_COUNT numbered slots, each with a one-line summary ---------------------------------
    slotLeader() {
      const id = Number((this.rpgExtra.party || [])[0]);
      const actor = project.database?.actors?.[id];
      return actor ? { name: actor.name, level: Number(this.rpgExtra.actors?.[String(id)]?.level || actor.initialLevel || 1), hp: Number(this.rpgExtra.actors?.[String(id)]?.hp || 0) } : null;
    }
    savedSlots() {
      const slots = new Map();
      try { for (const item of this.saves.list()) { const match = /^slot-(\d+)$/.exec(item.slot); if (match) slots.set(Number(match[1]), item); } } catch { /* headless */ }
      return slots;
    }
    slotLabel(slot, item) {
      if (!item) return `File ${slot}: —`;
      if (slot === 0) slot = 'Autosave';
      const preview = item.meta?.preview || {};
      const where = (project.maps || []).find(map => Number(map.id) === Number(preview.mapId))?.info?.name || `Map ${preview.mapId}`;
      const who = preview.leader ? `${preview.leader.name} Lv${preview.leader.level}  ` : '';
      return `File ${slot}: ${who}${where}  ${new Date(item.meta.savedAt).toLocaleString()}`;
    }
    // Asks which file (paged); `forSave` lists empty slots too. Resolves to the slot number or null.
    async pickSlot(present, { forSave }) {
      const slots = this.savedSlots();
      const rows = [];
      for (let slot = forSave ? 1 : 0; slot <= SLOT_COUNT; slot++) if (forSave || slots.has(slot)) rows.push({ slot, label: this.slotLabel(slot, slots.get(slot)) });
      if (!rows.length) { await present({ text: 'No saved games yet.' }); return null; }
      const pick = createPicker(present, project.database?.system?.terms);
      const chosen = await pick(forSave ? (project.database?.system?.terms?.messages?.saveMessage || 'Which file would you like to save to?') : (project.database?.system?.terms?.messages?.loadMessage || 'Which file would you like to load?'), rows);
      return chosen?.slot ?? null;
    }
    loadGame(slot = this.lastSlot || 1) {
      try {
        const key = `slot-${slot}`;
        const saved = this.saves.load(key);
        this.lastSlot = slot;
        if (!saved) { this.flashTitle('No save in slot 1 yet'); return false; }
        if (this.mover.isMoving) return false;
        const state = saved.state;
        if (!state || typeof state !== 'object' || !state.rpg) {
          console.warn('MWGP save in slot 1 is unreadable; ignoring it', state);
          this.flashTitle('Sauvegarde illisible — voir console (F12)');
          return false;
        }
        const entry = (project.maps || []).find(map => Number(map.id) === Number(state.mapId));
        if (!entry) {
          console.warn(`MWGP save in slot 1 points at unknown map ${state.mapId}; ignoring it`, state);
          this.flashTitle('Sauvegarde illisible — voir console (F12)');
          return false;
        }
        if (state.extra) this.rpgExtra = { ...freshExtraState(), ...state.extra };
        const pos = sanitizeMapPosition({ x: state.x, y: state.y }, entry);
        if (Number(state.mapId) !== Number(mapEntry.id)) {
          this.mapRuntime = { ...(state.mapRuntime || {}), ...this.mapRuntime };
          try {
            this.saves.save('runtime-transition', { ...state, ...this.runtimeState({}), audio: state.audio, mapId: Number(entry.id), x: pos.x, y: pos.y, extra: this.rpgExtra }, { mapId: Number(entry.id), x: pos.x, y: pos.y });
          } catch (error) { console.warn('MWGP load carry-over save failed; loading the map without carried state', error); }
          const params = new URLSearchParams(location.search);
          params.set('map', String(Number(entry.id))); params.set('x', String(pos.x)); params.set('y', String(pos.y));
          this.transferring = true;
          switchMap(params);
          return true;
        }
        position.x = pos.x; position.y = pos.y; this.facing = state.facing || 'down';
        if (state.audio) this.audio?.restore(state.audio);
        try {
          this.gameState = mwg.Rpg.GameState.fromJSON(state.rpg);
        } catch (error) {
          console.warn('MWGP save in slot 1 has a corrupt game state; ignoring it', error);
          this.flashTitle('Sauvegarde illisible — voir console (F12)');
          return false;
        }
        this.restoreRuntimeState(state);
        this.mover = new mwg.Rpg.GridMover(this.player, position.x, position.y, { tileWidth: tileSize, tileHeight: tileSize, speed: PLAYER_MOVE_SPEED, walkAnimation: direction => `walk-${direction}`, idleAnimation: direction => `idle-${direction}` });
        this.refreshEventSprites();
        this.updateCamera();
        console.info(`MWGP loaded ${key} on map ${state.mapId} at (${pos.x}, ${pos.y})`);
        this.flashTitle('✓ Loaded (slot 1)');
        return true;
      } catch (error) { console.error('MWGP load failed', error); this.flashTitle('✗ Load failed — see console (F12)'); return false; }
    }
    teardown() {
      this.disposed = true;
      this.routeGeneration = (this.routeGeneration || 0) + 1;
      window.removeEventListener('keydown', this.saveKey);
      window.removeEventListener('keydown', this.onRawKeyDown); window.removeEventListener('keyup', this.onRawKeyUp); window.removeEventListener('blur', this.onRawBlur);
      canvas?.removeEventListener('pointerdown', this.onPointerDown);
      canvas?.removeEventListener('pointermove', this.onPointerMove);
      if (this.gathering) { const done = this.gathering; this.gathering = null; done(); }
      this.audio?.stopAll();
      this.windows?.destroy();
    }
  };
  // What the scene cache needs to know about a built map. The class is reusable: entering it again only has to place the
  // player and start the events from their initial state; its atlases are freed when the cache lets it go.
  PlayerScene.cacheKey = `${Number(mapEntry.id)}:${params.has('tileset') ? params.get('tileset') : 'map'}`;
  PlayerScene.enterAt = (x, y) => {
    if (Number.isFinite(x)) position.x = x;
    if (Number.isFinite(y)) position.y = y;
    mapEntry.mwgEvents = structuredClone(pristineEvents);
  };
  PlayerScene.dispose = () => { for (const sheet of ownedAtlases) sheet.texture?.destroy?.(true); };
  return PlayerScene;
  };
  // Scenes kept warm: the map being played, the one just left (a player who turns back finds it built) and one preloaded
  // ahead of a transfer the player is walking towards. Anything else is disposed.
  let active = null, previous = null, preloaded = null, preloading = null;
  const paramsKey = params => `${Number(params.get('map'))}:${params.has('tileset') ? params.get('tileset') : 'map'}`;
  const warm = key => [active, previous, preloaded].find(scene => scene && scene.cacheKey === key) || null;
  const release = scene => { if (scene && scene !== active && scene !== previous && scene !== preloaded) scene.dispose(); };
  const preloadMap = async nextParams => {
    const key = paramsKey(nextParams);
    if (warm(key) || preloading === key) return;
    preloading = key;
    try {
      if (typeof project.loadMap === 'function') await project.loadMap(Number(nextParams.get('map')));
      const scene = await buildScene(nextParams);
      if (warm(scene.cacheKey)) scene.dispose();
      else { const stale = preloaded; preloaded = scene; release(stale); console.info(`MWGP map ${nextParams.get('map')} preloaded`); }
    } catch (error) { console.warn('MWGP map preload failed; the map will load when the player gets there', error); }
    finally { preloading = null; }
  };
  // Enters another map without reloading the page: the caller has saved 'runtime-transition' (as a reload would need) and
  // this builds the next map's scene, points the URL at it and swaps scenes. Any failure falls back to the full reload.
  const switchMap = async nextParams => {
    const url = `${globalThis.location.pathname}?${nextParams}`;
    try {
      if (typeof project.loadMap === 'function') await project.loadMap(Number(nextParams.get('map')));
      history.replaceState(null, '', url);
      const ready = warm(paramsKey(nextParams));
      console.info(`MWGP map ${nextParams.get('map')}: ${ready ? (ready === previous ? 'back to the previous map, still built' : 'preloaded') : 'building'}`);
      const scene = ready || await buildScene(nextParams);
      scene.enterAt(Number(nextParams.get('x')), Number(nextParams.get('y')));
      const staleNeighbour = previous;
      if (scene === preloaded) preloaded = null;
      if (active !== scene) previous = active;
      active = scene;
      release(staleNeighbour);
      globalThis.__mwgpArrival = 'transfer';
      game.switchScene(scene);
    } catch (error) {
      console.warn('MWGP in-page map switch failed; reloading the page instead', error);
      globalThis.location.href = url;
    }
  };
  active = await buildScene();
  await game.start(active);
  return game;
}

// The actions the player reads beyond mwg's keyboard defaults: Shift dashes, and a gamepad drives the same actions
// (A confirms, X dashes, Y opens the menu as 'padMenu' so the keyboard's I and Tab keys keep their behaviour, the
// d-pad and left stick walk). Pad 0 to 3 are bound; a pad that is not connected does nothing.
function bindPlayerInput(mwg) {
  mwg.Input.bind('dash', ['ShiftLeft', 'ShiftRight']);
  // Keys Key Input Processing (2000/2003) can ask for.
  mwg.Input.bind('rm2kCancel', ['Escape', 'KeyX', 'Numpad0']);
  for (let digit = 0; digit <= 9; digit++) mwg.Input.bind(`rm2kDigit${digit}`, [`Digit${digit}`, `Numpad${digit}`]);
  ['NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'NumpadDecimal'].forEach((code, index) => mwg.Input.bind(`rm2kOperator${index}`, [code]));
  for (let pad = 0; pad < 4; pad++) {
    mwg.Input.bindButton('confirm', pad, [0]);
    mwg.Input.bindButton('dash', pad, [2]);
    mwg.Input.bindButton('padMenu', pad, [3]);
    mwg.Input.bindButton('up', pad, [12]);
    mwg.Input.bindButton('down', pad, [13]);
    mwg.Input.bindButton('left', pad, [14]);
    mwg.Input.bindButton('right', pad, [15]);
    mwg.Input.bindAxis('up', pad, 1, -1);
    mwg.Input.bindAxis('down', pad, 1, 1);
    mwg.Input.bindAxis('left', pad, 0, -1);
    mwg.Input.bindAxis('right', pad, 0, 1);
  }
}

// Party changes can make any database actor the leader or a follower, so preload each actor's base character sheet.
function followerCharacterNames(project) {
  return Object.values(project.database?.actors || {}).map(actor => actor?.characterName).filter(Boolean);
}

// A particle bitmap: a white streak, or a white disc for snow, as the engine's Weather sprite draws them.
function weatherTexture(mwg, spec) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, spec.width); canvas.height = Math.max(1, spec.height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  if (spec.circle) {
    context.beginPath();
    context.arc(canvas.width / 2, canvas.height / 2, canvas.width / 2, 0, Math.PI * 2);
    context.fill();
  } else context.fillRect(0, 0, canvas.width, canvas.height);
  return mwg.Texture2D.from(canvas);
}

// The map name band: a horizontal dim gradient, clear at the ends and dark in the middle (Window_MapName).
function gradientTexture(mwg) {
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

function facingOf(dx, dy) {
  if (dy < 0) return 'up';
  if (dy > 0) return 'down';
  return dx < 0 ? 'left' : 'right';
}

// The cells from the start (excluded) to the target (included), following the search's back links.
function tracePath(previous, width, fromX, fromY, toX, toY) {
  const path = [];
  let cell = [toX, toY];
  while (cell[0] !== fromX || cell[1] !== fromY) {
    path.unshift(cell);
    cell = previous.get(cell[1] * width + cell[0]);
  }
  return path;
}

function placeholderSheet() {
  const cells = Array.from({ length: 256 }, (_, i) => `<rect x="${i % 16 * 48}" y="${Math.floor(i / 16) * 48}" width="48" height="48" fill="hsl(${i * 47 % 360} 25% ${28 + i % 12}%)"/>`).join('');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768">${cells}</svg>`)}`;
}

async function buildAutotileSheet(url, slot, mwg, flags = []) {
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

// Every place a command can contain nested command arrays — if/else branches, a loop body,
// or a Show Choices command's per-choice/cancel branches — so asset collectors and
// prepareEventCommands only need to know this shape once.
function childBlocks(command) {
  return [command.then, command.else, command.loop, ...(command.branches || []), command.cancelBranch,
    ...Object.values(command.battle?.branches || {}), ...Object.values(command.inlineStory?.passages || {}), command.shop?.transaction, command.shop?.noTransaction, command.inn?.stay, command.inn?.noStay].filter(Boolean);
}

function collectRouteImageNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.routeImage?.image?.name) names.push(command.routeImage.image.name);
    for (const block of childBlocks(command)) names.push(...collectRouteImageNames(block));
  }
  return names;
}
function collectActorImageNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.changeActorImages?.characterName) names.push(command.changeActorImages.characterName);
    for (const block of childBlocks(command)) names.push(...collectActorImageNames(block));
  }
  return names;
}
function collectVehicleImageNames(commands) {
  const names = [];
  for (const command of commands || []) {
    const flag = command.systemFlag;
    if (/^vehicleImage:[012]$/.test(String(flag?.key || '')) && flag.value?.name) names.push(flag.value.name);
    for (const block of childBlocks(command)) names.push(...collectVehicleImageNames(block));
  }
  return names;
}
function collectPortraitNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.portrait?.name) names.push(command.portrait.name);
    for (const block of childBlocks(command)) names.push(...collectPortraitNames(block));
  }
  return names;
}

function collectPictureNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.picture?.name) names.push(command.picture.name);
    for (const block of childBlocks(command)) names.push(...collectPictureNames(block));
  }
  return names;
}

function collectSoundNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.sound?.name) names.push(command.sound.name);
    for (const block of childBlocks(command)) names.push(...collectSoundNames(block));
  }
  return names;
}

function collectMusicNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.playBgm?.name) names.push({ dir: 'bgm', name: command.playBgm.name });
    if (command.playBgs?.name) names.push({ dir: 'bgs', name: command.playBgs.name });
    for (const block of childBlocks(command)) names.push(...collectMusicNames(block));
  }
  return names;
}

function collectAnimationSheetNames(commands, animations) {
  const names = [];
  for (const command of commands || []) {
    const animation = animations?.[command.animation?.animation];
    if (animation?.animation1Name) names.push(animation.animation1Name);
    if (animation?.animation2Name) names.push(animation.animation2Name);
    for (const block of childBlocks(command)) names.push(...collectAnimationSheetNames(block, animations));
  }
  return names;
}

function collectMeNames(commands) {
  const names = [];
  for (const command of commands || []) {
    if (command.me?.name) names.push(command.me.name);
    for (const block of childBlocks(command)) names.push(...collectMeNames(block));
  }
  return names;
}

// Party, gold and item/weapon/armor counts are player-held MWGP state, not
// mwg GameState (switches/variables only). No starting party is known —
// the manifest carries no System.json party — so it starts empty and only
// changeParty commands populate it.
function freshExtraState() {
  return {
    gold: 0, items: {}, weapons: {}, armors: {}, party: [], actors: {}, playerName: '', system: {}, timer: null, timer2: null,
    steps: 0, playtime: 0, frameCount: 0, saveCount: 0, battleCount: 0, winCount: 0, escapeCount: 0, defeatCount: 0
  };
}

function findPlayerActor(project) {
  const sprite = project.playerSprite || {};
  const actors = Object.values(project.database?.actors || {});
  return Number(actors.find(actor => actor?.characterName === sprite.name && Number(actor.characterIndex) === Number(sprite.index))?.id || 1);
}

function makeBattleEnemy(enemy) {
  const params = enemy.params || [];
  return {
    name: enemy.name || 'Ennemi',
    hp: Math.max(1, Number(params[0] || 1)),
    maxHp: Math.max(1, Number(params[0] || 1)),
    atk: Number(params[2] || 1),
    def: Number(params[3] || 0)
  };
}

// The dialogue-driven battle fallback (no MV-style troop runner exists, see
// roadmap item J): one duel per enemy, minimum 1 damage each way so every
// battle terminates, flee offered only when the troops allow escape.
// Exported pure-of-scene (the `present` dialogue seam is injected) so tests
// can drive win/lose/escape deterministically. Consumes hero/enemies (hp).


export async function runBattleFallback(setup, present) {
  const { hero, enemies, canEscape, onTurn } = setup;
  await present({ text: `Un combat commence contre ${enemies.map(enemy => enemy.name).join(', ')}.` });
  for (const enemy of enemies) {
    if (enemy.appeared === false) continue;
    while (hero.hp > 0 && enemy.hp > 0) {
      const choice = await present({
        text: `${hero.name} (${hero.hp}/${hero.maxHp}) — ${enemy.name} (${enemy.hp}/${enemy.maxHp})`,
        choices: [{ text: 'Attaquer', value: 0 }, ...(canEscape ? [{ text: 'Fuir', value: 1 }] : [])]
      });
      if (Number(choice) === 1) {
        await present({ text: `${hero.name} s'enfuit.` });
        return 'escape';
      }
      const damage = Math.max(1, hero.atk - Math.floor(enemy.def / 2));
      enemy.hp = Math.max(0, enemy.hp - damage);
      await present({ text: `${hero.name} inflige ${damage} dégâts à ${enemy.name}.` });
      if (enemy.hp <= 0) {
        await present({ text: `${enemy.name} est vaincu.` });
        break;
      }
      const retaliation = Math.max(1, enemy.atk - Math.floor(hero.def / 2));
      hero.hp = Math.max(0, hero.hp - retaliation);
      if (onTurn) await onTurn();
      await present({ text: `${enemy.name} inflige ${retaliation} dégâts à ${hero.name}.` });
    }
    if (hero.hp <= 0) {
      await present({ text: `${hero.name} est vaincu.` });
      return 'lose';
    }
  }
  await present({ text: 'Victoire !' });
  return 'win';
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

function assertMoveRouteSupport(mwg) {
  const probe = new mwg.Rpg.GridMover({ x: 0, y: 0 }, 1, 1, { tileWidth: 1, tileHeight: 1, speed: 1e6 });
  const runner = mwg.Rpg.MoveRouteRunner ? new mwg.Rpg.MoveRouteRunner(probe, { steps: [{ step: { dx: 1, dy: 1 } }] }) : null;
  try { runner?.update(1); probe.update(1); } catch { /* reported below */ }
  if (probe.x !== 2 || probe.y !== 2) throw new Error('This mwg build is too old: its MoveRouteRunner lacks diagonal, forward/backward and aimed steps (needs the release after 0.22.0).');
}

// How far (in cells) from a transfer the player is when its destination map starts building in the background.
const PRELOAD_DISTANCE = 20;

// The fixed-destination transfers one event page can make (a variable destination cannot be known ahead), by page.
const transferTargetCache = new WeakMap();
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

class BreakLoopSignal extends Error {}
class ExitEventSignal extends Error {}
// Thrown by a prepared { goto } marker (see prepareEventCommands) and caught by
// the story driver below. A dedicated signal rather than the runner's own goto
// handling because run() throws on goto instead of running it.
export class JumpSignal extends Error {
  constructor(passage) {
    super(`jump to passage "${passage}"`);
    this.passage = passage;
  }
}

// Starting equipment from a database actor row: converters store the five
// loadout ids as numbers (weapon, shield, armor, helmet, accessory), which
// become record slots 1-5; any other shape (MV objects, missing) seeds
// nothing. Pure so tests can pin it; actorRecord applies it to new records.
export function startingEquips(actor) {
  const equips = {};
  for (const [index, itemId] of (actor?.equips || []).entries()) {
    if (typeof itemId === 'number' && itemId > 0 && index < 5) equips[String(index + 1)] = { id: itemId, kind: index === 0 ? 'weapon' : 'armor' };
  }
  return equips;
}

// Game-data variable operands resolved from player-held state (no engine
// needed): inventory counts, the player's live position, party membership,
// and the counters the engine's "Other" game data exposes (map, gold,
// party size, steps, playtime, timer, save/battle/win/escape count).
// Pure so tests can pin it; the scene
// method passes live mover/map context. Unknown kinds read as 0 with a loud
// warning instead of aborting the event.
export function resolveGameDataOperand(extra, context, spec) {
  const store = { itemCount: 'items', weaponCount: 'weapons', armorCount: 'armors' }[spec?.kind];
  if (store) return Number(extra?.[store]?.[String(spec.id)] || 0);
  if (spec?.kind === 'unifiedItemCount') {
    const id = Number(spec.id), itemKind = Number(context?.itemKinds?.[String(id)] || 0);
    if (spec.equipped) return (extra?.party || []).reduce((count, actorId) => count + Object.values(extra?.actors?.[String(actorId)]?.equips || {}).filter(equip => Number(equip?.id) === id).length, 0);
    const inventory = itemKind === 1 ? extra?.weapons : itemKind >= 2 && itemKind <= 5 ? extra?.armors : extra?.items;
    return Number(inventory?.[String(id)] || 0);
  }
  if (spec?.kind === 'equippedItemCount') {
    const itemId = Number(spec.id);
    return (extra?.party || []).reduce((count, actorId) => {
      const equips = extra?.actors?.[String(actorId)]?.equips || {};
      return count + Object.values(equips).filter(equip => Number(equip?.id) === itemId).length;
    }, 0);
  }
  switch (spec?.kind) {
    case 'playerX': return Number(context?.playerX ?? 0);
    case 'playerY': return Number(context?.playerY ?? 0);
    case 'event': return Number(context?.eventData?.(spec.id, spec.sub) ?? 0);
    case 'partyMember': return Number(extra?.party?.[Number(spec.index)] ?? 0);
    case 'mapId': return Number(context?.mapId ?? 0);
    case 'partySize': return (extra?.party || []).length;
    case 'gold': return Number(extra?.gold || 0);
    case 'steps': return Number(extra?.steps || 0);
    case 'playtime': return Math.floor(Number(extra?.playtime || 0));
    case 'timer': return extra?.timer ? Math.ceil(Number(extra.timer.seconds || 0)) : 0;
    case 'saveCount': return Number(extra?.saveCount || 0);
    case 'battleCount': return Number(extra?.battleCount || 0);
    case 'winCount': return Number(extra?.winCount || 0);
    case 'escapeCount': return Number(extra?.escapeCount || 0);
    case 'defeatCount': return Number(extra?.defeatCount || 0);
    case 'timer2': return extra?.timer2 ? Math.ceil(Number(extra.timer2.seconds || 0)) : 0;
    case 'frameCount': return Number(extra?.frameCount || 0);
    case 'systemDate': { const now = new Date(); return (now.getFullYear() % 100) * 10000 + (now.getMonth() + 1) * 100 + now.getDate(); }
    case 'systemTime': { const now = new Date(); return now.getHours() * 10000 + now.getMinutes() * 100 + now.getSeconds(); }
    case 'actor': { // 2000/2003 actor-stat operand: read through the scene so the database params resolve
      if (typeof context?.actorStat !== 'function') { console.warn('MWGP actor game-data operand has no resolver; reading 0', spec); return 0; }
      return Number(context.actorStat(spec.actor, spec.sub) ?? 0);
    }
    case 'enemy': {
      if (typeof context?.enemyStat !== 'function') { console.warn('MWGP enemy game-data operand has no resolver; reading 0', spec); return 0; }
      return Number(context.enemyStat(spec.index, spec.sub) ?? 0);
    }
    case 'partyActor': {
      if (typeof context?.partyActorStat !== 'function') { console.warn('MWGP party-member game-data operand has no resolver; reading 0', spec); return 0; }
      return Number(context.partyActorStat(spec.index, spec.sub) ?? 0);
    }
    default: console.warn('MWGP game-data operand is not playable without RPG Maker and read as 0', spec); return 0;
  }
}

// Exported for tools/test-smoke.mjs: the module has no imports and no
// top-level side effects, so Node can import it and drive this function with
// a stub scene. The browser entry point is unaffected (it uses startMwgPlayer).
// A picture placed "by variables" (2000/2003): the position is read when the command runs.
const withVariablePosition = (state, spec) => spec.xVar === undefined ? spec : { ...spec, x: Number(state.game.variable(String(spec.xVar)) ?? 0), y: Number(state.game.variable(String(spec.yVar)) ?? 0) };

export function prepareEventCommands(commands, scene) {
  // A malformed list (hand-edited manifest, corrupt data) must never throw
  // synchronously into the caller's frame loop: warn loudly and run nothing.
  // A missing list is the normal "no else branch" shape older manifests omit,
  // not corruption: run nothing without the warning.
  if (commands === undefined) return [];
  if (!Array.isArray(commands)) {
    console.warn('MWGP event list is not an array; skipping it', commands);
    return [];
  }
  const prepared = commands.map(command => {
    // A null/non-object entry would break EventRunner.run the same way: warn
    // loudly and replace it with a no-op instead of throwing.
    if (!command || typeof command !== 'object') {
      console.warn('MWGP event command is malformed; skipping it', command);
      return { call: () => {} };
    }
    if (command.if?.script) return { call: async state => {
      const matches = await scene.evalScriptCondition(command.if.script, state);
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.operator) return { call: async state => {
      const condition = command.if;
      const left = Number(state.game.variable(String(condition.variable)) || 0);
      const right = condition.compareVariable !== undefined
        ? Number(state.game.variable(String(condition.compareVariable)) || 0)
        : Number(condition.value || 0);
      const matches = { eq: left === right, neq: left !== right, gte: left >= right, lte: left <= right, gt: left > right, lt: left < right }[condition.operator] === true;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    // Conditions over player-held state (party, facing, gold, inventory) have no
    // upstream equivalent, so they evaluate here against scene.rpgExtra instead
    // of reaching EventRunner, which only understands switch/variable shapes.
    if (command.if?.vehicle !== undefined) return { call: async state => {
      const matches = scene.activeVehicle === command.if.vehicle;
      return scene.runBranch(matches ? command.then : command.else);
    } };
    if (command.if?.partyMember !== undefined) return { call: async state => {
      const matches = (scene.rpgExtra?.party || []).includes(Number(command.if.partyMember));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.facing !== undefined) return { call: async state => {
      const matches = scene.facing === command.if.facing;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.eventFacing !== undefined) return { call: async state => {
      const matches = (scene.currentEvent?.facing || 'down') === command.if.eventFacing;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.gold) return { call: async state => {
      const amount = Number(scene.rpgExtra?.gold || 0);
      const value = Number(command.if.gold.value || 0);
      const matches = { gte: amount >= value, lte: amount <= value, lt: amount < value }[command.if.gold.operator] === true;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.item !== undefined) return { call: async state => {
      const id = Number(command.if.item), key = String(command.if.item);
      const owned = Number(scene.rpgExtra?.items?.[key] || 0) + Number(scene.rpgExtra?.weapons?.[key] || 0) + Number(scene.rpgExtra?.armors?.[key] || 0);
      const equipped = (scene.rpgExtra?.party || []).reduce((n, member) => n + Object.values(scene.rpgExtra?.actors?.[String(member)]?.equips || {}).filter(e => Number(e?.id) === id).length, 0);
      const matches = owned + equipped > 0;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    // Actor skill/state checks read the player-held actor records without
    // creating them (actorRecord would populate); a missing record is false,
    // matching the engine's `if (actor)` guard for unknown ids.
    if (command.if?.actorName) return { call: async state => {
      const actor = scene.project?.database?.actors?.[Number(command.if.actorName.actor)];
      const matches = !!actor && String(scene.rpgExtra?.actors?.[String(command.if.actorName.actor)]?.name ?? actor.name ?? '') === String(command.if.actorName.name || '');
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorClass) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorClass.actor)];
      const actor = scene.project?.database?.actors?.[Number(command.if.actorClass.actor)];
      const matches = Number(record?.classId ?? actor?.classId ?? 0) === Number(command.if.actorClass.classId);
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorWeapon) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorWeapon.actor)];
      const matches = Object.values(record?.equips || {}).some(item => String(item?.kind || 'weapon') === 'weapon' && Number(item?.id ?? item) === Number(command.if.actorWeapon.weapon));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorArmor) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorArmor.actor)];
      const matches = Object.values(record?.equips || {}).some(item => String(item?.kind || 'armor') === 'armor' && Number(item?.id ?? item) === Number(command.if.actorArmor.armor));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.weapon) return { call: async state => {
      const spec = command.if.weapon;
      const owned = Number(scene.rpgExtra?.weapons?.[String(spec.id)] || 0) > 0;
      const equipped = spec.includeEquipped === true && Object.values(scene.rpgExtra?.actors || {}).some(record => Object.values(record?.equips || {}).some(item => String(item?.kind || 'weapon') === 'weapon' && Number(item?.id ?? item) === Number(spec.id)));
      await scene.runBranch(prepareEventCommands(owned || equipped ? command.then : command.else, scene));
    } };
    if (command.if?.armor) return { call: async state => {
      const spec = command.if.armor;
      const owned = Number(scene.rpgExtra?.armors?.[String(spec.id)] || 0) > 0;
      const equipped = spec.includeEquipped === true && Object.values(scene.rpgExtra?.actors || {}).some(record => Object.values(record?.equips || {}).some(item => String(item?.kind || 'armor') === 'armor' && Number(item?.id ?? item) === Number(spec.id)));
      await scene.runBranch(prepareEventCommands(owned || equipped ? command.then : command.else, scene));
    } };
    if (command.if?.actorStat) return { call: async state => {
      const { actor, stat, min } = command.if.actorStat;
      const record = scene.actorRecord(actor);   // the record a battle or the menu would use: level and HP of a fresh actor included
      const value = stat === 'hp' ? Number(record.hp ?? 0) : Number(record.level ?? 1);
      await scene.runBranch(prepareEventCommands(value >= Number(min) ? command.then : command.else, scene));
    } };
    if (command.if?.actorSkill) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorSkill.actor)];
      const matches = (record?.skills || []).includes(Number(command.if.actorSkill.skill));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.enemyAlive) return { call: async state => {
      const enemy = scene.battleEnemies?.[Number(command.if.enemyAlive.index)];
      await scene.runBranch(prepareEventCommands(enemy && enemy.appeared !== false && enemy.hp > 0 ? command.then : command.else, scene));
    } };
    if (command.if?.enemyState) return { call: async state => {
      const enemy = scene.battleEnemies?.[Number(command.if.enemyState.index)];
      await scene.runBranch(prepareEventCommands(enemy?.hasState?.(Number(command.if.enemyState.state)) ? command.then : command.else, scene));
    } };
    if (command.if?.timer) return { call: async () => {
      const timer = scene.rpgExtra?.[Number(command.if.timer.id) >= 1 ? 'timer2' : 'timer'];
      const seconds = timer ? Math.ceil(timer.seconds) : 0;
      const matches = command.if.timer.atLeast ? seconds >= command.if.timer.seconds : seconds <= command.if.timer.seconds;
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    if (command.if?.actorState) return { call: async state => {
      const record = scene.rpgExtra?.actors?.[String(command.if.actorState.actor)];
      const matches = (record?.states || []).includes(Number(command.if.actorState.state));
      await scene.runBranch(prepareEventCommands(matches ? command.then : command.else, scene));
    } };
    // Convert-time unsupported marker: warn loudly and take the else-branch
    // (false), matching what the upstream runner would do with an
    // unrecognized shape — but visibly, never silently.
    if (command.if?.unsupported) return { call: async state => {
      scene.unsupportedCommand('condition', command.if.unsupported);
      await scene.runBranch(prepareEventCommands(command.else, scene));
    } };
    if (command.if) return { ...command, then: prepareEventCommands(command.then, scene), ...(command.else ? { else: prepareEventCommands(command.else, scene) } : {}) };
    if (command.loop) return { call: () => scene.runLoop(prepareEventCommands(command.loop, scene)) };
    if (command.breakLoop) return { call: () => { throw new BreakLoopSignal(); } };
    if (command.exitEvent) return { call: () => { throw new ExitEventSignal(); } };
    if (command.goto !== undefined) return { call: () => { throw new JumpSignal(command.goto); } };
    if (command.copyVariable !== undefined) return { call: state => scene.copyVariable(state, command) };
    if (command.modifyVariable) return { call: async state => scene.modifyVariable(state, command) };
    if (command.inputNumber) return { call: state => scene.inputNumber(state, command) };
    if (command.inputName) return { call: state => scene.inputName(state, command) };
    if (command.messageOptions) return { call: () => scene.setMessageOptions(command.messageOptions) };
    if (command.mapSettings) return { call: () => scene.setMapSettings(command.mapSettings) };
    if (command.shop) return { call: () => scene.openShop({ ...command.shop, transaction: command.shop.transaction && prepareEventCommands(command.shop.transaction, scene), noTransaction: command.shop.noTransaction && prepareEventCommands(command.shop.noTransaction, scene) }) };
    if (command.inn) return { call: () => scene.openInn({ ...command.inn, stay: prepareEventCommands(command.inn.stay || [], scene), noStay: prepareEventCommands(command.inn.noStay || [], scene) }) };
    if (command.weather) return { call: () => scene.setWeather(command.weather) };
    if (command.gameOver) return { call: () => scene.gameOver() };
    if (command.enemyFlee) return { call: () => scene.enemyFlee(command.enemyFlee) };
    if (command.enemyAppear) return { call: () => scene.enemyAppear(command.enemyAppear) };
    if (command.changeEnemyHp) return { call: state => scene.changeEnemyStat('changeEnemyHp', command.changeEnemyHp, state) };
    if (command.changeEnemyMp) return { call: state => scene.changeEnemyStat('changeEnemyMp', command.changeEnemyMp, state) };
    if (command.changeEnemyTp) return { call: state => scene.changeEnemyStat('changeEnemyTp', command.changeEnemyTp, state) };
    if (command.changeEnemyState) return { call: () => scene.changeEnemyState(command.changeEnemyState) };
    if (command.enemyTransform) return { call: () => scene.enemyTransform(command.enemyTransform) };
    if (command.battle) return { call: async () => {
      const outcome = await scene.startBattle(command.battle);
      const branch = command.battle.branches?.[outcome];
      if (branch) await scene.runBranch(prepareEventCommands(branch, scene));
    } };
    if (Array.isArray(command.branches)) return { call: () => scene.presentChoice({ ...command, branches: command.branches.map(branch => prepareEventCommands(branch, scene)), cancelBranch: command.cancelBranch && prepareEventCommands(command.cancelBranch, scene) }) };
    if (command.transfer) return { call: state => scene.transfer(command.transfer, state) };
    if (command.systemFlag) return { call: () => scene.setSystemFlag(command.systemFlag) };
    if (command.gatherFollowers) return { call: () => scene.gatherFollowers() };
    if (command.changeActorStat) return { call: state => scene.applyActorStat(state, command.changeActorStat) };
    if (command.changeActorText) return { call: () => scene.changeActorText(command.changeActorText) };
    if (command.changeActorImages) return { call: () => scene.changeActorImages(command.changeActorImages) };
    if (command.timer) return { call: state => scene.setTimer(command.timer, state) };
    if (command.maniacZoom) return { call: state => scene.maniacZoomCommand(state, command.maniacZoom) };
    if (command.controlAtbGauge) return { call: state => scene.controlAtbGauge(state, command.controlAtbGauge) };
    if (command.controlBattleHook) return { call: state => scene.controlBattleHook(state, command.controlBattleHook) };
    if (command.controlMessageHook) return { call: () => scene.controlMessageHook(command.controlMessageHook) };
    if (command.battleOptions) return { call: () => scene.battleOptions(command.battleOptions) };
    if (command.atbGauge) return { call: state => scene.atbGauge(state, command.atbGauge) };
    if (command.getBattleInfo) return { call: state => scene.getBattleInfo(state, command.getBattleInfo) };
    if (command.editPicture) return { call: state => scene.editPicture(state, command.editPicture) };
    if (command.showStringPicture) return { call: state => scene.showStringPicture(state, command.showStringPicture) };
    if (command.controlString) return { call: state => scene.controlString(state, command.controlString) };
    if (command.rewriteMap) return { call: state => scene.rewriteMap(state, command.rewriteMap) };
    if (command.cloneMapEvent) return { call: state => scene.cloneMapEvent(state, command.cloneMapEvent) };
    if (command.pathfind) return { call: state => scene.pathfind(state, command.pathfind) };
    if (command.keyState) return { call: state => scene.keyState(state, command.keyState) };
    if (command.destroyMapEvent) return { call: state => scene.destroyMapEvent(state, command.destroyMapEvent) };
    if (command.getSaveInfo) return { call: state => scene.getSaveInfo(state, command.getSaveInfo) };
    if (command.animateVariable) return { call: state => scene.animateVariable(state, command.animateVariable) };
    if (command.waitForMovement) return { call: state => scene.waitForMovement(state, command.waitForMovement) };
    if (command.triggerEventAt) return { call: state => scene.triggerEventAt(state, command.triggerEventAt) };
    if (command.getGameInfo) return { call: state => scene.getGameInfo(state, command.getGameInfo) };
    if (command.getPictureInfo) return { call: state => scene.getPictureInfo(state, command.getPictureInfo) };
    if (command.changePictureId) return { call: () => scene.changePictureId(command.changePictureId) };
    if (command.saveSlot) return { call: state => scene.saveSlot(state, command.saveSlot) };
    if (command.loadSlot) return { call: state => scene.loadSlot(state, command.loadSlot) };
    if (command.mousePosition) return { call: state => scene.mousePosition(state, command.mousePosition) };
    if (command.substituteTile) return { call: () => scene.substituteTile(command.substituteTile) };
    if (command.drawTilePicture) return { call: () => scene.drawTilePicture(state, command.drawTilePicture) };
    if (command.setSwitchIndirect) return { call: state => scene.setSwitchIndirect(state, command.setSwitchIndirect) };
    if (command.vehicleBoard) return { call: () => scene.boardVehicle() };
    if (command.playMovie) return { call: () => scene.playMovie(command.playMovie) };
    if (command.forceAction) return { call: () => scene.forceAction(command.forceAction) };
    if (command.changeTileset) return { call: () => scene.changeTileset(command.changeTileset) };
    if (command.changeParallax) return { call: () => scene.changeParallax(command.changeParallax) };
    if (command.rotatePicture) return { call: () => scene.rotatePicture(command.rotatePicture) };
    if (command.locationInfo) return { call: state => scene.locationInfo(state, command.locationInfo) };
    if (command.selectItem) return { call: state => scene.selectItem(state, command.selectItem) };
    if (command.enemyAnimation) return { call: () => scene.enemyAnimation(command.enemyAnimation) };
    if (command.inlineStory) return { call: () => scene.runInlineStory(command.inlineStory) };
    if (command.flashSprite) return { call: state => scene.flashSprite(command.flashSprite, state) };
    if (command.cameraLock !== undefined) return { call: () => scene.setCameraLock(command.cameraLock) };
    if (command.resetPan) return { call: () => scene.resetPan(command.resetPan) };
    if (command.keyInput) return { call: state => scene.keyInput(state, command.keyInput) };
    if (command.haltMovement) return { call: () => scene.haltMovement() };
    if (command.abortBattle) return { call: () => scene.abortBattle() };
    if (command.enemyRecoverAll) return { call: () => scene.enemyRecoverAll(command.enemyRecoverAll) };
    if (command.returnToTitle) return { call: () => scene.returnToTitle() };
    if (command.vehicleLocation) return { call: state => scene.setVehicleLocation(command.vehicleLocation, state) };
    if (command.routeThrough) return { call: () => scene.setRouteThrough(command.routeThrough) };
    if (command.routeOption) return { call: () => scene.setRouteOption(command.routeOption) };
    if (command.routeImage) return { call: () => scene.setRouteImage(command.routeImage) };
    if (command.move?.repeat) return { call: () => command.move.wait ? scene.runMoveRoute(command.move.target, command.move.steps, command.move) : scene.startMoveRoute(command.move) };
    if (command.picture) return { call: state => scene.showPicture(withVariablePosition(state, command.picture)) };
    if (command.erasePicture !== undefined) return { call: () => scene.erasePicture(command.erasePicture) };
    if (command.movePicture) return { call: state => scene.movePicture(withVariablePosition(state, command.movePicture)) };
    if (command.tintPicture) return { call: () => scene.tintPicture(command.tintPicture) };
    if (command.balloon) return { call: () => scene.showBalloon(command.balloon) };
    if (command.animation) return { call: () => scene.playAnimation(command.animation) };
    if (command.animationAt) return { call: () => scene.playAnimationAt(command.animationAt) };
    if (command.commonEvent !== undefined) return { call: () => scene.runCommonEvent(command.commonEvent) };
    if (command.commonEventVar !== undefined) return { call: () => scene.runCommonEventVariable(command.commonEventVar) };
    if (command.callEventPage) return { call: () => scene.runEventPage(command.callEventPage) };
    if (command.scroll) return { call: () => scene.presentScroll(command.scroll) };
    if (command.scrollMap) return { call: () => scene.scrollMap(command.scrollMap) };
    if (command.relocate) return { call: state => scene.relocate(state, command) };
    if (command.simulatedAttack) return { call: state => scene.simulatedAttack(state, command.simulatedAttack) };
    if (command.swapEvents) return { call: () => scene.swapEvents(command.swapEvents) };
    if (command.movementAction) return { call: state => scene.movementAction(state, command.movementAction) };
    if (command.saveBgm) return { call: () => scene.saveBgm(command.saveBgm === 'both') };
    if (command.resumeBgm) return { call: () => scene.resumeBgm(command.resumeBgm === 'both') };
    if (command.me) return { call: () => scene.playMe(command.me) };
    if (command.menu === 'save') return { call: () => scene.promptSaveGame() };
    if (command.menu === 'menu') return { call: () => scene.openMenu() };
    if (command.menu === 'load') return { call: () => scene.promptLoadGame() };
    if (command.menu) return { call: () => scene.unimplementedScene(command.menu) };
    if (command.sound) return { call: () => scene.playSound(command.sound) };
    if (command.stopSound) return { call: () => scene.stopSound() };
    if (command.playBgm) return { call: () => scene.playBgm(command.playBgm) };
    if (command.fadeoutBgm) return { call: () => scene.fadeoutBgm(command.fadeoutBgm) };
    if (command.playBgs) return { call: () => scene.playBgs(command.playBgs) };
    if (command.fadeoutBgs) return { call: () => scene.fadeoutBgs(command.fadeoutBgs) };
    if (command.screenFade) return { call: () => scene.screenFade(command.screenFade) };
    if (command.screenFlash) return { call: () => scene.screenFlash(command.screenFlash) };
    if (command.screenTint) return { call: () => scene.screenTint(command.screenTint) };
    if (command.screenShake) return { call: () => scene.screenShake(command.screenShake) };
    if (command.changeGold !== undefined || command.changeItem !== undefined || command.changeWeapon !== undefined || command.changeArmor !== undefined || command.changeParty !== undefined) return { call: state => scene.applyInventory(state, command) };
    if (command.changeHp !== undefined || command.changeLevel !== undefined || command.changeClass !== undefined || command.changeState !== undefined || command.recoverAll !== undefined || command.changeSkill !== undefined || command.changeEquipment !== undefined || command.changeProfile !== undefined) return { call: state => scene.applyActor(state, command) };
    if (command.setTransparent !== undefined) return { call: () => scene.setTransparent(command.setTransparent) };
    if (command.eraseEvent) return { call: () => scene.eraseEvent() };
    // XP scripts arrive transpiled (`js`); MV/MZ scripts are JavaScript in `script` itself.
    if (command.script !== undefined && (command.js !== undefined || command.error !== undefined || command.mv === true)) return { call: async state => scene.runScript({ source: command.script, js: command.js, async: command.async === true, error: command.error }, state) };
    if (command.script !== undefined) return { call: () => scene.unsupportedCommand('script', command.script) };
    if (command.pluginCommand) return { call: state => scene.pluginCommand(command.pluginCommand, state) };
    // Convert-time unsupported marker (unmappable 122 operands, ...): warn
    // loudly and continue with the next command instead of aborting the event.
    if (command.unsupported) return { call: () => scene.unsupportedCommand('command', command.unsupported) };
    if (command.turn) return { call: () => typeof command.turn === 'object' ? scene.turnRoute(command.turn) : scene.turnPlayer(command.turn) };
    return command;
  });
  return prepared.map((entry, index) => countExecutions(entry, commands[index]));
}

// Evidence of use: when a test page sets globalThis.__MWGP_EXEC__ = {}, every command the player runs through one of its own handlers adds 1 under
// its vocabulary key (tools/exec-evidence.mjs reads it). Commands that pass straight to mwg's EventRunner are not wrapped. Without the object nothing changes.
function countExecutions(entry, command) {
  if (!entry || entry === command || typeof entry.call !== 'function' || !command || typeof command !== 'object') return entry;
  const key = Object.keys(command)[0];
  if (!key) return entry;
  return { ...entry, call(...args) { const stats = globalThis.__MWGP_EXEC__; if (stats) stats[key] = (stats[key] || 0) + 1; return entry.call.apply(this, args); } };
}

// Only four shapes exist; higher A1 waterfall shapes sample no table and the
// engine leaves those quadrants transparent. Copied from rpg_core.js.
const WATERFALL_AUTOTILE_TABLE = [
  [[2,0],[1,0],[2,1],[1,1]],[[0,0],[1,0],[0,1],[1,1]],
  [[2,0],[3,0],[2,1],[3,1]],[[0,0],[3,0],[0,1],[3,1]]
];

function flattenRpgmLayers(map) {
  const size = map.width * map.height;
  return Array.from({ length: size }, (_, index) => {
    for (let layer = 5; layer >= 0; layer--) if (map.data?.[layer * size + index]) return map.data[layer * size + index];
    return 0;
  });
}

function rpgmLayer(map, layer) {
  const size = map.width * map.height;
  return Array.from({ length: size }, (_, index) => map.data?.[layer * size + index] || 0);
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

// A character cell past the end of its sheet (the measured grid disagrees with the image) must not abort the scene:
// fall back to the first frame, once per sheet, loudly.
const warnedCharacterSheets = new Set();
function safeCharacterCell(sheet, cell, name) {
  const count = sheet?.count;
  if (!Number.isFinite(count) || cell < count) return cell;
  if (!warnedCharacterSheets.has(name)) { warnedCharacterSheets.add(name); console.warn(`MWGP character sheet '${name}' has ${count} frames but frame ${cell} was requested; using frame 0`); }
  return 0;
}

function safeTileFrame(mwg, sheet, frame, sheets) {
  // A tile id past the end of its tileset image (maps outlive edits to the image) draws nothing, as in the editor;
  // the TileMap would otherwise refuse the whole layer ("frame N is outside this sheet").
  const count = sheets?.[sheet]?.count;
  if (Number.isFinite(count) && frame >= count) return mwg.EMPTY;
  try { return mwg.tileFrame(sheet, frame); }
  catch { return mwg.EMPTY; }
}

function addXpCharacterAnimations(sprite, sheet) {
  const rows = { down: 0, left: 1, right: 2, up: 3 };
  for (const [direction, row] of Object.entries(rows)) {
    const first = row * 4;
    sprite.add(`idle-${direction}`, [sheet.get(first + 1)], { fps: 1 });
    sprite.add(`walk-${direction}`, [sheet.get(first), sheet.get(first + 1), sheet.get(first + 2)], { fps: 8 });
  }
  sprite.play('idle-down');
}

function addCharacterAnimations(sprite, sheet, characterIndex, big) {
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

function directionBit(dx, dy) {
  if (dy > 0) return 0x01;
  if (dx < 0) return 0x02;
  if (dx > 0) return 0x04;
  return 0x08;
}
