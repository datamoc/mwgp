// Audio commands, saving and loading prompts, player options and the message window options.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.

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
};
