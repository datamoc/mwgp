// RPG Maker 2000/2003 LCF reading (tools/lcf.mjs) against the real projects
// installed under RPGM_versions/ (skipped loudly when none is present):
// the map tree, the database sections and one map must come out with the
// counts and names the files actually contain. Run: node tools/test-lcf.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseMapTree, parseDatabase, parseMap, isLcfProject } from './lcf.mjs';
import { chipsetFrameFor, chipsetCellFor, isChipsetAutotile, chipsetTileQuads } from '../src/player/chipset.js';
import { controlOperand, unifiedType } from './lcf-operands.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync as readJsonSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const gamesRoot = join(root, 'RPGM_versions');
const projects = existsSync(gamesRoot)
  ? readdirSync(gamesRoot, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => join(gamesRoot, entry.name))
    .filter(dir => isLcfProject(readdirSync(dir)))
  : [];

if (!projects.length) {
  console.log('LCF: no RPG Maker 2000/2003 project under RPGM_versions/ — skipped');
  process.exit(0);
}

let checks = 0;
for (const dir of projects) {
  const tree = parseMapTree(readFileSync(join(dir, 'RPG_RT.lmt')));
  assert.ok(tree.maps.length > 10, `${dir}: map tree has entries`);
  assert.equal(tree.order.length, tree.maps.length, 'tree order covers every map');
  assert.ok(tree.maps[1]?.name.length > 0, 'second map is named');
  checks += 3;

  const database = parseDatabase(readFileSync(join(dir, 'RPG_RT.ldb')));
  for (const section of ['actors', 'skills', 'items', 'enemies', 'troops', 'states', 'tilesets', 'commonEvents']) {
    assert.ok(Array.isArray(database[section]) && database[section].length > 0, `database section ${section} parsed`);
    checks++;
  }
  const namedActors = database.actors.filter(actor => actor.name.trim().length >= 2);
  assert.ok(namedActors.length >= database.actors.length / 2, 'most actor names decode readably');
  assert.ok(database.system?.length > 0, 'system section kept');
  checks += 2;

  const map = parseMap(readFileSync(join(dir, 'Map0001.lmu')));
  assert.ok(map.width > 0 && map.height > 0, 'map dimensions');
  assert.equal(map.lower.length, map.width * map.height, 'lower layer covers the map');
  assert.equal(map.upper.length, map.width * map.height, 'upper layer covers the map');
  assert.equal(map.events.length, map.eventIds.length, 'events parsed for every event id');
  checks += 4;
  console.log(`LCF ok: ${dir.split(/[\\/]/).pop()} — ${tree.maps.length} maps, ${database.actors.length} actors, ${database.skills.length} skills, Map0001 ${map.width}x${map.height} with ${map.events.length} events`);

  // Full conversion to a validated MWGP manifest in a temp folder.
  const out = mkdtempSync(join(tmpdir(), 'mwgp-lcf-'));
  execFileSync(process.execPath, [join(root, 'tools', 'convert-lcf.mjs'), dir, out], { stdio: 'pipe' });
  execFileSync(process.execPath, [join(root, 'tools', 'validate-mwgp.js'), join(out, 'mwgp.json')], { stdio: 'pipe' });
  const manifest = JSON.parse(readJsonSync(join(out, 'mwgp.json'), 'utf8'));
  assert.equal(manifest.source.engine, 'rpg-maker-2003', 'manifest engine');
  assert.ok(manifest.maps.length > 10, 'converted maps present');
  const first = manifest.maps[0];
  assert.equal(first.data.data.length, first.data.width * first.data.height * 6, 'six layers per map');
  assert.ok(manifest.database.actors.length > 0 && manifest.database.enemies.length > 0, 'database converted');
  assert.ok(manifest.maps.some(entry => entry.mwgEvents.some(event => event.pages.some(page => page.commands.length))), 'events carry commands');
  checks += 5;

  // Control Switches converts the real [targetMode, first, last, mode] layout
  // (EasyRPG CommandControlSwitches): no switch id 0 target (the old misread
  // emitted ranges from 0), and real toggle cascades survive the round trip.
  {
    const targets = [];
    let toggles = 0;
    const walk = commands => {
      for (const command of commands || []) {
        if (typeof command?.setSwitch === 'string') targets.push(command.setSwitch);
        if (command?.if?.switch !== undefined && Array.isArray(command.then) && Array.isArray(command.else)) {
          const id = String(command.if.switch);
          if (command.then.some(c => c?.setSwitch === id && c.value === false) && command.else.some(c => c?.setSwitch === id && c.value === true)) toggles++;
          walk(command.then); walk(command.else);
        }
      }
    };
    for (const entry of manifest.maps) for (const event of entry.mwgEvents || []) for (const page of event.pages || []) walk(page.commands);
    assert.ok(targets.length > 0, 'switch commands converted');
    assert.ok(!targets.includes('0'), 'no switch id 0 target from the old range misread');
    assert.ok(toggles > 0, 'toggle cascade converts to an if/setSwitch pair');
    checks += 3;
  }

  // Variable skill ids and party/variable class targets convert instead of
  // going loud; only Maniac-only operand forms stay markers.
  {
    const loud = [];
    const walk = commands => {
      for (const command of commands || []) {
        if (command?.unsupported && [10440, 1008].includes(command.unsupported.code)) loud.push(command.unsupported.code);
        walk(command.then); walk(command.else);
      }
    };
    for (const entry of manifest.maps) for (const event of entry.mwgEvents || []) for (const page of event.pages || []) walk(page.commands);
    assert.deepEqual(loud, [], 'no loud skill/class markers in real streams');
    checks++;
  }

  // Control Variables operands (code 10220) never go loud on real streams;
  // every operand shape is unit-tested below (Shadow's Penance keeps its lone
  // kind-5 use in an uncalled common event, so no corpus asserts the actor path).
  {
    const loud = [];
    const walk = commands => {
      for (const command of commands || []) {
        if (command?.unsupported?.code === 10220) loud.push(command.unsupported);
        walk(command.then); walk(command.else);
      }
    };
    for (const entry of manifest.maps) for (const event of entry.mwgEvents || []) for (const page of event.pages || []) walk(page.commands);
    assert.deepEqual(loud, [], 'no loud variable markers in real streams');
    checks++;

  }

  // Jump to Label (12120): a jump whose target label is nowhere in its list
  // is an engine no-op (EasyRPG searches the frame only) and converts to
  // nothing; landed jumps stay goto inside stories. Neither game keeps a
  // loud marker.
  {
    const missed = [];
    const deep = commands => {
      for (const command of commands || []) {
        if (command?.unsupported?.code === 12120) missed.push(command.unsupported);
        for (const story of [command?.inlineStory, command?.story]) if (story?.passages) for (const name of Object.keys(story.passages)) deep(story.passages[name]);
        deep(command.then); deep(command.else);
        if (command.branches) for (const branch of command.branches) deep(branch);
        if (command.cancelBranch) deep(command.cancelBranch);
        if (command.loop) deep(command.loop);
      }
    };
    for (const entry of manifest.maps) for (const event of entry.mwgEvents || []) for (const page of event.pages || []) {
      deep(page.commands);
      if (page.story) for (const name of Object.keys(page.story.passages || {})) deep(page.story.passages[name]);
    }
    assert.deepEqual(missed, [], 'no loud jump markers in real streams');
    checks++;
  }

  // Timer Operation (10230) converts on real streams, including the 2003
  // second timer (id 1): set, start and stop all run on their own slot.
  {
    const loud = [];
    const walk = commands => {
      for (const command of commands || []) {
        if (command?.unsupported?.code === 10230) loud.push(command.unsupported);
        walk(command.then); walk(command.else);
      }
    };
    for (const entry of manifest.maps) for (const event of entry.mwgEvents || []) for (const page of event.pages || []) walk(page.commands);
    assert.deepEqual(loud, [], 'no loud timer markers in real streams');
    checks++;
  }
  // The player reads database.<table>[id] as for MV: every record must sit at its own id (a troop's enemy, the party leader, an item).
  for (const table of ['actors', 'classes', 'skills', 'enemies', 'troops', 'states', 'items', 'weapons', 'armors']) {
    const misplaced = (manifest.database[table] || []).findIndex((record, index) => record && Number(record.id) !== index);
    assert.equal(misplaced, -1, `database.${table} holds a record away from its own id (index ${misplaced})`);
    checks++;
  }
  console.log(`LCF convert ok: ${manifest.maps.length} maps validated`);
}

