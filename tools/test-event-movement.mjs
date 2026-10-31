import assert from 'node:assert/strict';
import { chooseDirections, chooseRm2kDirections, isNearPlayer, moveFrames, moveInterval, rm2kInterval, rm2kMoveFrames, rm2kStopFrames, stopFrames } from '../src/player/event-movement.js';

// Frequency 5 never waits, frequency 1 waits 120 frames (Game_Event.stopCountThreshold).
assert.equal(stopFrames(5), 0);
assert.equal(stopFrames(3), 60);
assert.equal(stopFrames(1), 120);
// Speed 4 takes 16 frames per tile, speed 6 four.
assert.equal(moveFrames(4), 16);
assert.equal(moveFrames(6), 4);
assert.equal(moveInterval(4, 3), (16 + 60) / 60);

const sequence = values => { let i = 0; return () => values[i++ % values.length]; };
const event = { x: 5, y: 5 };

// Random type: rolls 0-1 move randomly, 2-4 keep going forward, 5 stands still.
assert.deepEqual(chooseDirections({ type: 1, event, player: { x: 0, y: 0 }, facing: 'left', rng: sequence([0, 0.5]) }), ['right']);
assert.deepEqual(chooseDirections({ type: 1, event, player: { x: 0, y: 0 }, facing: 'left', rng: sequence([2.5 / 6]) }), ['left']);
assert.deepEqual(chooseDirections({ type: 1, event, player: { x: 0, y: 0 }, facing: 'left', rng: sequence([5.5 / 6]) }), []);

// Approach type: far away it wanders; near it heads for the player, longer axis first.
assert.equal(isNearPlayer({ x: 0, y: 0 }, { x: 10, y: 9 }), true);
assert.equal(isNearPlayer({ x: 0, y: 0 }, { x: 10, y: 10 }), false);
assert.deepEqual(chooseDirections({ type: 2, event: { x: 5, y: 5 }, player: { x: 2, y: 4 }, facing: 'down', rng: sequence([0]) }), ['left', 'up']);
assert.deepEqual(chooseDirections({ type: 2, event: { x: 5, y: 5 }, player: { x: 5, y: 9 }, facing: 'down', rng: sequence([0]) }), ['down']);
assert.deepEqual(chooseDirections({ type: 2, event: { x: 5, y: 5 }, player: { x: 2, y: 4 }, facing: 'right', rng: sequence([5.5 / 6]) }), ['right']);
assert.equal(chooseDirections({ type: 2, event: { x: 0, y: 0 }, player: { x: 40, y: 40 }, facing: 'down', rng: sequence([0.1, 0.1]) }).length, 1);

// Fixed and custom types are not decided here.
assert.deepEqual(chooseDirections({ type: 0, event, player: event }), []);
assert.deepEqual(chooseDirections({ type: 3, event, player: event }), []);

// RPG Maker 2000/2003: frequency 8 never waits, 7 waits 4 frames, 1 waits 256; speed 4 takes 8 frames per tile.
assert.equal(rm2kStopFrames(8), 0);
assert.equal(rm2kStopFrames(7), 4);
assert.equal(rm2kStopFrames(1), 256);
assert.equal(rm2kMoveFrames(4), 8);
assert.equal(rm2kMoveFrames(6), 2);
assert.equal(rm2kInterval(4, 6, { random: true, rng: () => 0 }), (8 + 8 * 3 / 5) / 60);
const at = { x: 5, y: 5 };
const roll = value => sequence([value]);
// Random: draws 0-2 go on, 3-4 turn left, 5-6 turn right, 7 turn round, 8-9 stand.
assert.deepEqual(chooseRm2kDirections({ type: 1, event: at, player: at, facing: 'down', rng: roll(0.1) }), ['down']);
assert.deepEqual(chooseRm2kDirections({ type: 1, event: at, player: at, facing: 'down', rng: roll(0.35) }), ['right']);
assert.deepEqual(chooseRm2kDirections({ type: 1, event: at, player: at, facing: 'down', rng: roll(0.55) }), ['left']);
assert.deepEqual(chooseRm2kDirections({ type: 1, event: at, player: at, facing: 'down', rng: roll(0.75) }), ['up']);
assert.deepEqual(chooseRm2kDirections({ type: 1, event: at, player: at, facing: 'down', rng: roll(0.95) }), []);
// Patrols: vertical goes down until it faces up, horizontal goes right until it faces left; each can turn round.
assert.deepEqual(chooseRm2kDirections({ type: 4, event: at, player: at, facing: 'left' }), ['down', 'up']);
assert.deepEqual(chooseRm2kDirections({ type: 4, event: at, player: at, facing: 'up' }), ['up', 'down']);
assert.deepEqual(chooseRm2kDirections({ type: 5, event: at, player: at, facing: 'left' }), ['left', 'right']);
// Approach and flee: out of sight they wander; in sight they head for (or away from) the player.
assert.deepEqual(chooseRm2kDirections({ type: 2, event: { x: 5, y: 5 }, player: { x: 2, y: 4 }, facing: 'down', rng: roll(0.5) }), ['left', 'up']);
assert.deepEqual(chooseRm2kDirections({ type: 6, event: { x: 5, y: 5 }, player: { x: 2, y: 4 }, facing: 'down', rng: roll(0.5) }), ['right', 'down']);
assert.equal(chooseRm2kDirections({ type: 2, event: at, player: at, inSight: false, rng: roll(0.5) }).length, 1);
console.log('event movement ok');
