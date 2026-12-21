// How events move: self movement, step animation, routes and the pathfinding command.
// Methods of PlayerScene (installed by player-core.js with installMethods); `this` is the scene.
import { PLAYER_MOVE_SPEED, facingOf, tracePath } from './scene-rules.js';
import { addCharacterAnimations, addXpCharacterAnimations, safeCharacterCell } from './sprite-helpers.js';
import { TILE_FLAG_LADDER, characterCellIndex, characterPixelSize, toRouteSteps } from './geometry.js';
import { DEFAULT_FREQUENCY, DEFAULT_SPEED, DIRECTION_STEPS, chooseDirections, chooseRm2kDirections, moveFrames, moveInterval, rm2kInterval, rm2kMoveFrames, rm2kStopFrames, stopFrames } from './event-movement.js';

export const eventMoveMethods = {
    movementAction(state, spec) {
      const { position, mapEntry } = this.ctx;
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
    },

    setRouteImage(route, { rememberRoute = true } = {}) {
      const mwg = globalThis.mwg;
      const { eventSheets, eventGeoms, isXp, tileSize, mapEntry } = this.ctx;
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
    },

    runRouteSegment(target, steps, options = {}) {
      const mwg = globalThis.mwg;
      const { mapEntry, loopX, map, loopY } = this.ctx;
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
    },

    // Autonomous movement of events (the page's "Autonomous Movement"): random and approach decide a step every
    // move-time-plus-stop-time (speed and frequency; a route's Change Speed/Frequency overrides the page); a custom
    // route runs as a background route. Events hop a tile at a time and wait while anything else is happening.
    updateSelfMovement(dt) {
      const mwg = globalThis.mwg;
      const { mapEntry, map, loopX, loopY, position, wrapCell } = this.ctx;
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
    },

    // Game_CharacterBase.updateAnimation: an event cycles its walking pattern 0-1-2-1 while it moves (walking animation on) and
    // all the time when the page has "stepping animation"; one pattern lasts (9 - speed) * 3 frames. Otherwise it keeps the
    // pattern its page shows.
    updateEventAnimation(dt) {
      const mwg = globalThis.mwg;
      const { eventSheets, eventGeoms } = this.ctx;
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
    },

    updateRoutes(dt) {
      const { position, wrapCell } = this.ctx;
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
    },

    turnRoute(route) {
      const { mapEntry } = this.ctx;
      if (!route || route.target === 'player') { this.turnPlayer(route?.direction || route); return; }
      const eventId = String(route.target || '').startsWith('event:') ? String(route.target).slice(6) : '';
      const event = (mapEntry?.mwgEvents || []).find(candidate => String(candidate.id) === eventId);
      if (event) { event.facing = route.direction; this.refreshEventSprites(); }
    },

    // EasyRPG Pathfinder: finds a route for an event to a cell (breadth first over the cells the event may enter, other
    // events blocking unless ignored, at most `searchMax` cells examined) and walks it, up to `lengthMax` steps; the command
    // waits for the walk when asked to. No route found: the event stays where it is.
    async pathfind(state, spec) {
      const mwg = globalThis.mwg;
      const { mapEntry, map } = this.ctx;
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
    },
};
