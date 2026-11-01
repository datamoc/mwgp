// Move routes, vehicles, followers and the player's facing.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { TILE_FLAG_DAMAGE_FLOOR, TILE_FLAG_LADDER, routeSegments } from './geometry.js';
import { DIRECTION_STEPS } from './event-movement.js';
import { createMapEngine } from './map-engine.js';

export const movementMethods = {
    tileIdsAt(x, y) { return Array.from({ length: 4 }, (_, index) => this.tileIdAt(x, y, 3 - index)); },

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
    },

    // Game_Vehicle.updateAirshipAltitude: the airship rises while it is being driven (up to one tile)
    // and lowers back down when parked; the lift is applied to its sprite in updateCamera.
    updateVehicleAltitude(dt) {
      const target = this.activeVehicle === 'airship' ? 48 : 0;
      const step = 120 * dt;   // engine: 2 per frame at 60 fps
      this.airshipAltitude ??= 0;
      if (this.airshipAltitude < target) this.airshipAltitude = Math.min(target, this.airshipAltitude + step);
      else if (this.airshipAltitude > target) this.airshipAltitude = Math.max(target, this.airshipAltitude - step);
    },

    // Game_Followers.visible: switched by command 216 (the system flag is true when they show).
    followersShown() { return this.rpgExtra.system?.followers !== false; },

    // The cells before a step: the leader's, then each follower's. A follower moves to the cell in front of it in this list.
    followerTrail() {
      return [{ x: this.mover.x, y: this.mover.y }, ...(this.followers || []).map(follower => ({ x: follower.mover.x, y: follower.mover.y }))];
    },

    // Command 217 (Gather Followers): the event waits while the followers walk to the leader's cell; the player is held.
    gatherFollowers() {
      if (!this.followers?.length) return Promise.resolve();
      return new Promise(resolve => { this.gathering = resolve; });
    },

    clearPointer() { this.pointerRoute = null; this.pointerAction = null; },

    // Game_CharacterBase.increaseSteps: a step that lands on a ladder tile turns the character to face up.
    faceUpOnLadder(x, y) {
      if (!this.tileFlagAt(x, y, TILE_FLAG_LADDER, [0, 1, 2, 3])) return;
      this.facing = 'up';
      if (this.mover) this.mover.facing = 'up';
    },

    startMoveRoute(route) {
      const key = String(route.target || 'player');
      if (this.backgroundRoutes.has(key)) return undefined;
      const task = this.runMoveRoute(route.target, route.steps, route)
        .catch(error => console.error(`MWGP background movement route failed for ${key}`, error))
        .finally(() => this.backgroundRoutes.delete(key));
      this.backgroundRoutes.set(key, task);
      return undefined;
    },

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
    },

    eventLayerOffset(event) {
      const layer = this.routeOptions.get(`event:${event.id}`)?.layer;
      return layer === 0 ? -500 : layer === 2 ? 500 : 0;
    },

    // 2000/2003 Halt All Movement: every running route (the player's and the events') ends where it stands.
    haltMovement() {
      for (const route of [...this.activeRoutes]) { this.activeRoutes.delete(route); route.resolve(); }
    },

    setRouteThrough(route) {
      this.routeThrough.set(String(route.target || 'player'), route.value === true);
    },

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
    },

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
    },

    // 206 Get on/off Vehicle, the same action as pressing the vehicle key facing one.
    boardVehicle() { this.tryVehicleAction(); },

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
    },

    // MV, MZ, 2000 and 2003 vehicles follow the tileset's rules (2000/2003 through the terrain table the converter folds into the same bits): a boat sails where the tileset's boat bit is clear, a ship likewise, an
    // airship flies anywhere and lands only on a fully passable tile with the landing bit clear. Other engines' tile flags carry
    // no such bits, so their vehicles still ignore passability.
    usesVehiclePassability() {
      const { project } = this; return /rpg-maker-(m[vz]|200[03])/.test(String(project.source?.engine || '')); },

    tryVehicleAction() {
      const { project } = this;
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
    },

    // The game's own map rules, when a plugin overrides one (map-engine.js); built on first use, null without an engine.
    gameMapRules() {
      const { project } = this;
      if (this.mapRules === undefined) {
        this.mapRules = project.pluginLibrary?.order?.length && this.rgss ? createMapEngine(this.rgss, this.gameState, { mapHooks: project.pluginLibrary.mapHooks, sources: project.pluginLibrary.sources }) : null;
      }
      return this.mapRules;
    },

    // Game_Party.onPlayerWalk / Game_Actor.executeFloorDamage: each step on a damage floor costs every fighting member
    // 10 HP (never the last one unless the database's "floor death" option is on) and flashes the screen red.
    applyFloorDamage(x, y) {
      const { project } = this;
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
    },

    // 2000/2003 Key Input Processing (CommandKeyInputProc / KeyInputState.CheckInput): the value of the key asked for goes to the
    // variable - arrows 1-4 (down, left, right, up), decision 5, cancel 6, shift 7, digits 10-19, operators 20-24. Without
    // waiting it reads the keys held now; waiting it clears the variable, resets the triggers and waits for a fresh press, and
    // a timed command stores the wait in tenths of a second.
    async keyInput(state, spec) {
      const mwg = globalThis.mwg;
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
    },

    // Map events are plain records; a route moves them through a GridMover over a bare sprite that finishes each step within
    // the frame (events have always jumped tile to tile), and the record follows the mover in updateRoutes.
    eventMover(event) {
      const mwg = globalThis.mwg;
      let mover = this.eventMovers.get(event.id);
      if (!mover) {
        mover = new mwg.Rpg.GridMover({ x: 0, y: 0 }, event.x, event.y, { tileWidth: 1, tileHeight: 1, speed: 1e6 });
        this.eventMovers.set(event.id, mover);
      }
      mover.x = event.x; mover.y = event.y;
      mover.facing = event.facing || 'down';
      return mover;
    },
};
