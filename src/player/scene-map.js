// The map itself: tiles and passage, map settings, parallax and the map name, the camera and zoom, transfers and tile rewrites.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { characterDepth, directionBit, passageAllowsStep, tileOrigin } from './geometry.js';
import { gradientTexture, tileToFrame } from './sprite-helpers.js';
import { chipsetFrameFor } from './chipset.js';
import { resolveTransferTarget } from './scene-rules.js';
import { ExitEventSignal } from './event-commands.js';

export const mapMethods = {
    updateCamera() {
      const mwg = globalThis.mwg;
      const { tileSize, position, game, loopX, map, loopY } = this.ctx;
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
    },

    // Game_Screen zoom run by the game's own engine (see rgss.screenZoom): the camera zooms about the screen point the game
    // named, by keeping the world point under it fixed. Pictures, windows and effects stay screen-fixed, as in the engine.
    updateScreenZoom(dt) {
      const { game } = this.ctx;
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
    },

    // Maniac Zoom (3032), after EasyRPG's pull request 3499: the world zooms to `rate` % over `duration` frames, the screen point
    // (x, y) of the command ending up at the centre; each frame closes 1/(frames left + 1) of the remaining gap, so it lands exactly on
    // the target. Layers 1 to 6 and 10 or more zoom the map (tiles, events, the hero); pictures, animations and windows (7 to 9) cannot be
    // zoomed apart from it here and are left alone. Rate under 0 means 100; layer 0 or below switches the zoom off (rate 100).
    maniacZoomCommand(state, spec) {
      const { game } = this.ctx;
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
    },

    stepManiacZoom(dt, immediate = false) {
      const { game } = this.ctx;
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
    },

    resize(width, height) { this.weatherLayer?.resize(width, height); this.camera?.setViewport(width, height); this.windows.setViewport(width, height); this.screenEffects?.setViewport(width, height); this.updateCamera(); },

    // The tile id on one layer (layer 5 holds regions), 0 outside the map.
    tileIdAt(x, y, layer) {
      const { map } = this.ctx;
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return 0;
      return map.data?.[layer * map.width * map.height + y * map.width + x] || 0;
    },

    // Whether any of the given layers at (x, y) carries the flag bit in the tileset's flags.
    tileFlagAt(x, y, bit, layers) {
      const { tilesetFlags } = this.ctx;
      return layers.some(layer => (Number(tilesetFlags[this.tileIdAt(x, y, layer)] ?? 0) & bit) !== 0);
    },

    canStep(x, y, dx, dy) {
      const { wrapCell, map } = this.ctx;
      [x, y] = wrapCell(x, y);
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      if (this.routeThrough.get('player') === true) return true;
      if (this.activeVehicle && this.usesVehiclePassability()) return this.vehicleCanEnter(x, y);
      return this.tilesAllowStep(x, y, dx, dy) && this.eventAllowsStep(x, y);
    },

    // The map's own passability of entering (x, y) with the step (dx, dy); characters are not looked at.
    tilesAllowStep(x, y, dx, dy) {
      const { map, tilesetFlags } = this.ctx;
      // Resolve the visible layers from top to bottom. Empty cells and star tiles do not participate in collision; the
      // first real tile is authoritative. Treating an empty upper layer as passable used to let the lower wall be walked
      // through, while waiting until the end could reject valid door/stair cells whose upper tile is passable.
      const size = map.width * map.height, bit = directionBit(dx, dy);
      const tileIds = Array.from({ length: 4 }, (_, index) => {
        const layer = 3 - index;
        return map.data?.[layer * size + y * map.width + x] || 0;
      });
      return passageAllowsStep(tileIds, tilesetFlags, bit);
    },

    eventAllowsStep(x, y) {
      const mwg = globalThis.mwg;
      const { mapEntry } = this.ctx;
      const event = mapEntry?.mwgEvents?.find(item => item && item.x === x && item.y === y);
      if (!event) return true;
      const page = mwg.Rpg.activePage(event, this.gameState);
      if (!page) return true;
      if (page.through === true) return true;
      // MV passability: only "Same as characters" (priorityType 1) blocks movement.
      // "Below" (0) and "Above" (2) never block; Through overrides everything.
      // Missing priorityType defaults to 1, preserving old manifests' blocking behaviour.
      return (page.priorityType ?? 1) !== 1;
    },

    async setMapSettings(settings) {
      const mwg = globalThis.mwg;
      const { isXp, assetRoot, loadResource, game } = this.ctx;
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
    },

    // Whether an autonomous step of this event fits: inside the map, passable (unless the page is Through), clear of the
    // player and of other solid events.
    eventCanStepTo(event, page, dx, dy) {
      const { wrapCell, map, position } = this.ctx;
      const [x, y] = wrapCell(event.x + dx, event.y + dy);
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      if (page?.through === true) return true;
      if (x === position.x && y === position.y && (page?.priorityType ?? 1) === 1) return false;
      return this.eventAllowsStep(x, y) && this.tilesAllowStep(x, y, dx, dy);
    },

    installParallax(spec, url) {
      const mwg = globalThis.mwg;
      const { game } = this.ctx;
      if (this.parallax) { this.stage.removeChild(this.parallax); this.parallax.destroy?.(); this.parallax = null; }
      this.parallaxState = { name: String(spec.name || ''), loopX: spec.loopX === true, loopY: spec.loopY === true, sx: Number(spec.sx || 0), sy: Number(spec.sy || 0), driftX: 0, driftY: 0 };
      if (!url) return;
      this.parallax = new mwg.TiledSprite({ texture: mwg.Resources.texture(url), width: game.width, height: game.height });
      if (this.stage.addChildAt) this.stage.addChildAt(this.parallax, 0); else this.stage.addChild(this.parallax);
    },

    // 284 Change Parallax. The image loads on demand; an empty name removes the layer.
    async changeParallax(spec) {
      const mwg = globalThis.mwg;
      const { isXp, parallaxUrlFor, loadResource } = this.ctx;
      if (isXp || !mwg.TiledSprite) return;
      const url = parallaxUrlFor(spec.name);
      if (spec.name && !url) { console.warn(`MWGP parallax '${spec.name}' needs decoded parallax art (convert with --copy-assets)`); return; }
      if (url) { try { await loadResource(url); } catch { console.warn(`MWGP parallax image is missing: ${spec.name}`); return; } }
      this.installParallax(spec, url);
    },

    // Game_Map.parallaxOx: the image drifts at half the map's scroll when it loops (all of it when the name starts
    // with '!'), plus the configured speed; without a loop flag it stays fixed to the screen.
    updateParallax(dt) {
      const { tileSize } = this.ctx;
      const state = this.parallaxState;
      if (!this.parallax || !state) return;
      if (state.loopX) state.driftX += state.sx * 0.625 * dt;
      if (state.loopY) state.driftY += state.sy * 0.625 * dt;
      const scrollTX = (this.camera ? -(this.world?.x || 0) : -(this.tileMap?.x || 0)) / tileSize;
      const scrollTY = (this.camera ? -(this.world?.y || 0) : -(this.tileMap?.y || 0)) / tileSize;
      const zero = state.name.startsWith('!');
      this.parallax.tilePosition = { x: tileOrigin(state.loopX, zero, scrollTX, state.driftX, tileSize), y: tileOrigin(state.loopY, zero, scrollTY, state.driftY, tileSize) };
    },

    // ---- audio (BGM/BGS/ME/SE): thin wrappers over the AudioManager -------------------
    applyMapAudio() {
      const { map } = this.ctx;
      const track = entry => ({ name: entry?.name || '', volume: entry?.volume ?? 90, pitch: entry?.pitch ?? 100, pan: entry?.pan ?? 0 });
      if (map.autoplayBgm !== false && map.bgm) this.audio.playBgm(track(map.bgm));
      if (map.autoplayBgs === true && map.bgs) this.audio.playBgs(track(map.bgs));
    },

    // The full menu (Item / Skill / Equip / Status / Save / Options / Game End, src/player/menu.js) when the project
    // has the MV/MZ database; the small Save/Close box below otherwise (XP conversions carry no database).
    // Window_MapName: the map's display name fades in across the top on a transfer or a new game, holds for about two
    // and a half seconds, and fades out. Command 281 can switch it off; the menu and a battle close it.
    showMapName(arrival) {
      const mwg = globalThis.mwg;
      const { mapEntry } = this.ctx;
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
    },

    scrollMap(command) {
      const { tileSize } = this.ctx;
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
    },

    // 2000/2003 Pan Screen: Lock freezes the camera where it is while the hero walks on, Unlock lets it follow again, and Return
    // brings the camera back onto the hero (unlocking it) at the given speed.
    setCameraLock(locked) {
      const { position, tileSize } = this.ctx;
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
    },

    resetPan({ speed, wait }) {
      const { tileSize } = this.ctx;
      this.setCameraLock(false);
      const distance = Math.max(Math.abs(this.cameraPan.x), Math.abs(this.cameraPan.y)) / tileSize;
      const duration = distance / (Math.pow(2, Number(speed ?? 4)) * 60 / 256);
      if (!(duration > 0)) { this.cameraPan = { x: 0, y: 0 }; this.updateCamera(); return Promise.resolve(); }
      return this.startPanTween({ x: 0, y: 0 }, duration, wait === true);
    },

    relocate(state, command) {
      const { mapEntry, position } = this.ctx;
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
    },

    // 2000/2003 Tile Substitution: every cell of the layer showing the `from` tile shows `to` instead, for the rest of the visit.
    // Redrawn through the same tile-to-frame path the map was built with; passability follows the new tile's flags.
    substituteTile({ layer, from, to }) {
      const { map } = this.ctx;
      const size = map.width * map.height;
      for (let cell = 0; cell < size; cell++) {
        if (Number(map.data?.[layer * size + cell]) !== Number(from)) continue;
        this.paintTile(layer, cell % map.width, Math.floor(cell / map.width), to);
      }
    },

    // One cell of a tile layer: the map data (passability reads it) and both drawn layers.
    paintTile(layer, x, y, tile) {
      const mwg = globalThis.mwg;
      const { map, isAboveTile, isNativeAutotile, renderSheetEntries, sheets, isXp, tilesetFlags, frameBase } = this.ctx;
      map.data[layer * map.width * map.height + y * map.width + x] = tile;
      const above = isAboveTile(tile) && !isNativeAutotile(tile);
      const frame = isNativeAutotile(tile) ? mwg.EMPTY : tileToFrame(tile, renderSheetEntries, sheets, mwg, isXp, tilesetFlags, frameBase);
      this.tileMap.setTile(`rpgm-${layer}`, x, y, above ? mwg.EMPTY : frame);
      this.aboveMap.setTile('rpgm-above-0', x, y, above ? frame : mwg.EMPTY);
    },

    // Maniac Rewrite Map: cells outside the map are left alone; range mode reads one tile index per cell.
    rewriteMap(state, spec) {
      const { map } = this.ctx;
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
    },

    // 285 Get Location Info, evaluated with Game_Map's own rules: terrainTag is the first non-zero flags>>12 from
    // the top layer down, tileId(x, y, z) reads one layer, regionId is layer 5, eventIdXy is the first event there.
    locationInfo(state, spec) {
      const { map, tilesetFlags, mapEntry } = this.ctx;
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
    },

    transfer(target, state) {
      const { project } = this;
      const { mapEntry, position, switchMap } = this.ctx;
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
    },

    // 282 Change Tileset: the map is rebuilt with the new tileset at the player's position, carrying all state through the
    // same save-and-reload a transfer uses. The event that asked restarts from its first command once after the reload (the
    // scene cannot be rebuilt in place), so it is best placed first in the event; asking again for the tileset already in
    // use does nothing, which is what ends that restart.
    changeTileset({ id }) {
      const { project } = this;
      const { tilesetId, mapEntry, switchMap } = this.ctx;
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
    },
};
