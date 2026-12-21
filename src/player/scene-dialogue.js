// Messages and menus shown over the map, system flags, the timer display and game info.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { createDialogueBox } from './dialogue-box.js';
import { gradientTexture } from './sprite-helpers.js';
import { formatTimer } from './scene-support.js';

export const dialogueMethods = {
    messageBoxHeight(kind = 'normal') {
      const { windowSkinUrl, loadedUrls, game } = this.ctx;
      // MV's message window shows four lines (4 x 36 + 2 x 18 padding); the skinned frame needs that room.
      const skinned = Boolean(windowSkinUrl && loadedUrls.has(windowSkinUrl));
      const rows = skinned ? 4 : 3;
      const rowHeight = skinned ? 45 : 42;
      const base = kind === 'portrait' ? 150 : kind === 'scroll' ? 180 : 0;
      return Math.min(Math.max(84, base, rows * rowHeight), Math.max(96, game.height - 24));
    },

    presentDialogue(request) {
      const mwg = globalThis.mwg;
      const { portraitSheets, game, isXp } = this.ctx;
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
    },

    // 2000/2003 Control Variables > Event data: map id, position, facing (8 up, 6 right, 2 down, 4 left) and the position on
    // the screen in the engine's 16-pixel tiles (x at the middle of the tile, y at its foot).
    eventData(id, sub) {
      const { project } = this;
      const { position, mapEntry, tileSize } = this.ctx;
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
    },

    presentScroll(scroll) {
      const mwg = globalThis.mwg;
      const { game, isXp } = this.ctx;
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
    },

    openSimpleMenu() {
      const mwg = globalThis.mwg;
      const { game, isXp } = this.ctx;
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
    },

    // Maniac Get Game Info, the parts that exist here: map size (width, then height in the next variable) and the map's tileset id.
    getGameInfo(state, spec) {
      const { map } = this.ctx;
      const first = Number(spec.variable);
      if (spec.info === 'mapSize') { state.game.setVariable(String(first), map.width); state.game.setVariable(String(first + 1), map.height); }
      else if (spec.info === 'tileset') state.game.setVariable(String(first), Number(map.tilesetId || 0));
    },

    // ---- system settings (commands 132-140, 216, 281, 323 and the access flags 134-137) ------------------
    // Game_System keeps these; saves round-trip them through rpgExtra.system. Only menuAccess, saveAccess and
    // the battle/victory/defeat audio have a consumer here; see the compatibility notes in convert-mv.js.
    setSystemFlag({ key, value }) {
      const { project } = this;
      const { is2k3 } = this.ctx;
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
    },

    // Sprite_Timer: a small dark band with the M:SS count, top right, above the map and below the windows;
    // the second timer stacks underneath while it works.
    showTimer(id = 0) {
      const mwg = globalThis.mwg;
      const { game } = this.ctx;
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
    },
};
