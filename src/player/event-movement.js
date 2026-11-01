// Autonomous event movement, the rules of RPG Maker's Game_Event.updateSelfMovement (rpg_objects.js / rmmz_objects.js),
// and, with rules 'rm2k', those of RPG Maker 2000/2003 as EasyRPG Player's game_event.cpp runs them.
// Pure: the scene gives positions and a random generator and gets back which way to try, so the rules are unit-tested
// in Node (tools/test-event-movement.mjs). Types: 0 fixed, 1 random, 2 approach the player, 3 custom route (a route
// the scene runs itself); 2000/2003 add 4 vertical patrol, 5 horizontal patrol and 6 flee from the player.

export const DIRECTION_STEPS = { down: [0, 1], left: [-1, 0], right: [1, 0], up: [0, -1] };
const DIRECTIONS = ['down', 'left', 'right', 'up'];

export const DEFAULT_SPEED = 4;
export const DEFAULT_FREQUENCY = 3;

// Game_Event.stopCountThreshold: frames to stand still before the next move (frequency 1-5).
export function stopFrames(frequency = DEFAULT_FREQUENCY) {
  return 30 * (5 - Math.min(5, Math.max(1, Number(frequency))));
}

// Game_CharacterBase.distancePerFrame = 2^speed / 256 of a tile, so a tile takes this many frames.
export function moveFrames(speed = DEFAULT_SPEED) {
  return 256 / 2 ** Math.min(6, Math.max(1, Number(speed)));
}

// Seconds from the start of one move to the start of the next.
export function moveInterval(speed, frequency) {
  return (moveFrames(speed) + stopFrames(frequency)) / 60;
}

// Game_Event.isNearThePlayer: the sum of both distances under 20 tiles.
function axisDelta(from, to, size, loop) {
  let delta = from - to;
  if (loop && size > 0) {
    if (delta > size / 2) delta -= size;
    else if (delta < -size / 2) delta += size;
  }
  return delta;
}

export function isNearPlayer(event, player, map = {}) {
  return Math.abs(axisDelta(event.x, player.x, map.width, map.loopX))
    + Math.abs(axisDelta(event.y, player.y, map.height, map.loopY)) < 20;
}

function randomDirection(rng) {
  return DIRECTIONS[Math.floor(rng() * 4)];
}

// Game_Character.moveTowardCharacter: the longer axis first, then the other one when that move fails.
function towardPlayer(event, player, map = {}) {
  const sx = axisDelta(event.x, player.x, map.width, map.loopX);
  const sy = axisDelta(event.y, player.y, map.height, map.loopY);
  const horizontal = sx === 0 ? [] : [sx > 0 ? 'left' : 'right'];
  const vertical = sy === 0 ? [] : [sy > 0 ? 'up' : 'down'];
  return Math.abs(sx) > Math.abs(sy) ? [...horizontal, ...vertical] : [...vertical, ...horizontal];
}

// Directions to try, in order, for one self-movement decision; an empty list means stand still this time.
// `facing` is the event's current direction (moveForward).
export function chooseDirections({ type, event, player, facing = 'down', map, rng = Math.random }) {
  if (type === 1) {
    const roll = Math.floor(rng() * 6);
    if (roll <= 1) return [randomDirection(rng)];
    if (roll <= 4) return [facing];
    return [];
  }
  if (type === 2) {
    if (!isNearPlayer(event, player, map)) return [randomDirection(rng)];
    const roll = Math.floor(rng() * 6);
    if (roll <= 3) return towardPlayer(event, player, map);
    if (roll === 4) return [randomDirection(rng)];
    return [facing];
  }
  return [];
}

// ---- RPG Maker 2000/2003 (EasyRPG Player: game_character.cpp, game_event.cpp) ------------------------------------

const TURN_LEFT = { down: 'right', right: 'up', up: 'left', left: 'down' };
const TURN_RIGHT = { down: 'left', left: 'up', up: 'right', right: 'down' };
const REVERSE = { down: 'up', up: 'down', left: 'right', right: 'left' };

// Game_Character::GetMaxStopCountForStep: frames to wait after a step (frequency 1-8; 8 never waits).
export function rm2kStopFrames(frequency = 8) {
  const f = Math.min(8, Math.max(1, Number(frequency)));
  return f >= 8 ? 0 : 2 ** (9 - f);
}

// A step moves 1 << (1 + speed) of 256 units per frame (speed 1-6).
export function rm2kMoveFrames(speed = 4) {
  return 256 / 2 ** (1 + Math.min(6, Math.max(1, Number(speed))));
}

// Seconds from the start of one step to the start of the next; the random type waits (3-6)/5 of that, as
// Game_Event::SetMaxStopCountForRandom does.
export function rm2kInterval(speed, frequency, { random = false, rng = Math.random } = {}) {
  const wait = rm2kStopFrames(frequency);
  return (rm2kMoveFrames(speed) + (random ? wait * (Math.floor(rng() * 4) + 3) / 5 : wait)) / 60;
}

// Game_Event::MoveTypeRandom, MoveTypeCycle and MoveTypeTowardsOrAwayPlayer: the directions to try, in order.
// `inSight` stands for "within the screen and two tiles around it" (the scene knows the camera).
export function chooseRm2kDirections({ type, event, player, facing = 'down', inSight = true, map, rng = Math.random }) {
  if (type === 1) {
    const draw = Math.floor(rng() * 10);
    if (draw < 3) return [facing];
    if (draw < 5) return [TURN_LEFT[facing]];
    if (draw < 7) return [TURN_RIGHT[facing]];
    if (draw < 8) return [REVERSE[facing]];
    return [];
  }
  if (type === 4 || type === 5) {
    const forward = type === 4 ? 'down' : 'right';
    const direction = facing === REVERSE[forward] ? REVERSE[forward] : forward;
    return [direction, REVERSE[direction]];
  }
  if (type === 2 || type === 6) {
    if (!inSight) return [DIRECTIONS[Math.floor(rng() * 4)]];
    const draw = Math.floor(rng() * 10);
    if (draw === 0) return [facing];
    if (draw === 1) return [DIRECTIONS[Math.floor(rng() * 4)]];
    const toward = towardPlayer(event, player, map);
    return type === 2 ? toward : toward.map(direction => REVERSE[direction]);
  }
  return [];
}
