// Audio commands, saving and loading prompts, player options and the message window options.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { PLAYER_MOVE_SPEED, PRELOAD_DISTANCE, freshExtraState, sanitizeMapPosition, transferTargetsOfPage } from './scene-rules.js';

export const systemMethods = {
    runtimeState(extra = {}) {
      return {
        audio: this.audio?.snapshot(),
        ...extra,
        mapRuntime: this.captureRuntimeState(),
        routeThrough: Object.fromEntries(this.routeThrough),
        ...(this.playerRouteImage ? { playerRouteImage: this.playerRouteImage } : {})
      };
    },

    // Opening the menu: the same conditions for the Escape/X key and the gamepad's menu button.
    menuAllowed() {
      return !this.dialogue && !this.eventRunning && !this.menuOpen && this.rpgExtra?.system?.menuAccess !== false && !this.mover?.isMoving;
    },

    messageAnchor() {
      return ['top', 'center', 'bottom'][Number(this.messageOptions?.position)] || 'bottom';
    },

    setMessageOptions(options) {
      this.messageOptions = {
        position: Math.max(0, Math.min(2, Number(options?.position ?? 2))),
        frame: Number(options?.frame ?? 0)
      };
    },

    playSound(sound) { this.audio?.playSe(sound); },

    stopSound() { this.audio?.stopSe(); },

    playTrack(kind, track) { if (kind === 'bgs') this.audio?.playBgs(track); else this.audio?.playBgm(track); },

    saveBgm(both = false) {
      // MV's Save BGM memorizes the BGM; XP's Memorize BGM/BGS memorizes both.
      this.audio?.saveBgm();
      if (both) this.audio?.saveBgs();
    },

    resumeBgm(both = false) {
      this.audio?.replayBgm();
      if (both) this.audio?.replayBgs();
    },

    playMe(me) { this.audio?.playMe(me); },

    unimplementedScene(scene) {
      console.warn(`MWGP open-${scene} has no player scene; the menu/save UI does not exist outside RPG Maker`);
    },

    // ConfigManager-style options that persist across sessions (localStorage), shared with the title screen.
    playerOptions() {
      if (this._playerOptions) return this._playerOptions;
      let saved = {};
      try { saved = JSON.parse(globalThis.localStorage?.getItem('mwgp.options') || '{}') || {}; } catch { saved = {}; }
      this._playerOptions = { alwaysDash: saved.alwaysDash === true, commandRemember: saved.commandRemember === true };
      return this._playerOptions;
    },

    setPlayerOption(key, value) {
      this.playerOptions()[key] = value;
      try { globalThis.localStorage?.setItem('mwgp.options', JSON.stringify(this._playerOptions)); } catch { /* storage unavailable */ }
    },

    playBgm(track) { this.playTrack('bgm', track); },

    playBgs(track) { this.playTrack('bgs', track); },

    fadeoutBgm({ duration }) { this.audio?.fadeOutBgm(duration); },

    fadeoutBgs({ duration }) { this.audio?.fadeOutBgs(duration); },

    // 354 Return to Title Screen.
    returnToTitle() {
      try { this.saves.delete('runtime-transition'); } catch { /* headless */ }
      const url = new URL(globalThis.location.href); url.search = ''; url.searchParams.set('id', new URLSearchParams(globalThis.location.search).get('id') || '');
      globalThis.location.href = url.toString();
    },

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
    },

    // MV's Open Save Screen (code 352) shows the file window: the player picks
    // a slot and cancelling saves nothing. Never a silent write to the last slot.
    async promptSaveGame() {
      const slot = await this.pickSlot(request => this.presentDialogue(request), { forSave: true });
      if (slot) this.saveGame(slot);
    },

    // 2000/2003 Open Load Menu (code 5001): the same file window as MV 352; cancelling loads nothing.
    async promptLoadGame() {
      const slot = await this.pickSlot(request => this.presentDialogue(request), { forSave: false });
      if (slot) this.loadGame(slot);
    },

    savedSlots() {
      const slots = new Map();
      try { for (const item of this.saves.list()) { const match = /^slot-(\d+)$/.exec(item.slot); if (match) slots.set(Number(match[1]), item); } } catch { /* headless */ }
      return slots;
    },

    restoreRuntimeState(state) {
      const { mapEntry } = this.ctx;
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
    },

    captureRuntimeState() {
      const { mapEntry } = this.ctx;
      const events = (mapEntry.mwgEvents || []).map(event => ({
        id: String(event.id), x: Number(event.x), y: Number(event.y),
        ...(event.facing ? { facing: event.facing } : {}),
        ...(event.routeImage ? { routeImage: event.routeImage } : {}),
        ...(this.erasedEvents.has(event.id) ? { erased: true } : {})
      }));
      const alpha = [...this.eventAlpha.entries()];
      this.mapRuntime[String(mapEntry.id)] = { events, alpha };
      return this.mapRuntime;
    },

    // Walking towards a door: once a transfer whose destination is fixed is within PRELOAD_DISTANCE cells, its map is built in
    // the background so the switch finds it ready.
    updatePreload(dt) {
      const mwg = globalThis.mwg;
      const { mapEntry, preloadMap } = this.ctx;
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
    },

    saveGame(slot = this.lastSlot || 1) {
      const { mapEntry } = this.ctx;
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
    },

    loadGame(slot = this.lastSlot || 1) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const { mapEntry, switchMap, position, tileSize } = this.ctx;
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
    },
};