// Control Variables operand shapes (tools/lcf-operands.mjs), driven directly:
// kind 4 classifies through the database item table, kind 5 reads actor stats,
// kind 6 resolves the hero and events, kind 7 reads the player counters;
// forms outside the vocabulary stay null (loud downstream).
{
  unifiedType.set(41, 1); unifiedType.set(42, 3);
  const op = (type, a, b) => controlOperand([0, 5, 5, 0, type, a, b]);
  assert.deepEqual(op(5, 7, 5), { gameData: { kind: 'actor', actor: { value: 7 }, sub: 5 } }, 'kind 5 reads actor maxMp');
  assert.deepEqual(op(5, 1, 0), { gameData: { kind: 'actor', actor: { value: 1 }, sub: 0 } }, 'kind 5 reads actor level');
  assert.deepEqual(op(5, 2, 14), { gameData: { kind: 'actor', actor: { value: 2 }, sub: 14 } }, 'kind 5 reads actor equipment');
  assert.deepEqual(op(5, 7, 15), { gameData: { kind: 'actor', actor: { value: 7 }, sub: 15 } }, 'kind 5 Maniac sub 15 reads the actor id');
  assert.equal(op(5, 7, 18), null, 'kind 5 sub beyond the Maniac range stays loud');
  assert.deepEqual(op(4, 41, 0), { gameData: { kind: 'weaponCount', id: '41' } }, 'kind 4 weapon id counts weapons');
  assert.deepEqual(op(4, 42, 0), { gameData: { kind: 'armorCount', id: '42' } }, 'kind 4 armor id counts armor');
  assert.deepEqual(op(4, 43, 0), { gameData: { kind: 'itemCount', id: '43' } }, 'kind 4 unknown id counts items');
  assert.deepEqual(op(4, 41, 1), { gameData: { kind: 'equippedItemCount', id: '41' } }, 'kind 4 equipped count');
  assert.deepEqual(op(6, 10001, 1), { gameData: { kind: 'playerX' } }, 'kind 6 hero x');
  assert.deepEqual(op(6, 10005, 3), { gameData: { kind: 'event', id: 'self', sub: 3 } }, 'kind 6 this-event facing');
  assert.deepEqual(op(6, 9, 2), { gameData: { kind: 'event', id: '9', sub: 2 } }, 'kind 6 event y');
  assert.deepEqual(op(6, 10002, 1), { gameData: { kind: 'event', id: '10002', sub: 1 } }, 'kind 6 vehicle is an event id the player resolves');
  assert.deepEqual(op(7, 0, 0), { gameData: { kind: 'gold' } }, 'kind 7 Other(0) gold');
  assert.deepEqual(op(7, 1, 0), { gameData: { kind: 'timer' } }, 'kind 7 Other(1) first timer');
  assert.deepEqual(op(7, 2, 0), { gameData: { kind: 'partySize' } }, 'kind 7 Other(2) party size');
  assert.deepEqual(op(7, 6, 0), { gameData: { kind: 'defeatCount' } }, 'kind 7 Other(6) defeats');
  assert.deepEqual(op(7, 7, 9), { gameData: { kind: 'escapeCount' } }, 'kind 7 Other(7) escapes, p[6] ignored');
  assert.deepEqual(op(7, 9, 0), { gameData: { kind: 'timer2' } }, 'kind 7 Other(9) second timer');
  assert.deepEqual(op(7, 8, 0), { gameData: { kind: 'midiTicks' } }, 'kind 7 Other(8) MIDI ticks');
  assert.deepEqual(op(7, 10, 0), { gameData: { kind: 'systemDate' } }, 'kind 7 Maniac date');
  assert.deepEqual(op(0, 3, 0), { value: 3 }, 'kind 0 constant');
  assert.deepEqual(op(3, 1, 6), { random: [1, 6] }, 'kind 3 random range');
  assert.deepEqual(op(2, 0, 0), { variableVariable: '0' }, 'kind 2 variable-of-variable');
  checks += 24;
}

