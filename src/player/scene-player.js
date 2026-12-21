// The player and what follows it: vehicles, followers, pointer routing, encounters and the action trigger.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { TILE_FLAG_COUNTER, VEHICLE_AIRSHIP_BIT, VEHICLE_BOAT_BIT, VEHICLE_SHIP_BIT, characterCellIndex, characterPixelSize, passageAllowsStep } from './geometry.js';
import { DIRECTION_STEPS } from './event-movement.js';
import { addCharacterAnimations, addXpCharacterAnimations, safeCharacterCell } from './sprite-helpers.js';
import { PLAYER_MOVE_SPEED, facingOf } from './scene-rules.js';
import { encounterStepCount, followerStep, isDashing, pickTroop } from './map-rules.js';

export const playerMethods = {
    vehicleAt(x, y) {
      const { mapEntry } = this.ctx;
      for (const [name, vehicle] of Object.entries(this.rpgExtra?.vehicles || {})) if (vehicle && Number(vehicle.mapId) === Number(mapEntry.id) && Number(vehicle.x) === Number(x) && Number(vehicle.y) === Number(y)) return name;
      return null;
    },

    syncActiveVehicle() {
      const { mapEntry, position } = this.ctx;
      if (!this.activeVehicle) return;
      const vehicle = this.rpgExtra?.vehicles?.[this.activeVehicle];
      if (!vehicle) return;
      vehicle.mapId = Number(mapEntry.id); vehicle.x = Number(position.x); vehicle.y = Number(position.y);
      this.refreshVehicleSprites();
    },

    vehicleCanEnter(x, y) {
      const { map, tilesetFlags } = this.ctx;
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      if (this.activeVehicle === 'airship') return true;
      return passageAllowsStep(this.tileIdsAt(x, y), tilesetFlags, this.activeVehicle === 'boat' ? VEHICLE_BOAT_BIT : VEHICLE_SHIP_BIT) && this.eventAllowsStep(x, y);
    },

    // Whether the active vehicle can be left where it is (Game_Vehicle.isLandOk).
    vehicleLandOk() {
      const { position, tilesetFlags } = this.ctx;
      const { x, y } = position;
      if (this.activeVehicle === 'airship') return passageAllowsStep(this.tileIdsAt(x, y), tilesetFlags, VEHICLE_AIRSHIP_BIT) && passageAllowsStep(this.tileIdsAt(x, y), tilesetFlags, 0x0f);
      const [dx, dy] = DIRECTION_STEPS[this.facing] || [0, 1];
      const vehicle = this.activeVehicle;
      this.activeVehicle = null;
      const ok = this.canStep(x + dx, y + dy, dx, dy);
      this.activeVehicle = vehicle;
      return ok;
    },

    refreshVehicleSprites() {
      const mwg = globalThis.mwg;
      const { mapEntry, eventGeoms, eventSheets, fallbackSheetUrl, tileSize } = this.ctx;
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
    },

    // A game that gives its player a graphic at run time (`$game_player.character_name = "walk"`, often a sheet it composed and wrote
    // itself): the player is redrawn from that XP charset (4 columns x 4 rows). MV/MZ take theirs from the manifest.
    setPlayerCharacter(name) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const { isXp, characterAssetUrl, tileSize, loadResource } = this.ctx;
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
    },

    // Game_Followers: the party's second to fourth members walk behind the leader. Each follower takes the cell its
    // predecessor vacated on the same step, so the line follows the leader cell by cell (followerStep, map-rules.js).
    buildFollowers(world) {
      const { project } = this;
      const mwg = globalThis.mwg;
      const { eventGeoms, eventSheets, fallbackSheetUrl, isXp, tileSize, position } = this.ctx;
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
    },

    moveFollowers(trail) {
      const { map, loopX, loopY } = this.ctx;
      this.followers.forEach((follower, index) => {
        const step = followerStep({ x: follower.mover.x, y: follower.mover.y }, trail[index], { width: map.width, height: map.height, loopX, loopY });
        if (step) follower.mover.moveBy(step.dx, step.dy);
      });
    },

    updateFollowers(dt) {
      const { wrapCell, tileSize } = this.ctx;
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
    },

    stepGather() {
      const { map, loopX, loopY } = this.ctx;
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
    },

    // One step of the player in a direction: the keyboard and a clicked route both take it.
    // Returns whether the player moved.
    stepPlayer(dx, dy, facing) {
      const { wrapCell } = this.ctx;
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
    },

    // A click on the map: the screen point becomes a cell, and the player walks the shortest route there.
    pointerDown(event) {
      const { canvas, game, tileSize } = this.ctx;
      if (event.button !== 0) return;
      // While a window is open (message, choices, menu) a click is the space bar: the top window gets 'confirm'.
      if (this.dialogue || this.windows?.top) { this.windows?.handleAction('confirm'); return; }
      if (this.transferring || this.confirmLock) return;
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
    },

    // The route a click follows. A cell blocked by an event or a wall is reached from its nearest reachable neighbour,
    // so the player stands next to it and acts on it on arrival (MV's touch movement does the same).
    routeToCell(cellX, cellY) {
      const { wrapCell } = this.ctx;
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
    },

    // Stock Game_Player.triggerTouchAction: an action event on the clicked cell runs once the player is there, or
    // from the adjacent cell the player turns to face.
    finishPointerAction() {
      const { loopX, map, loopY } = this.ctx;
      const { x, y } = this.pointerAction;
      this.pointerAction = null;
      let dx = x - this.mover.x, dy = y - this.mover.y;
      // Map looping: an event at the far edge is adjacent across the seam.
      if (loopX) { if (dx > map.width / 2) dx -= map.width; else if (dx < -map.width / 2) dx += map.width; }
      if (loopY) { if (dy > map.height / 2) dy -= map.height; else if (dy < -map.height / 2) dy += map.height; }
      if (Math.abs(dx) + Math.abs(dy) === 1) { this.facing = facingOf(dx, dy); this.mover.turnTo(dx, dy); }
      this.runEventAt(x, y, 'action');
    },

    // Whether the dash applies to this step (Game_Player.updateDashing): a click destination dashes as well.
    dashRule() {
      const mwg = globalThis.mwg;
      const { mapEntry } = this.ctx;
      return isDashing({
        allowed: !this.activeVehicle && !mapEntry?.data?.disableDashing && !this.encounterBusy,
        shiftHeld: mwg.Input.isDown('dash'),
        alwaysDash: this.playerOptions().alwaysDash === true,
        destination: Boolean(this.pointerRoute?.length || this.pointerAction),
      });
    },

    // Shortest route over the cells the player can enter, with the same rules as the keyboard.
    // mwg's `shortestPath` runs the weighted flood and walks the cheapest chain back, so the
    // player only supplies the cells, their neighbours (wrapped at the map seam) and `canStep`.
    // Returns the cells after the start up to the target, or null when there is no route.
    findRoute(fromX, fromY, toX, toY) {
      const mwg = globalThis.mwg;
      const { map, wrapCell } = this.ctx;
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
    },

    // Game_Player.makeEncounterCount: re-armed on entering the map, on Change Encounter (136) and before each battle.
    rearmEncounter() {
      const { mapEntry } = this.ctx;
      this.encounterCount = encounterStepCount(Number(mapEntry?.data?.encounterStep ?? 30), Math.random);
    },

    // Scene_Map.updateEncounter: once the count is spent and nothing is running, the encounter's troop battles the player.
    maybeStartEncounter() {
      const { project } = this;
      const { mapEntry } = this.ctx;
      if (this.encounterCount > 0 || this.eventRunning || this.dialogue || this.encounterBusy || !this.hasTroopDatabase()) return;
      const troopId = pickTroop(mapEntry?.data?.encounterList, this.tileIdAt(this.mover.x, this.mover.y, 5), Math.random);
      // No battle to start: the count is re-armed anyway, as the engine does.
      if (!troopId || !project.database?.troops?.[troopId]) { this.rearmEncounter(); return; }
      this.encounterBusy = true;
      this.startBattle({ troopId, canEscape: true, canLose: false, encounter: true })
        .catch(error => console.warn('MWGP random encounter failed', error))
        .finally(() => { this.encounterBusy = false; });
    },

    // Game_Player.triggerAction: the event in front; when none starts and the cell in front is a counter, the one behind it.
    triggerAction() {
      const { wrapCell } = this.ctx;
      const [x, y] = this.targetCell();
      if (this.runEventAt(x, y, 'action')) return true;
      if (!this.tileFlagAt(x, y, TILE_FLAG_COUNTER, [0, 1, 2, 3])) return false;
      const [dx, dy] = DIRECTION_STEPS[this.facing] || [0, 0];
      const [behindX, behindY] = wrapCell(x + dx, y + dy);
      return this.runEventAt(behindX, behindY, 'action');
    },

    targetCell() {
      const { wrapCell, position } = this.ctx;
      const [dx, dy] = DIRECTION_STEPS[this.facing] || [0, 0];
      const [x, y] = wrapCell(position.x + dx, position.y + dy);
      return [x, y, 'action'];
    },

    refreshPartyVisuals({ refreshLeader = true } = {}) {
      const { project } = this;
      const { eventSheets, eventGeoms } = this.ctx;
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
    },
};
