import { assetUrl } from './asset-url.js';
import { SV_MOTIONS, gaugePalette, readWindowPalette, svActionMotion, svCell, svIdleMotion, svPattern } from './battle-look.js';
import { normalizeDialogueMarkup } from './dialogue-box.js';
import { PLAYER_MOVE_SPEED, facingOf, freshExtraState, resolveTransferTarget, sanitizeMapPosition, transferTargetsOfPage } from './scene-rules.js';
import { addCharacterAnimations, addXpCharacterAnimations, normalTileFrame, tileToFrame } from './sprite-helpers.js';
import { runBattleFallback, startingEquips } from './party-helpers.js';
import { JumpSignal, prepareEventCommands, resolveGameDataOperand } from './event-commands.js';
import { characterCellIndex, characterDepth, characterGeometry, characterPixelSize, passageAllowsStep, routeSegments, tileOrigin, toRouteSteps } from './geometry.js';
import { formatTimer, installMethods } from './scene-support.js';
import { autotileDrawOps, autotileSource, buildAutotileSheet } from './autotile.js';
import { ATLAS_BASE as CHIPSET_ATLAS_BASE, CHIPSET_COLS, chipsetAutotileIds, chipsetFillCellFor, chipsetTileQuads } from './chipset.js';
import { collectActorImageNames, collectAnimationSheetNames, collectMeNames, collectMusicNames, collectPictureNames, collectPortraitNames, collectRouteImageNames, collectSoundNames, collectVehicleImageNames } from './asset-names.js';
import { AudioManager } from './audio-manager.js';
import { WeatherLayer } from './weather.js';
import { moveSpeedFor } from './map-rules.js';
import { pictureMethods } from './scene-pictures.js';
import { maniacMethods } from './scene-maniac.js';
import { battleMethods } from './scene-battle.js';
import { effectMethods } from './scene-effects.js';
import { movementMethods } from './scene-movement.js';
import { eventMethods } from './scene-events.js';
import { systemMethods } from './scene-system.js';
import { partyMethods } from './scene-party.js';
import { mapMethods } from './scene-map.js';
import { playerMethods } from './scene-player.js';
import { eventMoveMethods } from './scene-eventmove.js';
import { dialogueMethods } from './scene-dialogue.js';
import { stageMethods } from './scene-stage.js';
import { variableMethods } from './scene-variables.js';

// Event page triggers the scene can never fire (an editor typo or a hand-edited manifest): like every
// unknown vocabulary entry it warns loudly once per page instead of dropping the page in silence.
const KNOWN_TRIGGERS = new Set(['action', 'touch', 'eventTouch', 'autorun', 'parallel']);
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

export { normalizeDialogueMarkup, sanitizeMapPosition, resolveTransferTarget, transferTargetsOfPage, tileToFrame, normalTileFrame, runBattleFallback, startingEquips, JumpSignal, resolveGameDataOperand, prepareEventCommands, routeSegments, toRouteSteps, tileOrigin, formatTimer, gaugePalette, SV_MOTIONS, svActionMotion, svCell, svIdleMotion, svPattern, autotileDrawOps, autotileSource, characterCellIndex, characterDepth, characterGeometry, characterPixelSize, passageAllowsStep };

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
  // What the moved scene methods read from this map's closure (all constants), shared through the prototype.
  const ctx = { animationSheets, assetRoot, canvas, characterAssetUrl, chipsetAtlasCanvas, eventGeoms, eventSheets, fallbackSheetUrl, frameBase, game, is2k3, isAboveTile, isNativeAutotile, isRgssAssets, isXp, loadResource, loadedUrls, loopX, loopY, map, mapEntry, parallaxUrlFor, pictureTextures, portraitSheets, position, preloadMap, renderSheetEntries, sheets, switchMap, tileSize, tilesetFlags, tilesetId, windowSkinUrl, wrapCell };
  PlayerScene.prototype.ctx = ctx;
  installMethods(PlayerScene.prototype, pictureMethods, maniacMethods, battleMethods, effectMethods, movementMethods, eventMethods, systemMethods, partyMethods, mapMethods, playerMethods, eventMoveMethods, dialogueMethods, stageMethods, variableMethods);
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

function placeholderSheet() {
  const cells = Array.from({ length: 256 }, (_, i) => `<rect x="${i % 16 * 48}" y="${Math.floor(i / 16) * 48}" width="48" height="48" fill="hsl(${i * 47 % 360} 25% ${28 + i % 12}%)"/>`).join('');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="768" height="768">${cells}</svg>`)}`;
}

// The dialogue-driven battle fallback (no MV-style troop runner exists, see
// roadmap item J): one duel per enemy, minimum 1 damage each way so every
// battle terminates, flee offered only when the troops allow escape.
// Exported pure-of-scene (the `present` dialogue seam is injected) so tests
// can drive win/lose/escape deterministically. Consumes hero/enemies (hp).


function assertMoveRouteSupport(mwg) {
  const probe = new mwg.Rpg.GridMover({ x: 0, y: 0 }, 1, 1, { tileWidth: 1, tileHeight: 1, speed: 1e6 });
  const runner = mwg.Rpg.MoveRouteRunner ? new mwg.Rpg.MoveRouteRunner(probe, { steps: [{ step: { dx: 1, dy: 1 } }] }) : null;
  try { runner?.update(1); probe.update(1); } catch { /* reported below */ }
  if (probe.x !== 2 || probe.y !== 2) throw new Error('This mwg build is too old: its MoveRouteRunner lacks diagonal, forward/backward and aimed steps (needs the release after 0.22.0).');
}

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