// Chipset atlas mapping (src/player/chipset.js, facts from the EasyRPG layout).
assert.deepEqual(chipsetCellFor(5000), { x: 12, y: 0 }, 'first simple lower tile');
assert.deepEqual(chipsetCellFor(10000), { x: 18, y: 8 }, 'first upper tile');
assert.deepEqual(chipsetCellFor(3000), { x: 3, y: 4 }, 'first animated tile');
assert.equal(chipsetCellFor(4100), null, 'autotile has no static cell');
assert.equal(isChipsetAutotile(4100), true, 'ground autotile');
assert.equal(isChipsetAutotile(5000), false, 'simple tile is not an autotile');
assert.ok(chipsetFrameFor(5000) > 1 && chipsetFrameFor(4100) > 480, 'frames are 1-based into the atlas');
checks += 7;

// Autotile quarter composition (EasyRPG GenerateAutotileAB/D, animation
// frame 0): each autotile id splices four 8x8 quarters from the chipset.
assert.deepEqual(chipsetTileQuads(4000), [{ x: 16, y: 160 }, { x: 24, y: 160 }, { x: 16, y: 168 }, { x: 24, y: 168 }], 'ground autotile 4000 quarters (block 0 interior)');
assert.deepEqual(chipsetTileQuads(4049), [{ x: 0, y: 128 }, { x: 8, y: 128 }, { x: 0, y: 136 }, { x: 8, y: 136 }], 'ground autotile variant 49 quarters');
assert.deepEqual(chipsetTileQuads(0), [{ x: 0, y: 64 }, { x: 8, y: 64 }, { x: 0, y: 72 }, { x: 8, y: 72 }], 'water autotile 0 quarters (all B)');
assert.deepEqual(chipsetTileQuads(1046), [{ x: 48, y: 0 }, { x: 56, y: 0 }, { x: 48, y: 8 }, { x: 56, y: 8 }], 'water autotile 1046 quarters (all A, block 1)');
assert.equal(chipsetTileQuads(2999), null, 'out-of-range water variant has no composition');
assert.equal(chipsetTileQuads(5000), null, 'simple tile has no quarter composition');
checks += 6;
console.log(`LCF checks passed (${checks})`);
