// RPG Maker 2000/2003 -> MWGP converter. Reads the LCF project
// (RPG_RT.ldb database, RPG_RT.lmt map tree, MapXXXX.lmu maps) with
// tools/lcf.mjs and emits an MWGP manifest the player runs:
//
//   node tools/convert-lcf.mjs "<project folder>" "<output folder>"
//
// Maps become MV-shaped six-layer data whose tile ids are chipset atlas
// frames (src/player/chipset.js, shared with the player, which composes
// the atlas from the chipset image). Event pages and a first vocabulary of
// event commands convert to MWGP commands; everything else is an explicit
// { unsupported } marker, never a silent drop. The database maps onto the
// MV-shaped tables the battle runner and menu read (2003's ATB specifics
// and DynRPG/Maniac patch commands stay out, loudly where they appear).
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseDatabase, parseMapTree, parseMap, readArray, readBer, readChunks, findChunk, chunkInt, chunkString } from './lcf.mjs';
import { CONVERTER_VERSION } from './converter-version.mjs';
import { chipsetFrameFor } from '../src/player/chipset.js';
import { buildAudioIndex } from './audio-index.mjs';
import { toPng } from './rm2k-image.mjs';
import { unifiedType, unifiedKind, amountOf, controlOperand } from './lcf-operands.mjs';

const [source, output] = process.argv.slice(2);
if (!source || !output) { console.error('usage: convert-lcf.mjs <project folder> <output folder>'); process.exit(2); }

const int = (chunks, id, fallback = 0) => { const chunk = findChunk(chunks, id); return chunk ? chunkInt(chunk) : fallback; };
const str = (chunks, id) => chunkString(findChunk(chunks, id));
const flag = (chunks, id) => int(chunks, id) !== 0;
const shorts = chunk => { const values = []; if (chunk) for (let i = 0; i + 1 < chunk.data.length; i += 2) values.push(chunk.data.readInt16LE(i)); return values; };
const subChunks = chunk => (chunk ? readChunks(chunk.data, 0, chunk.data.length) : []);

// ---- event commands ---------------------------------------------------------
// RM2000/2003 command codes (liblcf rpg::EventCommand) -> MWGP vocabulary.
// Layouts pinned against the EasyRPG Player interpreters (local reference
// checkout C:/Users/miche/dev/EasyRPG/Player/src/game_interpreter*.cpp, notes
// in notes/rpgmaker-docs/lcf-command-params.md) and the real command streams of
// the two installed projects.
const CODE = {
  message: 10110, message2: 20110, choice: 10110 + 30, inputNumber: 10150, switches: 10210, vars: 10220,
  gold: 10310, items: 10320, party: 10330, shop: 10720, inn: 10730, teleport: 10810, picture: 11110, movePicture: 11120,
  erasePicture: 11130, wait: 11410, bgm: 11510, sound: 11550, conditional: 12010, elseBranch: 22010,
  endBranch: 22011, loop: 12210, endLoop: 22210, breakLoop: 12220, exitEvent: 12310, eraseEvent: 12320,
  callCommon: 1005, gameOver: 12420, returnTitle: 12510, comment: 12410, choiceOption: 20140, choiceEnd: 20141,
  messageOptions: 10120, face: 10130, timer: 10230,
  changeExp: 10410, changeLevel: 10420, changeParameters: 10430, changeSkills: 10440, changeEquipment: 10450,
  changeHp: 10460, changeSp: 10470, changeCondition: 10480, fullHeal: 10490,
  changeName: 10610, changeTitle: 10620, changeSprite: 10630, changeActorFace: 10640, changeVehicleGraphic: 10650,
  changeSystemBgm: 10660, changeSystemSfx: 10670,
  enemyEncounter: 10710, enterHeroName: 10740,
  memorizeLocation: 10820, recallLocation: 10830, enterExitVehicle: 10840, setVehicleLocation: 10850, changeEventLocation: 10860, tradeEvents: 10870,
  eraseScreen: 11010, showScreen: 11020, tintScreen: 11030, flashScreen: 11040, shakeScreen: 11050, weather: 11070,
  battleAnimation: 11210, playerVisibility: 11310, moveEvent: 11330,
  fadeoutBgm: 11520, memorizeBgm: 11530, playMemorizedBgm: 11540, playMovie: 11560,
  changeTileset: 11710, changePbg: 11720, encounterSteps: 11740,
  openSaveMenu: 11910, changeSaveAccess: 11930, openMainMenu: 11950, changeMenuAccess: 11960, openLoad: 5001, exitGame: 5002,
  changeTeleportAccess: 11820, changeEscapeAccess: 11840,
  label: 12110, jumpToLabel: 12120, callEvent: 12330,
  changeMonsterHp: 13110, changeMonsterMp: 13120, changeMonsterCondition: 13130,
  showHiddenMonster: 13150, changeBattleBg: 13210, terminateBattle: 13410, changeClass: 1008, battleAnimationB: 13260, battleBranch: 13310, battleElse: 23310, battleEnd: 23311,
};

// RM2000/2003 directions in commands and conditions: 0 up, 1 right, 2 down, 3 left.
const LCF_DIRECTIONS = ['up', 'right', 'down', 'left'];

// (Control Variables operand shapes live in ./lcf-operands.mjs.)


// RM2k3 move-route codes (liblcf MoveCommand, 0-based) -> MWGP move step descriptors.
// Only codes 32-35 carry stream parameters (DecodeMove in EasyRPG's interpreter shared code).
const ROUTE_STEP = { 0: { dx: 0, dy: -1 }, 1: { dx: 1, dy: 0 }, 2: { dx: 0, dy: 1 }, 3: { dx: -1, dy: 0 }, 4: { dx: 1, dy: -1 }, 5: { dx: 1, dy: 1 }, 6: { dx: -1, dy: 1 }, 7: { dx: -1, dy: -1 } };
const ROUTE_MOVE = { 8: { random: true }, 9: { toward: true }, 10: { away: true }, 11: { forward: true } };
const ROUTE_TURN = { 12: 'up', 13: 'right', 14: 'down', 15: 'left', 16: 'right90', 17: 'left90', 18: 'around', 19: 'random', 20: 'random', 21: 'toward', 22: 'away' };

// Change Sprite/Face rewrite the actor's whole image record (changeActorImages replaces
// every field), so the conversion tracks each actor's images across the project.
const actorImages = new Map();
const imagesFor = id => {
  let record = actorImages.get(id);
  if (!record) {
    const actor = database.actors.find(a => a.id === id) || {};
    record = {
      characterName: str(actor.chunks, 0x03), characterIndex: int(actor.chunks, 0x04),
      faceName: str(actor.chunks, 0x0f), faceIndex: int(actor.chunks, 0x10),
    };
    actorImages.set(id, record);
  }
  return record;
};

function parseCommands(data) {
  // EventCommand array chunk: per command, code/indent BER, string, params.
  const commands = [];
  let cursor = 0;
  const ber = () => { let value = 0; for (;;) { const byte = data[cursor++]; value = value * 128 + (byte & 0x7f); if (!(byte & 0x80)) return value; } };
  while (cursor < data.length) {
    const code = ber(); if (code === 0 || code === 10) break;
    const indent = ber();
    const length = ber();
    const string = data.subarray(cursor, cursor + length).toString('latin1'); cursor += length;
    const count = ber();
    const parameters = Array.from({ length: count }, () => ber());
    commands.push({ code, indent, string, parameters });
  }
  return commands;
}

let databaseMaps = { commonEvents: new Map() };

// A call is inlined unless it would recurse (the same event already open above it) or chain absurdly deep.
const MAX_INLINE_DEPTH = 8;
const canInline = (context, key) => (context.depth || 0) < MAX_INLINE_DEPTH && !(context.stack || []).includes(key);

// A common event or event page called from a command list: its commands, one level deeper. Labels at its top level make it a
// story of its own (a command that runs its passages), so a jump inside it finds its label.
function inlineCommands(raw, context, key) {
  const deeper = { ...context, depth: (context.depth || 0) + 1, stack: [...(context.stack || []), key] };
  const hasLabels = raw.some(command => command.code === CODE.label && command.indent === 0);
  if (!hasLabels) return convertCommandList(raw, { ...deeper, inStory: false, rawList: raw });
  const converted = convertPageStory(raw, { ...deeper, inStory: true });
  return converted.story ? [{ inlineStory: converted.story }] : converted.commands;
}

function convertCommandList(list, context = {}) {
  const out = [];
  let i = 0;
  const unsupported = command => out.push({ unsupported: { code: command.code, kind: 2003 } });
  while (i < list.length) {
    const command = list[i];
    const p = command.parameters;
    switch (command.code) {
      case CODE.message: case CODE.message2: {
        const lines = [command.string];
        while (list[i + 1]?.code === CODE.message2) { i++; lines.push(list[i].string); }
        out.push({ say: lines.join('\n'), ...(context.face ? { portrait: context.face } : {}) });
        break;
      }
      case CODE.face: context.face = { name: command.string, index: 0 }; break;
      case CODE.messageOptions: out.push({ messageOptions: { position: p[1] || 0, frame: p[0] !== 0 ? 2 : 0 } }); break;
      case 10140: { // Show Choice: options are the following 20140 arms.
        const choice = { ask: '', choices: [], branches: [] };
        i++;
        while (list[i]?.code === CODE.choiceOption) {
          const label = list[i].string;
          const index = choice.choices.length;
          const branch = collectBlock(list, ++i, command.indent);
          choice.choices.push({ text: label, value: index });
          choice.branches[index] = convertCommandList(branch.commands, context);
          i = branch.next;
        }
        if (list[i]?.code === CODE.choiceEnd) i++;
        out.push(choice);
        continue;
      }
      case CODE.inputNumber: out.push({ inputNumber: { variable: String(p[1]), digits: p[0] || 1 } }); break;
      case CODE.switches: {
        // Real layout (EasyRPG CommandControlSwitches): [targetMode (0 single | 1 range | 2 variable single), first, last, mode (0 on | 1 off | 2 toggle)]
        if (p[0] === 2) { // the target switch id is read from variable p[1] when the command runs
          if (![0, 1, 2].includes(p[3]) || !(p[1] > 0)) { unsupported(command); break; }
          out.push({ setSwitchIndirect: { variable: String(p[1]), mode: ['on', 'off', 'toggle'][p[3]] } });
          break;
        }
        if (![0, 1, 2].includes(p[3])) { unsupported(command); break; }
        const first = p[1] || 0, last = p[0] === 1 ? p[2] || 0 : first;
        if (first <= 0 || last < first) { unsupported(command); break; }
        if (p[3] === 2) { // toggle: flip each switch of the range from its current value
          for (let id = first; id <= last; id++) out.push({ if: { switch: String(id), equals: true }, then: [{ setSwitch: String(id), value: false }], else: [{ setSwitch: String(id), value: true }] });
          break;
        }
        for (let id = first; id <= last; id++) out.push({ setSwitch: String(id), value: p[3] !== 1 });
        break;
      }
      case CODE.vars: {
        // RM2000/2003 layout (verified against EasyRPG's CommandControlVariables and
        // real tuples): p[0] target mode (0 single, 1 range, 2/3 indirect), p[1] first
        // var, p[2] last var, p[3] operation (0 set, 1 add, 2 sub, 3 mult, 4 div,
        // 5 mod), p[4] operand type, p[5..6] operands. The earlier converter read
        // p[2]/p[3]/p[4] as op/type/value — every Control Variables misconverted.
        const operation = ['set', 'add', 'subtract', 'multiply', 'divide', 'modulo', 'bitOr', 'bitAnd', 'bitXor', 'shiftLeft', 'shiftRight'][p[3]];
        const operand = operation ? controlOperand(p, { ...context, rpg2k3: database.rpg2k3 }) : null;
        if (![0, 1, 2, 3].includes(p[0]) || !operation || !operand) { unsupported(command); break; }
        if (p[0] === 2) {
          if (Number(p[1]) < 1) { unsupported(command); break; }
          out.push({ modifyVariable: { targetVariable: String(p[1]), operation, operand } });
          break;
        }
        if (p[0] === 3) {
          if (Number(p[1]) < 1 || Number(p[2]) < 1) { unsupported(command); break; }
          out.push({ modifyVariable: { targetRangeVariables: [String(p[1]), String(p[2])], operation, operand } });
          break;
        }
        // ControlVariables resolves a single target when target mode is 0,
        // and normalizes reversed ranges before applying the operation.
        // (The decoded parameters still contain p[2] for single-target rows.)
        let first = Number(p[1] || 0), last = p[0] === 1 ? Number(p[2] || 0) : first;
        if (![first, last].every(Number.isSafeInteger) || last < 1 || first < 1) { unsupported(command); break; }
        if (last < first) [first, last] = [last, first];
        if (first !== last) {
          out.push({ modifyVariable: { targetRange: [String(first), String(last)], operation, operand } });
          break;
        }
        for (let id = first; id <= last; id++) {
          if (operation === 'set' && operand.value !== undefined) out.push({ setVariable: String(id), value: operand.value });
          else if (operation === 'add' && operand.value !== undefined) out.push({ addVariable: String(id), amount: operand.value });
          else out.push({ modifyVariable: { target: String(id), operation, operand } });
        }
        break;
      }
      case CODE.timer: {
        // EasyRPG CommandTimerOperation: p[0] 0 set the time (p[1] 0 direct | 1 a variable, p[2] seconds or variable id),
        // 1 start (p[3] visible, p[4] in battle), 2 stop; 2003 adds a timer id in p[5]. The player runs both timers
        // (rpgExtra.timer/timer2); only a nonzero id is written, so existing manifests keep the id-less shape.
        const tag = (p[5] || 0) > 0 ? { id: p[5] } : {};
        if (p[0] === 0) {
          if (p[1] === 0) out.push({ timer: { ...tag, set: p[2] || 0 } });
          else if (p[1] === 1) out.push({ timer: { ...tag, setVariable: String(p[2]) } });
          else unsupported(command);
        } else if (p[0] === 1) out.push({ timer: { ...tag, resume: true } });
        else if (p[0] === 2) out.push({ timer: { ...tag, stop: true } });
        else unsupported(command);
        break;
      }
      case CODE.gold:
        // p[1] 0 direct / 1 a variable (read when the command runs, like MV 125).
        if (p[1] === 0) out.push({ changeGold: (p[0] === 1 ? -1 : 1) * (p[2] || 0) });
        else if (p[1] === 1) out.push({ changeGold: { variable: String(p[2]), op: p[0] === 1 ? 'sub' : 'add' } });
        else unsupported(command);
        break;
      case CODE.items: {
        // p[0] operation (0 add / 1 remove), p[1] item-id mode (0 direct), p[2] id,
        // p[3] amount mode, p[4] amount. RM2000 ids span items AND weapons/armors.
        if (p[1] > 1 || p[3] > 1) { unsupported(command); break; }
        const amount = p[3] === 0 ? (p[0] === 1 ? -1 : 1) * (p[4] || 0) : { variable: String(p[4]), op: p[0] === 1 ? 'sub' : 'add' };
        if (p[1] === 1) { out.push({ changeItem: { idVariable: String(p[2]), amount } }); break; } // the id (hence the store) is read when the command runs
        const kind = unifiedKind(p[2] || 0);
        out.push(kind === 1 ? { changeWeapon: { id: p[2], amount } } : kind === 2 ? { changeArmor: { id: p[2], amount } } : { changeItem: { id: p[2] || 0, amount } });
        break;
      }
      case CODE.party: {
        // p[0] operation (0 add / 1 remove), p[1] id mode (0 direct, 1 a variable), p[2] actor id (or variable).
        if (p[1] > 1) { unsupported(command); break; }
        out.push({ changeParty: { ...(p[1] === 1 ? { actorVariable: String(p[2]) } : { actorId: p[2] || 0 }), add: p[0] === 0 } });
        break;
      }
      case CODE.shop: case CODE.inn: {
        // Shop: p[0] 0 buy&sell / 1 buy only / 2 sell only, p[1] shop type, p[2] handlers flag; the goods ids start at p[4]
        // (CommandOpenShop in EasyRPG). Inn: p[0] type, p[1] price, p[2] handlers flag. With the handlers flag the command
        // is followed by its two arms at the same indent (Transaction/NoTransaction, Stay/NoStay) and an End marker; each
        // arm runs depending on what the player did (a shop trade happened, the party stayed).
        const arms = { first: [], second: [] };
        if (p[2]) {
          const firstCode = command.code === CODE.shop ? 20720 : 20730;
          if (list[i + 1]?.code === firstCode) {
            const first = collectBlock(list, i + 2, command.indent);
            arms.first = convertCommandList(first.commands, context);
            i = first.next - 1;
            if (list[i + 1]?.code === firstCode + 1) {
              const second = collectBlock(list, i + 2, command.indent);
              arms.second = convertCommandList(second.commands, context);
              i = second.next - 1;
            }
            if (list[i + 1]?.code === firstCode + 2) i++;
          }
        }
        if (command.code === CODE.inn) {
          out.push({ inn: { price: p[1] || 0, innType: p[0] || 0, stay: arms.first, noStay: arms.second } });
          break;
        }
        const goods = p.slice(4).filter(id => id > 0).map(id => ({ kind: unifiedKind(id), id }));
        if (!goods.length) { unsupported(command); break; }
        out.push({ shop: { goods, purchaseOnly: p[0] === 1, sellOnly: p[0] === 2, transaction: arms.first, noTransaction: arms.second } });
        break;
      }
      case CODE.teleport: out.push({ transfer: { mapId: p[0], x: p[1], y: p[2] } }); break;
      case CODE.picture: {
        const at = (p[1] & 0xff) === 1 ? { xVar: String(p[2]), yVar: String(p[3]) } : { x: p[2] || 0, y: p[3] || 0 }; // x/y direct or read from variables when the command runs
        out.push({
          picture: {
            id: p[0], name: command.string, origin: (p[1] >> 8) & 0xff ? 1 : 0, ...at,
            scaleX: p[5] || 100, scaleY: p[5] || 100, opacity: 255 - (p[6] || 0),
          },
        });
        if (p[8] || p[9] || p[10] || p[11]) out.push({ tintPicture: { id: p[0], tone: [p[8] || 0, p[9] || 0, p[10] || 0, p[11] || 0], duration: 0, wait: false } });
        break;
      }
      case CODE.movePicture: {
        const at = (p[1] & 0xff) === 1 ? { xVar: String(p[2]), yVar: String(p[3]) } : { x: p[2] || 0, y: p[3] || 0 };
        out.push({
          movePicture: {
            id: p[0], ...at,
            scaleX: p[5] || 100, scaleY: p[5] || 100, opacity: 255 - (p[6] || 0),
            duration: (p[14] || 0) / 10, wait: (p[15] || 0) !== 0,
          },
        });
        if (p[8] || p[9] || p[10] || p[11]) out.push({ tintPicture: { id: p[0], tone: [p[8] || 0, p[9] || 0, p[10] || 0, p[11] || 0], duration: (p[14] || 0) / 10, wait: (p[15] || 0) !== 0 } });
        break;
      }
      case CODE.erasePicture: out.push({ erasePicture: p[0] }); break;
      case CODE.wait: out.push({ wait: (p[0] || 0) / 10 }); break;
      case CODE.bgm: out.push({ playBgm: { name: command.string, volume: p[1] ?? 100, pitch: p[2] ?? 100 } }); break; // p[0] fade-in
      case CODE.sound: out.push({ sound: { name: command.string, volume: p[1] ?? 100, pitch: p[2] ?? 100 } }); break;
      case CODE.conditional: {
        const result = convertCondition(p, command, context);
        const thenBlock = collectBlock(list, i + 1, command.indent);
        let elseCommands = [];
        let next = thenBlock.next;
        if (list[next]?.code === CODE.elseBranch && list[next].indent === command.indent) {
          const elseBlock = collectBlock(list, next + 1, command.indent);
          elseCommands = elseBlock.commands; next = elseBlock.next;
        }
        if (list[next]?.code === CODE.endBranch) next++;
        if (result) out.push({
          if: result.condition,
          then: convertCommandList(result.negate ? elseCommands : thenBlock.commands, context),
          else: convertCommandList(result.negate ? thenBlock.commands : elseCommands, context),
        });
        else unsupported(command);
        i = next; continue;
      }
      case CODE.loop: {
        const body = collectBlock(list, i + 1, command.indent);
        let next = body.next;
        if (list[next]?.code === CODE.endLoop) next++;
        out.push({ loop: convertCommandList(body.commands, context) });
        i = next; continue;
      }
      case CODE.breakLoop: out.push({ breakLoop: true }); break;
      case CODE.exitEvent: out.push({ exitEvent: true }); break;
      case CODE.eraseEvent: out.push({ eraseEvent: true }); break;
      case CODE.gameOver: out.push({ gameOver: true }); break;
      case CODE.returnTitle: out.push({ returnToTitle: true }); break;
      case CODE.openLoad: out.push({ menu: 'load' }); break; // Open Load Menu (5001): the file window, like MV 352
      case CODE.exitGame: out.push({ returnToTitle: true }); break; // Exit Game (5002): a browser tab has no process to quit; the title screen is the playable equivalent
      case 5003: out.push({ systemFlag: { key: 'atbMode', value: 'toggle' } }); break; // Toggle ATB Mode (RPG Maker 2003)
      // 5004 Toggle Fullscreen / 5005 Open Video Options: handled below (the browser owns the window)
      case 1007: out.push({ systemFlag: { key: `battleCombo:${p[0] || 0}`, value: { command: p[1] || 0, multiple: p[2] || 0 } } }); break; // Enable Combo (stored; 2k3 battle-row detail)
      case 1009: if (database.rpg2k3) out.push({ systemFlag: { key: 'changeBattleCommands', value: { mode: p[0] || 0, actorId: p[1] || 0, commandId: p[2] || 0, add: p[3] !== 0 } } }); break; // RM2K3 only; RPG_RT ignores this command in RM2K
      // 11810 Teleport Targets / 11830 Escape Target: handled below (stored destination memory)
      case CODE.tradeEvents: { // ValueOrVariableBitfield(com, 2, 0, 0/1): bits of p[2] read an id from a variable instead
        if ((p[2] & 3) !== 0) { unsupported(command); break; }
        const ref = id => id === 10001 ? 'player' : id === 10005 ? (context.eventId != null ? String(context.eventId) : 'self') : id >= 10002 && id <= 10004 ? null : id > 0 ? String(id) : null;
        const a = ref(p[0] || 0), b = ref(p[1] || 0);
        if (!a || !b) { unsupported(command); break; }
        if (a === b) break; // swapping an event with itself is a no-op (GetCharacter twice, MoveTo same cell)
        out.push({ swapEvents: { a, b } });
        break;
      }
      case CODE.callCommon: {
        const common = databaseMaps.commonEvents.get(p[0]);
        if (!common) { unsupported(command); break; }
        if (canInline(context, `common:${p[0]}`)) out.push(...inlineCommands(parseCommands(common), context, `common:${p[0]}`));
        else out.push({ commonEvent: String(p[0]) });
        break;
      }
      case CODE.callEvent: {
        // p[0] 0 common event / 1 map event page / 2 indirect. Common events and
        // pages of an event on this map are inlined by the same conversion the 1005 path uses (the commands keep the caller's
        // event as "this event", as the engine's interpreter does).
        if (p[0] === 1) {
          const target = p[1] === 10005 ? (context.eventId ?? 'self') : p[1];
          const pageData = context.rawEvents?.find(event => event.id === target)?.pages?.[(p[2] || 1) - 1];
          const data = pageData && findChunk(pageData.chunks, 0x34);
          if (data && canInline(context, `page:${target}:${p[2]}`)) out.push(...inlineCommands(parseCommands(data.data), context, `page:${target}:${p[2]}`));
          else if (data || !context.rawEvents) out.push({ callEventPage: { eventId: String(target), page: p[2] || 1 } });
          else unsupported(command);
          break;
        }
        if (p[0] === 2) {
          // EasyRPG resolves both the event id and page number from variables at
          // runtime; unlike a static page call this cannot be safely inlined.
          out.push({ callEventPage: { eventIdVar: String(p[1]), pageVar: String(p[2]) } });
          break;
        }
        if (p[0] === 3 || p[0] === 4) {
          // Maniac Patch variants call a common event selected by a variable;
          // mode 4 dereferences that variable once more (Game_Variables::GetIndirect).
          out.push({ commonEventVar: { variable: String(p[1]), indirect: p[0] === 4 } });
          break;
        }
        if (p[0] !== 0) { unsupported(command); break; }
        const common = databaseMaps.commonEvents.get(p[1]);
        if (!common) { unsupported(command); break; }
        if (canInline(context, `common:${p[1]}`)) out.push(...inlineCommands(parseCommands(common), context, `common:${p[1]}`));
        else out.push({ commonEvent: String(p[1]) });
        break;
      }
      case CODE.jumpToLabel: {
        // EasyRPG searches only the current frame's list: a jump whose target
        // label is nowhere in this list is a silent no-op there (it falls
        // through), so it converts to nothing. Stories resolve the rest through
        // passages; an inlined flat list has no passage table to jump in.
        const scope = context.rawList || list;
        const landed = scope.some(entry => entry.code === CODE.label && (entry.parameters[0] ?? 0) === (p[0] ?? 0));
        if (!landed) break;
        if (context.depth && !context.inStory) unsupported(command);
        else out.push({ goto: String(p[0] ?? 0) });
        break;
      }
      case CODE.label: break; // marker: the page story split consumes it
      case CODE.changeExp: // scope, actor, operation, operandType, operand, show
        out.push({ changeActorStat: { stat: 'exp', scope: p[0], actor: p[1], amount: amountOf(p[3], p[4]), sign: p[2] === 0 ? 1 : -1, show: p[5] !== 0 } });
        break;
      case CODE.changeLevel:
        out.push({ changeLevel: { scope: p[0], actor: p[1], amount: amountOf(p[3], p[4]), sign: p[2] === 0 ? 1 : -1, show: p[5] !== 0 } });
        break;
      case CODE.changeParameters: // scope, actor, operation, param, operandType, operand
        out.push({ changeActorStat: { stat: 'param', scope: p[0], actor: p[1], param: p[3], amount: amountOf(p[4], p[5]), sign: p[2] === 0 ? 1 : -1 } });
        break;
      case CODE.changeSp:
        out.push({ changeActorStat: { stat: 'mp', scope: p[0], actor: p[1], amount: amountOf(p[3], p[4]), sign: p[2] === 0 ? 1 : -1 } });
        break;
      case CODE.changeSkills: {
        if (p[3] !== 0 && p[3] !== 1) { unsupported(command); break; } // indirect/switch skill ids are Maniac-only
        out.push({ changeSkill: { scope: p[0], actor: p[1], learn: p[2] === 0, ...(p[3] === 1 ? { skillVariable: String(p[4]) } : { skill: p[4] || 0 }) } });
        break;
      }
      case CODE.changeEquipment: {
        // p[0] who (0 the whole party, 1 the actor p[1], 2 the actor named by variable p[1]); p[2] 0 equip an item (p[3] 0 direct
        // id / 1 a variable, p[4]) or 1 take off slot p[3]+1 (slot 6: everything). The item goes into the slot of its own type
        // whatever the actor could wear, as CommandChangeEquipment does.
        const who = p[0] === 0 ? { party: true } : p[0] === 1 ? { actor: p[1] } : p[0] === 2 ? { actorVariable: String(p[1]) } : null;
        if (!who) { unsupported(command); break; }
        if (p[2] === 1) { out.push({ changeEquipment: { ...who, slot: (p[3] || 0) + 1, item: 0 } }); break; }
        if (p[2] === 0 && p[3] === 1) { out.push({ changeEquipment: { ...who, itemVariable: String(p[4]) } }); break; }
        if (p[2] === 0 && p[3] === 0) {
          const kind = unifiedKind(p[4] || 0);
          if (kind === 0) break; // a consumable has no slot: the engine ignores the command
          out.push({ changeEquipment: { ...who, slot: kind === 1 ? 1 : unifiedType.get(p[4]) || 0, item: p[4] } });
          break;
        }
        unsupported(command);
        break;
      }
      case CODE.changeHp: // scope, actor, operation, operandType, operand, lethal — MV 311's layout
        out.push({ changeHp: { scope: p[0], actor: p[1], amount: amountOf(p[3], p[4]), sign: p[2] === 0 ? 1 : -1, allowDeath: p[5] !== 0 } });
        break;
      case CODE.changeCondition:
        out.push({ changeState: { scope: p[0], actor: p[1], add: p[2] === 0, state: p[3] } });
        break;
      case CODE.fullHeal:
        out.push({ recoverAll: { scope: p[0], actor: p[1] } });
        break;
      case CODE.changeName:
        out.push({ changeActorText: { actor: p[0], field: 'name', text: command.string } });
        break;
      case CODE.changeTitle:
        out.push({ changeActorText: { actor: p[0], field: 'nickname', text: command.string } });
        break;
      case CODE.changeSprite: {
        const images = imagesFor(p[0] || 0);
        images.characterName = command.string; images.characterIndex = p[1] || 0;
        // p[2] transparent flag: the vocabulary has no actor transparency (partial).
        out.push({ changeActorImages: { actor: p[0] || 0, ...images, battlerName: '' } });
        break;
      }
      case CODE.changeActorFace: {
        const images = imagesFor(p[0] || 0);
        images.faceName = command.string; images.faceIndex = p[1] || 0;
        out.push({ changeActorImages: { actor: p[0] || 0, ...images, battlerName: '' } });
        break;
      }
      case CODE.changeVehicleGraphic: // p[0] 0 boat / 1 ship / 2 airship
        out.push({ systemFlag: { key: `vehicleImage:${p[0] || 0}`, value: { name: command.string, index: p[1] || 0 } } });
        break;
      case CODE.changeSystemBgm: {
        // Contexts (liblcf Game_System BGM): 0 title, 1 battle, 2 victory, 3 defeat,
        // 4 gameover, 5 boat, 6 ship, 7 airship. Vehicles use the player's 0-based ids.
        const key = { 0: 'titleBgm', 1: 'battleBgm', 2: 'victoryMe', 3: 'defeatMe', 4: 'gameoverMe', 5: 'vehicleBgm:0', 6: 'vehicleBgm:1', 7: 'vehicleBgm:2' }[p[0]];
        if (!key) { unsupported(command); break; }
        out.push({ systemFlag: { key, value: { name: command.string, volume: p[2] ?? 100, pitch: p[3] ?? 100 } } });
        break;
      }
      // 10680 Change System Graphics (name, p[0] stretch, p[1] font) and 10690 Change Screen Transitions (p[0] kind, p[1] effect):
      // kept in rpgExtra.system like the other 2003 system settings; the player draws its own window skin and fades.
      case 10680: out.push({ systemFlag: { key: 'systemGraphics', value: { name: command.string, stretch: p[0] ?? 0, font: p[1] ?? 0 } } }); break;
      case 10690: out.push({ systemFlag: { key: `screenTransition:${p[0] ?? 0}`, value: p[1] ?? 0 } }); break;
      case CODE.changeSystemSfx:
        out.push({ systemFlag: { key: `systemSfx:${p[0]}`, value: { name: command.string, volume: p[1] ?? 100, pitch: p[2] ?? 100 } } });
        break;
      case CODE.enemyEncounter: {
        if (p[0] !== 0) { unsupported(command); break; } // troop id from a variable
        // p[3] escape mode (0 disallow), p[4] defeat mode (0 game over): the custom
        // handlers branch on 20710 win / 20711 escape / 20712 defeat, ended by 20713.
        const branches = {};
        let next = i + 1;
        while (next < list.length) {
          const marker = list[next];
          const name = { 20710: 'win', 20711: 'escape', 20712: 'defeat' }[marker.code];
          if (!name || marker.indent !== command.indent) break;
          const block = collectBlock(list, next + 1, command.indent);
          branches[name] = convertCommandList(block.commands, context);
          next = block.next;
        }
        while (list[next]?.code === 20713 && list[next].indent === command.indent) next++;
        out.push({ battle: { troopId: p[1] || 0, canEscape: p[3] !== 0, canLose: p[4] !== 0, ...(Object.keys(branches).length ? { branches } : {}) } });
        i = next; continue;
      }
      case CODE.enterHeroName: out.push({ inputName: { target: 'player', actorId: p[0], maxLength: 6 } }); break;
      case CODE.memorizeLocation:
        out.push(
          { modifyVariable: { target: String(p[0]), operation: 'set', operand: { gameData: { kind: 'mapId' } } } },
          { modifyVariable: { target: String(p[1]), operation: 'set', operand: { gameData: { kind: 'playerX' } } } },
          { modifyVariable: { target: String(p[2]), operation: 'set', operand: { gameData: { kind: 'playerY' } } } },
        );
        break;
      case CODE.recallLocation:
        out.push({ transfer: { mapVar: String(p[0]), xVar: String(p[1]), yVar: String(p[2]) } });
        break;
      case CODE.enterExitVehicle: out.push({ vehicleBoard: true }); break; // boards or leaves at the player's cell, like MV 206
      case CODE.setVehicleLocation: {
        if (p[1] !== 0) { unsupported(command); break; } // coordinates from variables
        out.push({ vehicleLocation: { vehicle: p[0] || 0, mapId: p[2], x: p[3] || 0, y: p[4] || 0 } });
        break;
      }
      case CODE.changeEventLocation: {
        // p[0] event id, p[1] operand mode (0 direct, 1 variables), p[2..3] x/y,
        // p[4] facing+1 (2003). The player's relocate moves the player or a map event.
        const id = p[0] || 0;
        const target = id === 0 || id === 10001 ? 'player'
          : id === 10005 ? (context.eventId != null ? `event:${context.eventId}` : 'self')
          : id >= 10002 && id <= 10004 ? null
          : id > 0 ? `event:${id}` : null;
        if (!target || p[1] > 1) { unsupported(command); break; }
        const coords = p[1] === 0 ? { x: p[2] || 0, y: p[3] || 0 } : { varX: String(p[2]), varY: String(p[3]) };
        const facing = LCF_DIRECTIONS[(p[4] || 0) - 1];   // 0 keeps the facing, 1-4 are direction + 1
        out.push({ relocate: { target, ...coords, ...(facing && target === 'player' ? { facing } : {}) } });
        break;
      }
      case 10910: case 10920: {
        // Store Terrain ID (10910: the terrain id in the tile flags) and Store Event ID (10920): p[0] 0 direct or 1 variables, p[1..2] x/y (or their variables), p[3] the result variable.
        if (p[0] > 1) { unsupported(command); break; }
        const where = p[0] === 0 ? { x: p[1] || 0, y: p[2] || 0 } : { xVar: String(p[1]), yVar: String(p[2]) };
        out.push({ locationInfo: { variable: String(p[3] ?? 0), info: command.code === 10910 ? 0 : 1, ...where } });
        break;
      }
      case CODE.eraseScreen: out.push({ screenFade: { direction: 'out', duration: 24 / 60 } }); break;
      case CODE.showScreen: out.push({ screenFade: { direction: 'in', duration: 24 / 60 } }); break;
      case CODE.tintScreen:
        out.push({ screenTint: { tone: [p[0] || 0, p[1] || 0, p[2] || 0, p[3] || 0], duration: (p[4] || 0) / 10, wait: p[5] !== 0 } });
        break;
      case CODE.flashScreen: // RM2000/2003 flash power runs 0-31
        out.push({ screenFlash: { color: [p[0] || 0, p[1] || 0, p[2] || 0], peak: Math.max(0, Math.min(1, (p[3] || 0) / 31)), duration: (p[4] || 0) / 10, wait: p[5] !== 0 } });
        break;
      case CODE.shakeScreen:
        out.push({ screenShake: { power: p[0] || 0, speed: p[1] || 0, duration: (p[2] || 0) / 10, wait: p[3] !== 0 } });
        break;
      case CODE.weather: {
        // 0 none, 1 rain, 2 snow, 3 fog (2003). Fog has no MWGP weather.
        if (p[0] === 3) { unsupported(command); break; }
        out.push({ weather: { type: ['none', 'rain', 'snow'][p[0]] || 'none', power: p[1] || 0, duration: 0, wait: false } });
        break;
      }
      case CODE.battleAnimation: {
        // p[0] animation, p[1] target (10001 hero, 10005 this event, else an event
        // id), p[2] wait, p[3] global flag (shown across maps; not reproduced).
        if (p[1] >= 10002 && p[1] <= 10004) { unsupported(command); break; }
        const target = p[1] === 10001 ? -1 : p[1] === 10005 && context.eventId != null ? context.eventId : p[1] || 0;
        out.push({ animation: { target, animation: p[0] || 0, wait: p[2] !== 0 } });
        break;
      }
      case 11060: {
        // Pan screen: p[0] 0 lock / 1 unlock / 2 pan; a pan carries direction
        // (0 up, 1 right, 2 down, 3 left), distance and speed. The 2k3 wait flag
        // rides along: the player's scroll tween is awaited like any call. The
        // camera lock/unlock has no vocabulary form.
        // The pan speed 1-6 moves 2 << speed of 256 units a frame, twice MV's scroll speed of the same number.
        if (p[0] === 2) out.push({ scrollMap: { direction: [8, 6, 2, 4][p[1]] || 2, distance: p[2] || 0, speed: Math.min(6, Math.max(1, p[3] || 1)) + 1, ...(p[4] ? { wait: true } : {}) } });
        else if (p[0] === 0 || p[0] === 1) out.push({ cameraLock: p[0] === 0 });
        else if (p[0] === 3) out.push({ resetPan: { speed: Math.min(6, Math.max(1, p[3] || 1)) + 1, ...(p[4] ? { wait: true } : {}) } });
        else unsupported(command);
        break;
      }
      case CODE.moveEvent: {
        if ((p[2] & 4) !== 0) { unsupported(command); break; } // event id from a variable
        const id = p[0] || 0;
        const target = id === 0 || id === 10001 ? 'player'
          : id === 10005 ? (context.eventId != null ? `event:${context.eventId}` : 'self')
          : id >= 10002 && id <= 10004 ? null // vehicle routes: the player's routes reach only events and the player
          : id > 0 ? `event:${id}` : null;
        if (!target) { unsupported(command); break; }
        const commands = [];
        let pending = [];
        let routeOnly = true;
        let jump = null;
        const flush = () => { if (pending.length) { commands.push({ move: { target, steps: pending } }); pending = []; } };
        const stream = p.slice(4);
        let cursor = 0;
        // The route is a run of 32-bit parameters holding BER integers (EasyRPG's DecodeInt: seven bits per parameter, high bit
        // continues): a switch id above 127 takes two parameters (135, 100 is switch 996). The move code and the characters of
        // a string are raw parameters.
        const readByte = () => stream[cursor++] ?? 0;
        const readInt = () => { let value = 0; for (;;) { const part = readByte(); value |= part & 0x7f; if (part & 0x80) value <<= 7; else return value; } };
        const readString = () => Array.from({ length: readInt() }, () => String.fromCharCode(readByte() & 0xff)).join('');
        while (cursor < stream.length) {
          const code = readByte();
          if (code === 24) { jump = { dx: 0, dy: 0, steps: [] }; continue; } // begin jump
          if (code === 25) { // end jump: the engine simulates the inner moves; the net displacement is the landing
            if (jump) {
              if (jump.steps.length) pending.push({ jump: { dx: jump.dx, dy: jump.dy } });
              jump = null;
            }
            continue;
          }
          if (jump) {
            const inner = ROUTE_STEP[code];
            if (inner) { jump.dx += inner.dx; jump.dy += inner.dy; jump.steps.push(inner); continue; }
            if (jump.steps.length) pending.push(...jump.steps); // a random/relative move ruins the landing: plain steps
            jump = null;
          }
          const step = ROUTE_STEP[code] || ROUTE_MOVE[code];
          if (step) { pending.push(step); continue; }
          const turn = ROUTE_TURN[code];
          if (turn) { pending.push({ turn }); continue; }
          if (code === 23) { pending.push({ wait: 0.5 }); continue; } // one step's pause (no duration in the stream)
          if (code === 26 || code === 27) { flush(); commands.push({ routeOption: { target, option: 'directionFix', value: code === 26 } }); routeOnly = false; continue; }
          if (code === 32 || code === 33) { flush(); commands.push({ setSwitch: String(readInt() ?? 0), value: code === 32 }); routeOnly = false; continue; }
          if (code === 34) { flush(); const name = readString(); const index = readInt(); if (name) { characterNames.add(name); commands.push({ routeImage: { target, image: { name, index, direction: 2, pattern: 1 } } }); } routeOnly = false; continue; }
          if (code === 35) { flush(); const name = readString(); const volume = readInt(); const pitch = readInt(); readInt(); if (name) commands.push({ sound: { name, volume, pitch } }); routeOnly = false; continue; }
          if (code === 36 || code === 37) { flush(); commands.push({ routeThrough: { target, value: code === 36 } }); routeOnly = false; continue; }
          if (code === 38 || code === 39) { flush(); commands.push({ routeOption: { target, option: 'walkAnimation', value: code === 39 } }); routeOnly = false; continue; }
          if (code === 40 || code === 41) { flush(); commands.push({ setTransparent: { target, value: code === 40 } }); routeOnly = false; continue; }
          // 28-31: one step up or down of the speed (1-6) or frequency (1-8) scale; the player's routeOption carries it as a delta.
          if (code >= 28 && code <= 31) { flush(); commands.push({ routeOption: { target, option: code <= 29 ? 'speed' : 'frequency', delta: code % 2 === 0 ? 1 : -1 } }); routeOnly = false; continue; }
          flush();
          commands.push({ unsupported: { code: command.code, kind: 2003, route: code } });
          routeOnly = false;
        }
        // Maniac AddMoveRoute (3027) appends supported actions to the route immediately
        // above it. Unknown action kinds remain explicit unsupported markers.
        let addAt = i + 1;
        const addRouteWarnings = [];
        while (list[addAt]?.code === 3027 && list[addAt].indent === command.indent) {
          const added = list[addAt], a = added.parameters || [], modes = Number(a[0] || 0), kind = Number(a[1]);
          const operand = slot => {
            const parameter = slot + 1;
            const mode = (modes >> ((slot - 1) * 2)) & 3;
            if (mode === 0) return { value: Number(a[parameter] || 0) };
            if (mode === 1) return { variable: String(a[parameter] || 0) };
            if (mode === 2) return { variableVariable: String(a[parameter] || 0) };
            return null;
          };
          let supported = true;
          if (kind === 0) {
            const moveCode = operand(1), repeatValue = a.length <= 3 ? { value: 1 } : operand(2);
            if (!moveCode || !repeatValue || moveCode.value !== undefined && !(ROUTE_STEP[moveCode.value] || ROUTE_MOVE[moveCode.value])) supported = false;
            else pending.push({ addMove: { direction: moveCode, count: repeatValue } });
          } else if (kind === 1) {
            const direction = operand(1);
            if (!direction || direction.value !== undefined && (direction.value < 0 || direction.value > 10)) supported = false;
            else pending.push({ addFace: direction });
          } else if (kind === 2) pending.push({ wait: 0.5 });
          else if (kind === 3) {
            const dx = operand(1), dy = operand(2);
            if (!dx || !dy) supported = false;
            else pending.push({ addJump: { dx, dy } });
          } else if (kind === 4) {
            const type = operand(1), value = operand(2);
            if (!type || !value || type.value === 0 || type.value !== undefined && (type.value < 1 || type.value > 3)) supported = false;
            else pending.push({ addToggle: { type, value } });
          } else if (kind === 5) {
            const type = operand(1), value = operand(2);
            if (!type || !value || type.value !== undefined && (type.value < 0 || type.value > 2)) supported = false;
            else pending.push({ addSetting: { type, value } });
          } else if (kind === 6) {
            const id = operand(1), value = operand(2);
            if (!id || !value) supported = false;
            else pending.push({ addSwitch: { id, value } });
          } else if (kind === 7) {
            const index = operand(1), nameIsVariable = (modes & (1 << 4)) !== 0;
            const name = nameIsVariable ? { variable: String(a[5] || 0) } : { value: String(a[5] || '') };
            if (!index || !String(a[5] || '') && !nameIsVariable) supported = false;
            else { const characterName = nameIsVariable ? name : name.value; if (!nameIsVariable) characterNames.add(characterName); pending.push({ addGraphic: { name, index } }); }
          } else if (kind === 8) {
            const nameIsVariable = (modes & (1 << 5)) !== 0;
            const name = nameIsVariable ? { variable: String(a[5] || 0) } : { value: String(a[5] || '') };
            const volume = a.length > 2 ? operand(1) : { value: 100 };
            const pitch = a.length > 3 ? operand(2) : { value: 100 };
            const pan = a.length > 4 ? operand(3) : { value: 50 };
            if ((!nameIsVariable && !name.value) || !volume || !pitch || !pan) supported = false;
            else { if (!nameIsVariable) soundNames.add(name.value); pending.push({ addSound: { name, volume, pitch, pan } }); }
          } else supported = false;
          if (!supported) addRouteWarnings.push({ unsupported: { code: added.code, kind: 2003 } });
          addAt++;
        }
        i = addAt - 1;
        if (routeOnly && !commands.length && pending.length) {
          // One pure route: repeat/skippable ride on the move itself.
          out.push({ move: { target, steps: pending, repeat: (p[2] & 1) !== 0, skippable: (p[3] || 0) !== 0 } });
        } else {
          flush();
          out.push(...commands);
        }
        out.push(...addRouteWarnings);
        // "Proceed with Movement" (11340) waits for the route to finish: it folds
        // into the move that just went out. Non-repeating routes are awaited by
        // the runner anyway, so this matters for background (repeating) ones.
        if (list[i + 1]?.code === 11340 && list[i + 1].indent === command.indent) {
          const last = [...out].reverse().find(entry => entry.move);
          if (last?.move) { last.move = { ...last.move, wait: true }; i++; }
        }
        break;
      }
      case 2050: { // EasyRPG Call Movement Action: action name plus value/variable operands.
        const action = String(command.string || '');
        const actionsWithValue = new Set(['SetMoveSpeed', 'SetMoveFrequency', 'SetTransparency', 'SetAnimationType', 'SetFacingLocked', 'SetLayer', 'SetFlying']);
        const pairActions = new Set(['Event2Event', 'FaceTowards', 'FaceAway']);
        const noValueActions = new Set(['StopMovement', 'ChangeCharset/actor1']);
        if (![...actionsWithValue, ...pairActions, ...noValueActions].includes(action)) { unsupported(command); break; }
        const operand = (mode, value) => mode === 0 ? { value: Number(value || 0) } : mode === 1 ? { variable: String(value || 0) } : null;
        const target = operand(p[0], p[1]);
        const parameter = actionsWithValue.has(action) ? operand(p[2], p[3]) : pairActions.has(action) ? operand(p[2], p[3]) : undefined;
        if (!target || (actionsWithValue.has(action) || pairActions.has(action)) && !parameter) { unsupported(command); break; }
        out.push({ movementAction: { action, target, ...(parameter ? { parameter } : {}) } });
        break;
      }
      case 11320: {
        // Flash Sprite: p[0] the character (10001 hero, 10005 this event, else an event id), p[1..3] colour 0-31, p[4] strength
        // 0-31, p[5] duration in tenths of a second, p[6] wait. Maniac adds
        // five four-bit ValueEvalMode selectors in p[7] for those first fields.
        const vehicles = { 10002: 'boat', 10003: 'ship', 10004: 'airship' };
        const targetFor = value => vehicles[value] ? `vehicle:${vehicles[value]}`
          : value === 10001 ? 'player' : value === 10005 || value === 0
            ? (context.eventId == null ? 'player' : String(context.eventId)) : String(value);
        const operand = (index, shift) => {
          if (p.length <= 7) return { value: Number(p[index] || 0) };
          const mode = ((Number(p[7]) || 0) >>> (shift * 4)) & 0xf;
          if (mode === 0) return { value: Number(p[index] || 0) };
          if (mode === 1) return { variable: String(p[index] || 0) };
          if (mode === 2) return { variable: String(p[index] || 0), indirect: true };
          if (mode === 3) return { switch: String(p[index] || 0) };
          if (mode === 4) return { switch: String(p[index] || 0), indirect: true };
          return null;
        };
        if (p.length > 7) {
          const values = [0, 1, 2, 3, 4].map((_, shift) => operand(shift, shift));
          if (values.some(value => !value)) { unsupported(command); break; }
          out.push({ flashSprite: { target: values[0], color: values.slice(1, 4), power: values[4], duration: (p[5] || 0) / 10, wait: p[6] !== 0 } });
          break;
        }
        const target = targetFor(p[0] || 0);
        out.push({ flashSprite: { target, color: [p[1] || 0, p[2] || 0, p[3] || 0], power: p[4] || 0, duration: (p[5] || 0) / 10, wait: p[6] !== 0 } });
        break;
      }
      case CODE.fadeoutBgm: out.push({ fadeoutBgm: { duration: (p[0] || 0) / 1000 } }); break; // 2k3 stores milliseconds
      case CODE.memorizeBgm: out.push({ saveBgm: true }); break;
      case CODE.playMemorizedBgm: out.push({ resumeBgm: true }); break;
      case CODE.playMovie: out.push({ playMovie: { name: command.string } }); break; // .avi movies ship undecoded (partial)
      case CODE.changeTileset: out.push({ changeTileset: { id: p[0] } }); break;
      case CODE.changePbg:
        out.push({ changeParallax: { name: command.string, loopX: p[0] !== 0, loopY: p[1] !== 0, sx: p[2] !== 0 ? (p[3] || 0) : 0, sy: p[4] !== 0 ? (p[5] || 0) : 0 } });
        break;
      case CODE.encounterSteps: out.push({ systemFlag: { key: 'encounterSteps', value: p[0] || 0 } }); break; // stored only
      case CODE.openSaveMenu: out.push({ menu: 'save' }); break;
      case CODE.openMainMenu: out.push({ menu: 'menu' }); break;
      case CODE.changeSaveAccess: out.push({ systemFlag: { key: 'saveAccess', value: p[0] !== 0 } }); break;
      case CODE.changeMenuAccess: out.push({ systemFlag: { key: 'menuAccess', value: p[0] !== 0 } }); break;
      case CODE.changeTeleportAccess: out.push({ systemFlag: { key: 'teleportAccess', value: p[0] !== 0 } }); break;
      case 1006: // Force Flee (2003 battle events): [0 the party | 1 all enemies | 2 one enemy, enemy index, 0 = respect pincers/surround]
        out.push(p[0] === 0 ? { abortBattle: true } : { enemyFlee: { index: p[0] === 1 ? -1 : p[1] || 0 } });
        break;
      case 10500: // Simulated Attack: [scope (0 party | 1 actor | 2 actor in a variable), actor, atk, def, spi, variance, store flag, variable]
        out.push({ simulatedAttack: { scope: p[0] || 0, actor: p[1] || 0, atk: p[2] || 0, def: p[3] || 0, spi: p[4] || 0, variance: p[5] || 0, ...(p[6] ? { variable: String(p[7]) } : {}) } });
        break;
      case 11750: { // Tile Substitution: [0 lower | 1 upper layer, old chip, new chip]; chips are ids 5000+n (lower) and 10000+n (upper)
        const base = p[0] ? 10000 : 5000;
        const from = frameFor(base + (p[1] || 0)), to = frameFor(base + (p[2] || 0));
        if (!from) { unsupported(command); break; }
        out.push({ substituteTile: { layer: p[0] ? 1 : 0, from, to } });
        break;
      }
      case 3002: case 3003: { // Maniac Save / Load: [slot mode (0 direct | 1 variable), slot, result flag (save only), result variable]
        const slot = p[0] === 0 ? { slot: p[1] || 0 } : p[0] === 1 ? { slotVar: String(p[1]) } : null;
        if (!slot) { unsupported(command); break; }
        out.push(command.code === 3002 ? { saveSlot: { ...slot, ...(p[2] ? { resultVar: String(p[3]) } : {}) } } : { loadSlot: slot });
        break;
      }
      case 2057: { // EasyRPG Destroy Map Event: [id mode (0 direct | 1 variable), id]; 0 or 10005 is this event
        if (![0, 1].includes(p[0])) { unsupported(command); break; }
        const id = p[1] || 0;
        if (p[0] === 0 && (id === 0 || id === 10005) && context.eventId == null) { out.push({ eraseEvent: true }); break; }
        out.push({ destroyMapEvent: p[0] === 1 ? { idVar: String(id) } : { id: id === 0 || id === 10005 ? context.eventId : id } });
        break;
      }
      case 2056: { // EasyRPG Clone Map Event: [map mode, map (0 = this one), event mode, event, x mode, x, y mode, y, new id mode, new id, name mode, name]
        const operand = (mode, value) => mode === 0 ? { value: value || 0 } : mode === 1 ? { variable: String(value) } : null;
        const [map, source, x, y, target] = [operand(p[0], p[1]), operand(p[2], p[3]), operand(p[4], p[5]), operand(p[6], p[7]), operand(p[8], p[9])];
        if (!map || !source || !x || !y || !target) { unsupported(command); break; }
        out.push({ cloneMapEvent: { map, source, x, y, target, name: p[10] === 0 ? command.string : '' } });
        break;
      }
      case 2003: { // EasyRPG Pathfinder: [event mode, event, x mode, x, y mode, y, search limit mode, limit, length limit mode, length, flags (1 wait, 2 diagonals, 8 skip while moving), ignore mode (0 = ids inline), ignore count, ids...]
        const operand = (mode, value) => mode === 0 ? { value: value || 0 } : mode === 1 ? { variable: String(value) } : null;
        const [event, x, y] = [operand(p[0], p[1]), operand(p[2], p[3]), operand(p[4], p[5])];
        if (!event || !x || !y || p[6] !== 0 || p[8] !== 0 || p[11] !== 0) { unsupported(command); break; } // search/length limits and the ignore list must be constants
        const ignore = p.slice(13, 13 + (p[12] || 0));
        out.push({ pathfind: { event, x, y, searchMax: p[7] || 0, lengthMax: p[9] || 0, wait: (p[10] & 1) !== 0, diagonal: (p[10] & 2) !== 0, skipWhileMoving: (p[10] & 8) !== 0, ignore } });
        break;
      }
      case 3009: { // Maniac Control Battle: [hook (0 ATB increment, 1 damage pop, 2 targeting, 3 state added, 4 stat change), common event mode, common event, first variable]
        // Only hook 3 (a state is added) is run by this player; it writes (is an enemy, index, state id) into three variables from the first one and runs the common event.
        if (![0, 1].includes(p[1]) || p[0] < 0 || p[0] > 4 || !(p[3] > 0)) { unsupported(command); break; }
        out.push({ controlBattleHook: { hook: ['atbIncrement', 'damagePop', 'targeting', 'setState', 'statChange'][p[0]], ...(p[1] === 0 ? { commonEvent: p[2] || 0 } : { commonEventVar: String(p[2]) }), variable: p[3] } });
        break;
      }
      case 3029: { // Maniac Control Text Processing (TPC): flags are 1=\\E, 2=window showing, 4=window closing, 8=character blit
        // CSA's bundled Maniacs database emits [0, flag] for each watched event and a seven-field callback config.
        if (!p.length) { out.push({ controlMessageHook: { reset: true } }); break; }
        if (p[0] === 0 && [1, 2, 4, 8].includes(p[1])) { out.push({ controlMessageHook: { flag: p[1], enabled: true } }); break; }
        if (p[0] === 1 && p.length >= 7) {
          out.push({ controlMessageHook: { flag: p[1] || 0, commonEvent: p[2] || 0, systemVariable: p[3] || 0, systemString: p[4] || 0, userVariable: p[5] || 0, userString: p[6] || 0 } });
          break;
        }
        unsupported(command); break;
      }
      case 3032: { // Maniac Zoom (EasyRPG pull request 3499, not merged): p[0] packs the modes (4 bits each, 0 constant | 1 variable) of centre x, centre y, rate %, duration (frames) and layer, whose values are p[1..5]; p[6] waits for the zoom
        if (p.length < 7) { unsupported(command); break; }
        const operand = index => { const mode = (p[0] >> (4 * index)) & 15; return mode === 0 ? { value: p[1 + index] || 0 } : mode === 1 ? { variable: String(p[1 + index]) } : null; };
        const [x, y, rate, duration, layer] = [0, 1, 2, 3, 4].map(operand);
        if (!x || !y || !rate || !duration || !layer) { unsupported(command); break; }
        out.push({ maniacZoom: { x, y, rate, duration, layer, wait: p[6] !== 0 } });
        break;
      }
      case 3010: { // Maniac Control ATB Gauge: [target (0 actor id, 1 party member, 2 whole party, 3 enemy, 4 whole troop), reference mode, reference, operation (0 set, 1 add, 2 subtract), operand kind (0 value, 1 percent of the full gauge), value mode, value]
        const [target, referenceMode, reference, operation, kind, valueMode, value] = p;
        if (!(target >= 0 && target <= 4) || ![0, 1].includes(referenceMode) || ![0, 1, 2].includes(operation) || ![0, 1].includes(kind) || ![0, 1].includes(valueMode)) { unsupported(command); break; }
        out.push({ controlAtbGauge: { target, ref: referenceMode === 0 ? { value: reference || 0 } : { variable: String(reference) }, operation: ['set', 'add', 'subtract'][operation], percent: kind === 1, amount: valueMode === 0 ? { value: value || 0 } : { variable: String(value) } } });
        break;
      }
      case 3011: { // Maniac Change Battle Command Ex: [row command disabled, party command bits]
        // Bits 0-2 remove Fight/Auto/Escape; bits 3-4 add Win/Lose. EasyRPG keeps
        // the first four when all five options are enabled.
        const flags = Number(p[1] || 0);
        if (![0, 1].includes(Number(p[0])) || !Number.isInteger(flags) || flags < 0 || flags > 31) { unsupported(command); break; }
        out.push({ battleOptions: { rowCommand: Number(p[0]) === 0, commands: {
          fight: (flags & 1) === 0, auto: (flags & 2) === 0, escape: (flags & 4) === 0,
          win: (flags & 8) !== 0, lose: (flags & 16) !== 0
        } } });
        break;
      }
      case 3010: { // Maniac Control ATB Gauge: target type/mode/value, operation, gauge value type/mode/value
        const [targetType, targetMode, target, operation, valueType, valueMode, value] = p;
        if (![0, 1, 2, 3, 4].includes(targetType) || ![0, 1, 2].includes(targetMode)
          || ![0, 1, 2].includes(operation) || ![0, 1].includes(valueType) || ![0, 1, 2].includes(valueMode)) { unsupported(command); break; }
        const operand = (mode, number) => mode === 0 ? { value: Number(number || 0) } : mode === 1 ? { variable: String(number || 0) } : { variableNumber: String(number || 0) };
        out.push({ atbGauge: { targetType, target: operand(targetMode, target), operation, valueType, value: operand(valueMode, value) } });
        break;
      }
      case 3012: { // Maniac Get Battle Info (EasyRPG CommandManiacGetBattleInfo): [target (0 actor id, 1 party member, 2 whole party, 3 enemy, 4 whole troop), info, reference mode, reference, variable]
        // info for one battler: 0 stat modifiers (4 variables), 1 states (count then one per state), 3 others (x, y, can act, defending, charging, appeared); 2 (elements) is not read.
        // info for a group: 0 how many, 1 how many alive, 2 how many can act.
        const [target, info, referenceMode, reference, variable] = p;
        const group = target === 2 || target === 4;
        if (!(target >= 0 && target <= 4) || ![0, 1].includes(referenceMode) || !(variable > 0) || (group ? ![0, 1, 2].includes(info) : ![0, 1, 3].includes(info))) { unsupported(command); break; }
        out.push({ getBattleInfo: { target, info, ref: referenceMode === 0 ? { value: reference || 0 } : { variable: String(reference) }, variable: String(variable) } });
        break;
      }
      case 3025: { // Maniac Edit Picture: writes one ARGB pixel per variable into a picture. Constant operands only
        // p[1] picture, p[2] x, p[3] y, p[4] width, p[5] height, p[6] first variable, p[7] flags (1 = opaque replace, 2 = draw over without clearing first)
        if ((p[0] & 0x3f) !== 0 || !(p[1] > 0) || !(p[4] > 0 && p[5] > 0) || p[4] * p[5] > 262144) { unsupported(command); break; }
        out.push({ editPicture: { id: p[1], x: p[2] || 0, y: p[3] || 0, width: p[4], height: p[5], firstVariable: p[6] || 0, opaque: (p[7] & 1) !== 0, over: (p[7] & 2) !== 0 } });
        break;
      }
      case 3028: { // Maniac Edit Picture (Tile): 12 parameters, confirmed against CSA's TPC command database
        // [value modes, picture id, x, y, width, height, tile/variable head, tile mode/flags, layer, wipe, tileset id, pattern]
        if (p[0] !== 0 || !(p[1] > 0) || !(p[4] > 0 && p[5] > 0) || ![0, 1, 2].includes(p[7]) || p[8] > 1) { unsupported(command); break; }
        out.push({ drawTilePicture: { id: p[1], x: p[2] || 0, y: p[3] || 0, width: p[4], height: p[5], tile: p[6] || 0,
          tileMode: (p[7] & 1) ? 'range' : 'single', layer: p[8], wipe: (p[9] & 1) !== 0,
          disableAutoTile: (p[7] & 2) !== 0, tilesetId: p[10] || 0, pattern: p[11] ?? -1 } });
        break;
      }
      case 3007: { // Maniac Show String Picture (EasyRPG CommandManiacShowStringPicture): text drawn as a picture. Constant operands only
        // (p[0] low bits 0-5 clear); p[1] id, p[2] x, p[3] y, p[4] magnify %, p[5] transparency %, p[18] width, p[19] height, p[20] font size,
        // p[13] flags (bit 12 set = no frame, bit 14 set = no shadow, bit 15 = bold), p[22] the string index when the text is a reference.
        // command.string carries the text, the window skin name and the font name between control characters 1, 2 and 3 as delimiters (the first one picks literal | t[n] | t[v[n]]).
        if ((p[0] & 0x3f) !== 0 || !(p[1] > 0)) { unsupported(command); break; }
        const delimiters = [...command.string].filter(ch => ch === '\x01' || ch === '\x02' || ch === '\x03');
        const pieces = command.string.split(/[\x01\x02\x03]/);
        if (pieces.length < 4 || !delimiters.length) { unsupported(command); break; }
        const textMode = delimiters[0].charCodeAt(0) - 1; // 0 literal, 1 t[n], 2 t[v[n]]
        const text = textMode === 0 || p.length < 23 ? { literal: pieces[1] } : textMode === 1 ? { ref: p[22] } : { refVar: String(p[22]) };
        out.push({ showStringPicture: { id: p[1], x: p[2] || 0, y: p[3] || 0, magnify: p[4] || 100, transparency: p[5] || 0, width: p[18] || 0, height: p[19] || 0, fontSize: p[20] || 0, origin: (p[0] >> 24) & 15, frame: ((p[13] >> 12) & 1) === 0, shadow: ((p[13] >> 14) & 1) === 0, bold: ((p[13] >> 15) & 1) !== 0, text } });
        break;
      }
      case 3020: { // Maniac Control Strings (EasyRPG CommandManiacControlStrings): assign or append text to t[n], read a string into a variable or its length
        // p[0] bits 0-3 target mode (0 t[x], 2 t[v[x]]; ranges are not read), bits 4-19 the modes of the arguments; p[1] target; p[3] operation byte, function byte, flags byte; p[4..6] arguments
        const targetMode = p[0] & 15;
        if (![0, 2].includes(targetMode)) { unsupported(command); break; }
        const target = targetMode === 0 ? { id: p[1] } : { idVar: String(p[1]) };
        const mode = i => (p[0] >> (4 + 4 * i)) & 15;
        const [op, fn, flags] = [p[3] & 255, (p[3] >> 8) & 255, (p[3] >> 16) & 255];
        const hex = ((flags >> 1) & 1) !== 0, extract = ((flags >> 2) & 1) !== 0;
        const integer = (index) => ({ 0: { value: p[4 + index] }, 1: { variable: String(p[4 + index]) }, 2: { variableVariable: String(p[4 + index]) } })[mode(index)] || null;
        const stringPart = (index, text) => ({ 0: { text }, 1: { ref: p[4 + index] }, 2: { refVar: String(p[4 + index]) } })[mode(index)] || null;
        if (extract) { unsupported(command); break; }
        if (op === 2 || op === 3) { out.push({ controlString: { target, op: op === 2 ? 'toNum' : 'length', variable: String(p[4]), hex } }); break; }
        if (op !== 0 && op !== 1) { unsupported(command); break; }
        const assign = op === 0 ? 'asg' : 'cat';
        let parts = null, pad = null;
        if (fn === 0) { const part = stringPart(0, command.string), size = integer(1); if (part && size) { parts = [part]; pad = { size, char: ' ' }; } }
        else if (fn === 1) { const value = integer(0), size = integer(1); if (value && size) { parts = [{ number: value }]; pad = { size, char: '0' }; } }
        else if (fn === 2) { const value = integer(0), size = integer(1); if (value && size) { parts = [{ switchState: value }]; pad = { size, char: ' ' }; } }
        else if (fn === 6) { // three pieces: text pieces are consecutive slices of the command text, `length` characters each
          let at = 0; const chars = [...command.string];
          parts = [0, 1, 2].map(i => {
            if (mode(i) !== 0) return stringPart(i, '');
            const slice = chars.slice(at, at + Math.max(0, p[4 + i])).join(''); at += Math.max(0, p[4 + i]);
            return { text: slice };
          });
          if (parts.some(part => !part)) parts = null;
        }
        if (!parts) { unsupported(command); break; }
        out.push({ controlString: { target, op: assign, parts, ...(pad ? { pad } : {}) } });
        break;
      }
      case 3015: { // Maniac Rewrite Map: four-bit operand modes for tile, x, y, width, height; range tiles read from variables
        const operand = (shift, value) => {
          const mode = (p[0] >> shift) & 15;
          if (mode === 0) return { value: Number(value) || 0 };
          if (mode === 1) return { variable: String(value) };
          if (mode === 2) return { variableVariable: String(value) };
          return null;
        };
        const tile = operand(0, p[3]), x = operand(4, p[4]), y = operand(8, p[5]);
        const width = operand(12, p[6]), height = operand(16, p[7]);
        if (!tile || !x || !y || !width || !height || p[1] > 1) { unsupported(command); break; }
        if (p[1] === 0 && !Number.isFinite(tile.value) && tile.variable === undefined && tile.variableVariable === undefined) { unsupported(command); break; }
        // In range mode p[3] is the first variable number (which may itself
        // be indirect); each cell reads the next variable, regardless of its value mode.
        const upper = p[2] !== 0;
        const indexToChipId = raw => {
          const index = Math.max(0, Math.min(305, Math.trunc(Number(raw) || 0)));
          const atlasIndex = upper ? (index + 162 >= 306 ? 162 : index + 162) : Math.min(index, 161);
          return atlasIndex < 2 ? atlasIndex * 1000 : atlasIndex < 3 ? 2000 : atlasIndex < 6 ? 3000 + (atlasIndex - 3) * 50 : atlasIndex < 18 ? 4000 + (atlasIndex - 6) * 50 : atlasIndex < 162 ? 5000 + (atlasIndex - 18) : 10000 + (atlasIndex - 162);
        };
        const frame = tile.value !== undefined ? frameFor(indexToChipId(tile.value)) : undefined;
        out.push({ rewriteMap: { layer: upper ? 1 : 0, tileMode: p[1] === 0 ? 'single' : 'range', tile, x, y, width, height, ...(frame === undefined ? {} : { frame }), disableAutoTile: p[8] !== 0 } });
        break;
      }
      case 3018: // Maniac Set Game Option: [mode, option (0 run when inactive, 1 fps/test play/fast text, 2 picture limit, 3 frame skip, 4 mouse advances messages, 5-7 battle UI and face size), value, ...];
        // EasyRPG itself only applies host settings (focus, frame rate, frame skip) and a mouse flag, and leaves 5-7 unimplemented, so the option is kept
        // in the system state for a save to round-trip and nothing reads it yet.
        out.push({ systemFlag: { key: `maniacOption:${p[1] || 0}`, value: [p[0] || 0, p[2] || 0, p[3] || 0] } });
        break;
      case 3014: { // Maniac Key Input Proc Ex: [operation, first variable, key mode, key]; only operation 2 (one key by Windows virtual-key code) is read
        if (p[0] !== 2 || ![0, 1].includes(p[2]) || !(p[1] > 0)) { unsupported(command); break; }
        out.push({ keyState: { variable: String(p[1]), ...(p[2] === 0 ? { key: p[3] || 0 } : { keyVar: String(p[3]) }) } });
        break;
      }
      case 3001: { // Maniac Get Save Info: [slot mode (0 direct | 1 variable), slot, date var, time var, level var, hp var, ...]; the face pictures of the save are not shown
        if (![0, 1].includes(p[0]) || ![2, 3, 4, 5].every(i => p[i] > 0)) { unsupported(command); break; }
        out.push({ getSaveInfo: { ...(p[0] === 0 ? { slot: p[1] || 0 } : { slotVar: String(p[1]) }), vars: [2, 3, 4, 5].map(i => String(p[i])) } });
        break;
      }
      case 2051: { // EasyRPG Wait For Single Movement: [id mode, id, failure limit mode, limit, result mode, result variable]; waits for that character's move route to end
        if (![0, 1].includes(p[0]) || p[4] > 1) { unsupported(command); break; }
        const id = p[1] || 0;
        const target = p[0] === 1 ? { targetVar: String(id) } : { target: id === 0 || id === 10001 ? 'player' : id === 10005 ? (context.eventId != null ? `event:${context.eventId}` : 'self') : id >= 10002 && id <= 10004 ? null : `event:${id}` };
        if (target.target === null) { unsupported(command); break; }
        out.push({ waitForMovement: { ...target, ...(p[4] === 0 && p[5] > 0 ? { resultVar: String(p[5]) } : {}) } });
        break;
      }
      case 2052: { // EasyRPG Animate Variable: easing pair, then target/start/end/duration/pause mode-value pairs.
        // Modes 0 and 1 mean literal and variable respectively. EasyRPG's command
        // accepts the easing names documented by its 2052 command, including bezier().
        const operand = (mode, value) => mode === 0 ? { value: Number(value) || 0 } : mode === 1 ? { variable: String(value) } : null;
        const target = operand(p[0], p[1]);
        const start = operand(p[2], p[3]);
        const end = operand(p[4], p[5]);
        const duration = operand(p[6], p[7]);
        const pause = operand(p[8], p[9]);
        const easings = command.string.split('/');
        const validEase = value => /^(linear|ease(?:In|Out|InOut)?|(?:quad|cubic|quart|quint|sine|expo|circ|back|elastic|bounce)(?:In|Out|InOut))$/i.test(value) || /^bezier\(-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\)$/i.test(value);
        if (!target || !start || !end || !duration || !pause || easings.length > 2 || !easings.every(validEase)) { unsupported(command); break; }
        out.push({ animateVariable: { target, start, end, duration, pause, easingStart: easings[0], easingEnd: easings[1] || easings[0] } });
        break;
      }
      case 2002: { // EasyRPG Trigger Event At: [x mode (0 direct | 1 variable), x, y mode, y, flags (bit 0: the event turns toward the player)]
        if (![0, 1].includes(p[0]) || ![0, 1].includes(p[2])) { unsupported(command); break; }
        out.push({ triggerEventAt: { ...(p[0] === 0 ? { x: p[1] || 0 } : { xVar: String(p[1]) }), ...(p[2] === 0 ? { y: p[3] || 0 } : { yVar: String(p[3]) }) } });
        break;
      }
      case 3019: { // Maniac Call Command: runs one command given as data. Inline constants only: [mode (low nibble 0 = constant code, mode nibble 3 = values inline), code, value modes, count, string mode, values...]
        const inline = ((p[0] >> 4) & 15) === 3 && (p[0] & 15) === 0 && p[2] === 0 && Number(p[4] || 0) === 0 && p[3] >= 0 && p[3] <= 200;
        const BLOCKS = new Set([10140, 20140, 20141, 12010, 22010, 22011, 12210, 22210, 12220]); // a command that opens or closes a block needs its body
        const code = p[1] || 0;
        if (!inline || !code || BLOCKS.has(code) || code === 3019) { unsupported(command); break; }
        out.push(...convertCommandList([{ code, indent: command.indent, string: command.string, parameters: p.slice(5, 5 + p[3]) }], context));
        break;
      }
      case 3021: { // Maniac Get Game Info: [mode, info type, first variable, ...]; only the map size (0: width, height into the variable and the next) and the tileset id (5) are read
        const info = { 0: 'mapSize', 5: 'tileset' }[p[1]];
        if (!info || !(p[2] > 0)) { unsupported(command); break; }
        out.push({ getGameInfo: { info, variable: String(p[2]) } });
        break;
      }
      case 3008: { // Maniac Get Picture Info: [mode (bit 0: picture id is a variable), info (0 position, 1 position and size, 2 target of a running move, 3 pixels), origin (0 centre, 1 top-left, 2 edges), picture, x var, y var, width var, height var]; pixel data is not read
        if (p[1] > 2 || (p[0] & ~1) !== 0 || p[2] > 2) { unsupported(command); break; }
        out.push({ getPictureInfo: { ...((p[0] & 1) ? { pictureVar: String(p[3]) } : { picture: p[3] || 0 }), info: p[1], origin: p[2], vars: [4, 5, 6, 7].map(i => String(p[i])) } });
        break;
      }
      case 3017: { // Maniac Change Picture Id: [0 move | 1 swap | 2 slide, packed modes (all 0 = constants), first id, size, target id or distance, ignore errors]
        if (p[0] > 2 || p[1] !== 0) { unsupported(command); break; } // a variable or indirect operand is not read here
        out.push({ changePictureId: { op: ['move', 'swap', 'slide'][p[0]], from: p[2] || 0, size: p[3] || 0, arg: p[4] || 0 } });
        break;
      }
      case 3004: break; // Maniac End Load Process: a no-op in EasyRPG's interpreter too (the marker has no effect of its own)
      case 3005: // Maniac Get Mouse Position: [x variable, y variable]; the browser pointer's position in game pixels
        out.push({ mousePosition: { xVar: String(p[0]), yVar: String(p[1]) } });
        break;
      case 3013: { // Maniac Control Variable Array: [operation, mode bitfield, first, length, other first]; only direct (mode 0) element-wise forms
        const operations = { 0: 'set', 6: 'add', 7: 'subtract', 8: 'multiply', 9: 'divide', 10: 'modulo' };
        const [operation, mode, first, length, other] = p;
        const length_ = Math.min(length || 0, 200);
        if (mode !== 0 || !operations[operation] || first < 1 || length_ <= 0) { unsupported(command); break; }
        // A copy is a memmove (EasyRPG's SetArray): forward when the destination starts below the source, backward otherwise.
        const indices = Array.from({ length: length_ }, (_, i) => i);
        for (const i of operation === 0 && other >= first ? indices.reverse() : indices) {
          // Copy: the array at `other` receives the one at `first`; the arithmetic forms update `first` from `other`.
          const [target, source] = operation === 0 ? [other + i, first + i] : [first + i, other + i];
          out.push({ modifyVariable: { target: String(target), operation: operations[operation], operand: { variable: String(source) } } });
        }
        break;
      }
      case 11810: // Add/Remove Teleport Target: [0 add | 1 remove, map, x, y, switch flag, switch id]; stored for the player's teleport spell.
        out.push({ systemFlag: { key: `teleportTarget:${p[1] || 0}`, value: p[0] === 0 ? { map: p[1] || 0, x: p[2] || 0, y: p[3] || 0, ...(p[4] ? { switchId: p[5] || 0 } : {}) } : null } });
        break;
      case 11830: // Set Escape Target: [map, x, y, switch flag, switch id]; stored for the escape spell.
        out.push({ systemFlag: { key: 'escapeTarget', value: { map: p[0] || 0, x: p[1] || 0, y: p[2] || 0, ...(p[3] ? { switchId: p[4] || 0 } : {}) } } });
        break;
      case 5004: case 5005: break; // Toggle Fullscreen / Open Video Options: the browser owns the window, nothing to do
      case CODE.changeEscapeAccess: out.push({ systemFlag: { key: 'escapeAccess', value: p[0] !== 0 } }); break;
      case CODE.changeMonsterHp: // index, lose, operandType, operand, lethal
        out.push({ changeEnemyHp: { index: p[0], amount: p[2] === 0 ? (p[3] || 0) : { variable: String(p[3]) }, sign: p[1] > 0 ? -1 : 1, allowDeath: p[4] > 0 } });
        break;
      case CODE.changeMonsterMp:
        out.push({ changeEnemyMp: { index: p[0], amount: p[2] === 0 ? (p[3] || 0) : { variable: String(p[3]) }, sign: p[1] > 0 ? -1 : 1 } });
        break;
      case CODE.changeMonsterCondition:
        out.push({ changeEnemyState: { index: p[0], add: p[1] === 0, state: p[2] } });
        break;
      case CODE.showHiddenMonster: out.push({ enemyAppear: { index: p[0] } }); break;
      case CODE.changeBattleBg: out.push({ systemFlag: { key: 'battleback', value: { first: command.string } } }); break;
      case CODE.terminateBattle: out.push({ abortBattle: true }); break;
      case CODE.battleAnimationB: // p[0] animation, p[1] troop index (-1 all enemies), p[2] wait (battles draw without waiting), p[3] allies in 2k3
        if (p[3]) { unsupported(command); break; } // actor animations have no battle-stage target
        out.push({ enemyAnimation: { index: p[1] ?? -1, animation: p[0] || 0 } });
        break;
      case CODE.battleBranch: { // Conditional Branch (battle): switch/variable map to the native if; can-act and battle-flow forms have no vocabulary
        const ops = ['eq', 'gte', 'lte', 'gt', 'lt', 'neq'];
        const condition = p[0] === 0 ? { switch: String(p[1]), equals: p[2] === 0 }
          : p[0] === 1 ? { variable: String(p[1]), operator: ops[p[4]] || 'eq', ...(p[2] === 1 ? { compareVariable: String(p[3]) } : { value: p[3] || 0 }) }
          : { unsupported: { code: 13310, kind: 2003 } };
        const thenBlock = collectBlock(list, i + 1, command.indent);
        let elseCommands = [];
        let next = thenBlock.next;
        if (list[next]?.code === CODE.battleElse && list[next].indent === command.indent) {
          const elseBlock = collectBlock(list, next + 1, command.indent);
          elseCommands = elseBlock.commands; next = elseBlock.next;
        }
        if (list[next]?.code === CODE.battleEnd) next++;
        out.push({ if: condition, then: convertCommandList(thenBlock.commands, context), else: convertCommandList(elseCommands, context) });
        i = next; continue;
      }
      case CODE.battleElse: case CODE.battleEnd: break; // absorbed by the 13310 conversion above
      case CODE.changeClass: {
        if (p[0] !== 0 && p[0] !== 1 && p[0] !== 2) { unsupported(command); break; } // who (0 party, 1 actor p[1], 2 actor named by variable p[1])
        if (p[0] !== 1) { out.push({ changeClass: { ...(p[0] === 0 ? { party: true } : { actorVariable: String(p[1]) }), classId: p[2] || 0, keepExp: p[5] === 0 } }); break; }
        out.push({ changeClass: { actor: p[1], classId: p[2] || 0, keepExp: p[5] === 0 } });
        break;
      }
      case 11610: {
        // Key Input Processing: p[0] variable, p[1] wait for a key, p[3] decision, p[4] cancel; the rest depends on the
        // version that wrote the command (EasyRPG CommandKeyInputProc): 10 parameters (2000 1.50+, or imported) give
        // shift at 5 and the arrows at 6-9; 11 or more (2003 1.05+) give numbers 5, operators 6, time variable 7, timed 8,
        // shift 9 and the arrows at 10-13; shorter commands have one flag at 2 for all four arrows.
        const keys = { decision: p[3] > 0, cancel: p[4] > 0, down: false, left: false, right: false, up: false, shift: false, numbers: false, operators: false };
        if (p.length === 10) Object.assign(keys, { shift: p[5] > 0, down: p[6] > 0, left: p[7] > 0, right: p[8] > 0, up: p[9] > 0 });
        else {
          if (p.length < 10 && p[2] > 0) Object.assign(keys, { down: true, left: true, right: true, up: true });
          Object.assign(keys, { numbers: p[5] > 0, operators: p[6] > 0 });
          if (p.length > 10) Object.assign(keys, { shift: p[9] > 0, down: p[10] > 0, left: p[11] > 0, right: p[12] > 0, up: p[13] > 0 });
        }
        const timed = p.length !== 10 && p[8] > 0;
        out.push({ keyInput: { variable: String(p[0]), wait: p[1] !== 0, keys, ...(timed ? { timeVariable: String(p[7]) } : {}) } });
        break;
      }
      case CODE.playerVisibility: out.push({ setTransparent: p[0] === 0 }); break;   // Hero visibility: 0 hides, 1 shows
      case 11350: out.push({ haltMovement: true }); break; // Halt All Movement: every running route stops
      case 11340: break; // Proceed with Movement after anything but a route: nothing is running that a wait could cover
      case CODE.comment: case 22410: break; // 22410 continues a comment over several lines
      default: unsupported(command);
    }
    i++;
  }
  return out;
}

// Commands belonging to a block opened at `indent` (deeper indent), from index.
function collectBlock(list, start, indent) {
  const commands = [];
  let i = start;
  while (i < list.length && list[i].indent > indent) { commands.push(list[i]); i++; }
  return { commands, next: i };
}

// Top-level labels (12110) split a page into passages the player's story driver
// follows: it runs them in order and { goto } (12120) jumps between them, like
// MV's label handling. Labels nested inside blocks stay put; a goto that targets
// one warns loudly at run time (no passage holds it).
function convertPageStory(raw, context) {
  context.rawList = raw; // jump targets resolve against the whole list (EasyRPG searches the frame)
  if (!raw.some(command => command.code === CODE.label && command.indent === 0)) {
    return { commands: convertCommandList(raw, context) };
  }
  const passages = { main: [] };
  const order = ['main'];
  let current = 'main';
  for (const command of raw) {
    if (command.code === CODE.label && command.indent === 0) {
      const name = String(command.parameters[0] ?? `label${order.length}`);
      if (passages[name]) console.warn(`MWGP convert: duplicate label "${name}" (map ${context.mapId ?? '?'}); later passage wins`);
      else { passages[name] = []; order.push(name); }
      current = name;
      continue;
    }
    (passages[current] ||= []).push(command);
  }
  return {
    commands: [],
    story: {
      passages: Object.fromEntries(Object.entries(passages).map(([name, list]) => [name, convertCommandList(list, context)])),
      order,
      start: 'main',
    },
  };
}

// Conditional branch (12010), RM2000/2003 layout (verified against EasyRPG's
// CommandConditionalBranch): 0 switch, 1 variable, 2 timer, 3 gold, 4 item,
// 5 actor sub-conditions, 6 character facing. Returns { condition, negate }:
// negated forms (a "not having" item check) swap the branch bodies, which the
// vocabulary cannot express any other way.
function convertCondition(p, command, context) {
  switch (p[0]) {
    case 0: return { condition: { switch: String(p[1]), equals: p[2] === 0 } };
    case 1: {
      const ops = ['eq', 'gte', 'lte', 'gt', 'lt', 'neq'];
      return { condition: { variable: String(p[1]), operator: ops[p[4]] || 'eq', ...(p[2] === 1 ? { compareVariable: String(p[3]) } : { value: p[3] || 0 }) } };
    }
    case 2: return { condition: { timer: { seconds: p[1] || 0, atLeast: p[2] === 0 } } };
    case 10: return { condition: { timer: { seconds: p[1] || 0, atLeast: p[2] === 0, id: 1 } } }; // 2003: Timer2 branch
    case 3: return { condition: { gold: { operator: p[2] === 0 ? 'gte' : 'lte', value: p[1] || 0 } } };
    case 4: return { condition: { item: p[1] || 0 }, negate: p[2] !== 0 };
    case 5: {
      // Actor: p[1] actor id, p[2] sub (0 in party, 1 name, 2 level, 3 hp,
      // 4 skill learned, 5 equipped, 6 state), p[3] value, string = name.
      switch (p[2]) {
        case 0: return { condition: { partyMember: p[1] || 0 } };
        case 1: return { condition: { actorName: { actor: p[1] || 0, name: command.string } } };
        case 2: return { condition: { actorStat: { actor: p[1] || 0, stat: 'level', min: p[3] || 0 } } };   // level at least p[3]
        case 3: return { condition: { actorStat: { actor: p[1] || 0, stat: 'hp', min: p[3] || 0 } } };      // HP at least p[3]
        case 4: return { condition: { actorSkill: { actor: p[1] || 0, skill: p[3] || 0 } } };
        case 5: { // equipped: weapons and armors share the item id space, the player checks the matching slot kind
          const kind = unifiedKind(p[3] || 0);
          return kind === 1 ? { condition: { actorWeapon: { actor: p[1] || 0, weapon: p[3] } } } : kind === 2 ? { condition: { actorArmor: { actor: p[1] || 0, armor: p[3] } } } : null;
        }
        case 6: return { condition: { actorState: { actor: p[1] || 0, state: p[3] || 0 } } };
        default: return null; // level/hp comparisons and "is equipped" have no MWGP condition
      }
    }
    case 6: {
      // Facing: 10001 hero, 10005 (or 0 in RM2000 files) this event; other
      // events have no per-id facing condition in the vocabulary. LCF directions
      // run 0 up, 1 right, 2 down, 3 left (EasyRPG's Direction enum).
      const facing = LCF_DIRECTIONS[p[2]];
      if (!facing) return null;
      if (p[1] === 10001) return { condition: { facing } };
      if (p[1] === 10005 || p[1] === 0) return { condition: { eventFacing: facing } };
      return null;
    }
    case 7: return { condition: { vehicle: ['boat', 'ship', 'airship'][p[1]] } };
    default: return null;
  }
}

// A page's autonomous movement (chunks 0x1F type, 0x20 frequency, 0x24 animation type, 0x25 speed, 0x29 route; the values
// were checked against the two installed games, the rules against EasyRPG Player). LCF move types: 0 fixed, 1 random,
// 2 vertical, 3 horizontal, 4 toward the hero, 5 away, 6 custom; they become the player's types (1 random, 2 approach,
// 3 custom, 4 vertical, 5 horizontal, 6 flee). Animation types: 0 walking, 1 continuous, 2 fixed, 3 fixed continuous,
// 4 fixed graphic (no animation), 5 spinning.
const MOVEMENT_TYPES = [0, 1, 4, 5, 2, 6, 3];
function convertPageMovement(chunks, eventId) {
  const type = MOVEMENT_TYPES[int(chunks, 0x1f)] ?? 0;
  const animation = int(chunks, 0x24);
  if (!type && !animation) return null;
  const route = type === 3 ? decodePageRoute(findChunk(chunks, 0x29), eventId) : null;
  return {
    rules: 'rm2k', type, speed: int(chunks, 0x25, 3), frequency: int(chunks, 0x20, 2),
    walkAnime: animation !== 4 && animation !== 5, stepAnime: animation === 1 || animation === 3,
    directionFix: animation === 2 || animation === 3 || animation === 4, ...(animation === 5 ? { spin: true } : {}),
    ...(route ? { route } : {}),
  };
}

// The route chunk: 0x0C holds the command stream as BER integers (codes 32-35 carry parameters), 0x15 repeat, 0x16 skippable.
function decodePageRoute(chunk, eventId) {
  if (!chunk) return null;
  const parts = subChunks(chunk);
  const stream = findChunk(parts, 0x0c)?.data;
  if (!stream) return null;
  const steps = [];
  let cursor = 0;
  const readInt = () => { const next = readBer(stream, cursor); cursor = next.next; return next.value; };
  const skipString = () => { const length = readInt(); cursor += length; };
  while (cursor < stream.length) {
    const code = readInt();
    const step = ROUTE_STEP[code] || ROUTE_MOVE[code];
    if (step) steps.push(step);
    else if (ROUTE_TURN[code]) steps.push({ turn: ROUTE_TURN[code] });
    else if (code === 23) steps.push({ wait: 0.5 });
    else if (code === 32 || code === 33) readInt();
    else if (code === 34) { skipString(); readInt(); }
    else if (code === 35) { skipString(); readInt(); readInt(); readInt(); }
  }
  if (!steps.length) return null;
  return { target: `event:${eventId}`, steps, repeat: int(parts, 0x15, 1) !== 0, skippable: int(parts, 0x16) !== 0 };
}

// ---- main -------------------------------------------------------------------
const files = await readdir(source);
const database = parseDatabase(await readFile(join(source, 'RPG_RT.ldb')));
const tree = parseMapTree(await readFile(join(source, 'RPG_RT.lmt')));
for (const event of database.commonEvents) {
  const chunk = findChunk(event.chunks, 0x16);
  if (chunk) databaseMaps.commonEvents.set(event.id, chunk.data);
}

const systemChunks = database.system || [];
const titleName = str(systemChunks, 0x11);
const partyShorts = shorts(findChunk(systemChunks, 0x16));
const startParty = partyShorts.length ? partyShorts : [database.actors.find(a => a.id)?.id || 1];

// The database terrain table: record fields 0x02 damage, 0x05 boat, 0x06 ship, 0x07 airship pass, 0x09 airship land, 0x0B bush
// depth; flags the file leaves out take their defaults (boats and ships cannot enter, airships fly and land everywhere).
const terrainTable = new Map(database.terrains.map(record => [record.id, {
  damage: int(record.chunks, 0x02), boatPass: flag(record.chunks, 0x05), shipPass: flag(record.chunks, 0x06),
  airshipLand: int(record.chunks, 0x09, 1) !== 0, bushDepth: int(record.chunks, 0x0b),
}]));

// Tilesets with passage, converted to MWGP flags indexed by atlas frame.
const { chipsetFrameFor: frameFor } = await import('../src/player/chipset.js');
function convertTileset(record) {
  const lowerPassage = findChunk(record.chunks, 4)?.data || new Uint8Array(0);
  const upperPassage = findChunk(record.chunks, 5)?.data || new Uint8Array(0);
  const flags = [];
  const apply = (id, byte) => {
    const frame = frameFor(id);
    if (!frame) return;
    // RM2k passage byte: bits 0-3 passable directions, 0x10 star (above), 0x20 wall, 0x40 counter (upper layer; checked on
    // the installed games). MWGP flags: bits 0-3 blocked directions, 0x10 star, 0x80 counter.
    flags[frame] = ((~byte) & 0x0f) | (byte & 0x10) | (byte & 0x40 ? 0x80 : 0);
  };
  // Terrain of each lower chip (chunk 0x03, one u16 terrain id per chip; absent means terrain 1 everywhere) carries the
  // damage, bush depth and vehicle rules, written as the tile flags MV uses: 0x40 bush, 0x100 damage floor, and the bits
  // 0x200 / 0x400 / 0x800 for "boat / ship cannot enter, airship cannot land"; the terrain id itself sits in the bits from 12
  // up, where MV keeps its terrain tag (Store Terrain ID reads it as Get Location Info does).
  const terrainData = findChunk(record.chunks, 3)?.data;
  const terrainFlags = chip => {
    const id = !terrainData ? 1 : chip * 2 + 1 < terrainData.length ? terrainData[chip * 2] | (terrainData[chip * 2 + 1] << 8) : 1;
    const terrain = terrainTable.get(id);
    if (!terrain) return id << 12;
    return (id << 12) | (terrain.bushDepth > 0 ? 0x40 : 0) | (terrain.damage > 0 ? 0x100 : 0) | (terrain.boatPass ? 0 : 0x200) | (terrain.shipPass ? 0 : 0x400) | (terrain.airshipLand ? 0 : 0x800);
  };
  for (let i = 0; i < lowerPassage.length; i++) {
    const id = i < 3 ? i * 1000 : i < 6 ? 3000 + (i - 3) * 50 : i < 18 ? 4000 + (i - 6) * 50 : 5000 + (i - 18);
    // A passage byte covers its whole autotile block: apply to every variant.
    if (i < 3) for (let v = 0; v < 1000; v++) apply(id + v, lowerPassage[i]);
    else if (i < 18) for (let v = 0; v < 50; v++) apply(id + v, lowerPassage[i]);
    else apply(id, lowerPassage[i]);
    const extra = terrainFlags(i);
    if (extra) for (let v = 0; v < (i < 3 ? 1000 : i < 18 ? 50 : 1); v++) { const frame = frameFor(id + v); if (frame) flags[frame] = (flags[frame] || 0) | extra; }
  }
  for (let i = 0; i < upperPassage.length; i++) apply(10000 + i, upperPassage[i]);
  return {
    id: record.id, name: record.name,
    tilesetNames: [null, null, null, null, null, str(record.chunks, 2)],
    autotileNames: [], flags, priorities: [], terrainTags: [],
  };
}
const tilesets = database.tilesets.map(convertTileset);

// Database -> MV-shaped tables.
const paramTable = (chunks, id) => {
  const values = shorts(findChunk(chunks, id));
  const levels = Math.floor(values.length / 6);
  const params = Array.from({ length: 8 }, () => Array(levels + 1).fill(0));
  for (let level = 1; level <= levels; level++) {
    const row = values.slice((level - 1) * 6, level * 6);
    [params[0][level], params[1][level], params[2][level], params[3][level], params[4][level], params[6][level]] = row;
    params[5][level] = params[4][level]; params[7][level] = params[6][level];
  }
  return params;
};
const learnings = chunks => readArray(findChunk(chunks, 0x3f)?.data || new Uint8Array(0)).map(entry => ({ level: int(entry.chunks, 1, 1), skillId: int(entry.chunks, 2) }));
const expCurveFor = record => {
  const base = int(record.chunks, 0x29, 30), inflation = int(record.chunks, 0x2a, 30), correction = int(record.chunks, 0x2b, 0);
  return Array.from({ length: 100 }, (_, level) => Math.round(base * Math.pow(1 + inflation / 100, level) + correction * level));
};
const db = { system: { partyMembers: startParty, currencyUnit: 'G', terms: { basic: ['Level', 'Lv', 'HP', 'HP', 'MP', 'MP', 'TP', 'TP', 'EXP'], params: ['Max HP', 'Max MP', 'Attack', 'Defense', 'Spirit', 'Agility'], commands: [], messages: {} } } };
// The player reads `database.<table>[id]`, as for MV, whose arrays hold a null at index 0: LCF records come in file order, so each table is
// placed at its own id (a gap is null). Without this the party leader, the enemies of a troop and every item were the neighbouring record.
function byId(list) {
  const table = [];
  for (const entry of list) table[entry.id] = entry;
  for (let index = 0; index < table.length; index++) table[index] ??= null;
  return table;
}
db.actors = database.actors.map(a => ({
  id: a.id, name: a.name, classId: int(a.chunks, 0x39, 1), initialLevel: int(a.chunks, 0x07, 1), maxLevel: int(a.chunks, 0x08, 99) || 99,
  characterName: str(a.chunks, 0x03), characterIndex: int(a.chunks, 0x04), faceName: str(a.chunks, 0x0f), faceIndex: int(a.chunks, 0x10),
  equips: shorts(findChunk(a.chunks, 0x33)).slice(0, 5), battleCommands: shorts(findChunk(a.chunks, 0x50)), params: paramTable(a.chunks, 0x1f), expCurve: expCurveFor(a), profile: str(a.chunks, 0x02), traits: [],
}));
db.actors = byId(db.actors);
db.classes = (database.classes || []).map(c => ({ id: c.id, name: c.name, battleCommands: shorts(findChunk(c.chunks, 0x50)), params: paramTable(c.chunks, 0x1f), learnings: learnings(c.chunks), expParams: [30, 20, 30, 30], traits: [] }));
db.classes = byId(db.classes);
let subsetId = 4;
db.battleCommands = [];
for (const command of database.battleCommands || []) {
  const converted = { id: command.id, name: command.name, type: int(command.chunks, 0x02) };
  if (converted.type === 2) converted.subset = subsetId++;
  db.battleCommands[command.id] = converted;
}
db.skills = database.skills.map(s => {
  const power = int(s.chunks, 0x18), phys = int(s.chunks, 0x15), mag = int(s.chunks, 0x16);
  const stateEffects = findChunk(s.chunks, 0x2a)?.data || new Uint8Array(0);
  const effects = [...stateEffects].flatMap((on, index) => on ? [{ code: 21, dataId: index + 1, value1: 1, value2: 0 }] : []);
  return {
    id: s.id, name: s.name, description: str(s.chunks, 0x02), type: int(s.chunks, 0x08), mpCost: int(s.chunks, 0x0b), tpCost: 0,
    scope: [1, 2, 11, 7, 8, 11][int(s.chunks, 0x0c)] ?? 1, occasion: 1, speed: 0, successRate: int(s.chunks, 0x19, 100) || 100,
    repeats: 1, tpGain: 0, hitType: phys >= mag ? 1 : 2, animationId: int(s.chunks, 0x0e),
    damage: { type: flag(s.chunks, 0x1f) ? 1 : 0, elementId: 0, formula: power || phys || mag ? `Math.max(${power} + a.atk * ${phys} / 100 + a.mat * ${mag} / 100 - b.def / 2, 0)` : '0', variance: int(s.chunks, 0x17, 20), critical: false },
    effects, message1: str(s.chunks, 0x03), message2: str(s.chunks, 0x04), note: '',
  };
});
db.skills = byId(db.skills);
const itemTables = { items: [], weapons: [], armors: [] };
for (const item of database.items) {
  const type = int(item.chunks, 0x03);
  unifiedType.set(item.id, type);
  const base = { id: item.id, name: item.name, description: str(item.chunks, 0x02), price: int(item.chunks, 0x05), note: '' };
  if (type === 1) itemTables.weapons.push({ ...base, params: [0, 0, int(item.chunks, 0x0b), int(item.chunks, 0x0c), int(item.chunks, 0x0d), int(item.chunks, 0x0d), int(item.chunks, 0x0e), 0], traits: [], animationId: int(item.chunks, 0x14), wtypeId: 0, etypeId: 1 });
  else if (type >= 2 && type <= 5) itemTables.armors.push({ ...base, params: [0, 0, int(item.chunks, 0x0b), int(item.chunks, 0x0c), int(item.chunks, 0x0d), int(item.chunks, 0x0d), int(item.chunks, 0x0e), 0], traits: [], atypeId: type, etypeId: type });
  else itemTables.items.push({
    ...base, itypeId: 1, consumable: true, scope: 7, occasion: 0, speed: 0, successRate: 100, repeats: 1, tpGain: 0, hitType: 0, animationId: 0,
    damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false },
    effects: [
      ...(int(item.chunks, 0x21) || int(item.chunks, 0x20) ? [{ code: 11, dataId: 0, value1: int(item.chunks, 0x20) / 100, value2: int(item.chunks, 0x21) }] : []),
      ...(int(item.chunks, 0x23) || int(item.chunks, 0x22) ? [{ code: 12, dataId: 0, value1: int(item.chunks, 0x22) / 100, value2: int(item.chunks, 0x23) }] : []),
    ],
  });
}
Object.assign(db, itemTables);
for (const table of ['items', 'weapons', 'armors']) db[table] = byId(db[table]);
const battleIds = { attackSkill: db.skills.length, guardSkill: db.skills.length + 1, escapeSkill: db.skills.length + 2, waitSkill: db.skills.length + 3, guardState: 0 };
db.system.battleIds = battleIds;
const spareSkill = (id, name, extra = {}) => ({ id, name, description: '', mpCost: 0, tpCost: 0, scope: 0, occasion: 1, speed: 0, successRate: 100, repeats: 1, tpGain: 0, hitType: 0, animationId: 0, damage: { type: 0, elementId: 0, formula: '0', variance: 0, critical: false }, effects: [], message1: '', message2: '', note: '', ...extra });
db.skills[battleIds.attackSkill] = spareSkill(battleIds.attackSkill, 'Attack', { scope: 1, hitType: 1, damage: { type: 1, elementId: 0, formula: 'Math.max(a.atk * 2 - b.def, 0)', variance: 20, critical: false } });
db.skills[battleIds.guardSkill] = spareSkill(battleIds.guardSkill, 'Guard', { scope: 11 });
db.skills[battleIds.escapeSkill] = spareSkill(battleIds.escapeSkill, 'Escape', { scope: 11, effects: [{ code: 41, dataId: 0, value1: 0, value2: 0 }] });
db.skills[battleIds.waitSkill] = spareSkill(battleIds.waitSkill, 'Wait', { scope: 0 });

db.enemies = database.enemies.map(e => ({
  id: e.id, name: e.name, battlerName: str(e.chunks, 0x02), battlerHue: int(e.chunks, 0x03),
  params: [int(e.chunks, 0x04), int(e.chunks, 0x05), int(e.chunks, 0x06), int(e.chunks, 0x07), int(e.chunks, 0x08), int(e.chunks, 0x08), int(e.chunks, 0x09), int(e.chunks, 0x09)],
  exp: int(e.chunks, 0x0b), gold: int(e.chunks, 0x0c),
  dropItems: int(e.chunks, 0x0d) ? [{ kind: 0, dataId: int(e.chunks, 0x0d), denominator: Math.max(1, Math.round(100 / Math.max(1, int(e.chunks, 0x0e, 100)))) }] : [],
  actions: readArray(findChunk(e.chunks, 0x2a)?.data || new Uint8Array(0)).map(a => ({ skillId: int(a.chunks, 1) === 1 ? int(a.chunks, 3, battleIds.attackSkill) : battleIds.attackSkill, rating: int(a.chunks, 0x0d, 5), conditionType: int(a.chunks, 0x05), conditionParam1: int(a.chunks, 0x06), conditionParam2: int(a.chunks, 0x07) })),
  traits: [],
}));
db.enemies = byId(db.enemies);
db.troops = database.troops.map(t => ({
  id: t.id, name: t.name,
  members: readArray(findChunk(t.chunks, 2)?.data || new Uint8Array(0)).map(m => ({ enemyId: int(m.chunks, 1), x: int(m.chunks, 2, 256), y: int(m.chunks, 3, 160), hidden: flag(m.chunks, 5) })),
  pages: [],
}));
db.troops = byId(db.troops);
db.states = database.states.map(s => ({ id: s.id, name: s.name, restriction: 0, priority: 50, removeAtBattleEnd: false, traits: [], note: '' }));
db.states = byId(db.states);
battleIds.guardState = db.states.length;
db.states[battleIds.guardState] = { id: battleIds.guardState, name: 'Guard', restriction: 0, priority: 0, removeAtBattleEnd: true, traits: [], note: '' };
db.troopEvents = Object.fromEntries(database.troops.map(t => {
  const pages = readArray(findChunk(t.chunks, 0x0b)?.data || new Uint8Array(0)).map(page => {
    const condition = subChunks(findChunk(page.chunks, 0x02));
    const bits = findChunk(condition, 0x01)?.data || new Uint8Array(0);
    const bit = index => Boolean(bits[index >> 3] & (1 << (index & 7)));
    const enabled = {
      switchA: bit(0), switchB: bit(1), variable: bit(2), turn: bit(3),
      fatigue: database.rpg2k3 && bit(4), enemyHp: bit(database.rpg2k3 ? 5 : 4), actorHp: bit(database.rpg2k3 ? 6 : 5),
      turnEnemy: database.rpg2k3 && bit(7), turnActor: database.rpg2k3 && bit(8), commandActor: database.rpg2k3 && bit(9),
    };
    if (enabled.fatigue) console.warn(`convert-lcf: troop ${t.id} page ${page.id} uses the RPG2003 fatigue trigger, which the player does not model`);
    const fields = {
      noCondition: !Object.values(enabled).some(Boolean),
      switchA: enabled.switchA ? String(int(condition, 0x02, 1)) : undefined,
      switchB: enabled.switchB ? String(int(condition, 0x03, 1)) : undefined,
      variable: enabled.variable ? String(int(condition, 0x04, 1)) : undefined,
      variableAtLeast: enabled.variable ? int(condition, 0x05) : undefined,
      turnValid: enabled.turn, turnA: int(condition, 0x06), turnB: int(condition, 0x07),
      unsupportedCondition: enabled.fatigue,
      enemyHp: enabled.enemyHp ? { index: int(condition, 0x0a) - 1, min: int(condition, 0x0b), max: int(condition, 0x0c, 100) } : undefined,
      actorHp: enabled.actorHp ? { actorId: int(condition, 0x0d, 1), min: int(condition, 0x0e), max: int(condition, 0x0f, 100) } : undefined,
      turnEnemy: enabled.turnEnemy ? { index: int(condition, 0x10) - 1, first: int(condition, 0x11), interval: int(condition, 0x12) } : undefined,
      turnActor: enabled.turnActor ? { actorId: int(condition, 0x13, 1), first: int(condition, 0x14), interval: int(condition, 0x15) } : undefined,
      commandActor: enabled.commandActor ? { actorId: int(condition, 0x16, 1), commandId: int(condition, 0x17, 1) } : undefined,
    };
    const commands = findChunk(page.chunks, 0x0c);
    const converted = commands ? convertPageStory(parseCommands(commands.data), { troopId: t.id, eventId: page.id, battle: true }) : { commands: [] };
    return { engine: 'lcf', span: 0, conditions: Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)), commands: converted.commands, ...(converted.story ? { story: converted.story } : {}) };
  });
  return [String(t.id), pages];
}));

// Compile runtime fallbacks for recursive/deep common-event calls after the
// item id table is complete, since Control Variables operands classify items
// through that table.
const characterNames = new Set();
const commonEvents = Object.fromEntries([...databaseMaps.commonEvents].map(([id, data]) => [
  String(id), inlineCommands(parseCommands(data), {}, `common:${id}`),
]));

// Maps and events.
const mapFiles = files.filter(name => /^Map\d+\.lmu$/i.test(name)).sort();
const maps = [];
for (const file of mapFiles) {
  const id = Number(file.match(/\d+/)[0]);
  const raw = parseMap(await readFile(join(source, file)));
  const size = raw.width * raw.height;
  const layer = tiles => Array.from({ length: size }, (_, i) => chipsetFrameFor(tiles[i] || 0));
  const empty = Array(size).fill(0);
  const mwgEvents = raw.events.map(event => ({
    id: String(event.id), name: event.name, x: event.x, y: event.y,
    pages: event.pages.map(page => {
      const condition = subChunks(findChunk(page.chunks, 0x02));
      const conditions = [];
      const flags = int(condition, 1);
      if (flags & 1) conditions.push({ switch: String(int(condition, 2, 1)), equals: true });
      if (flags & 2) conditions.push({ switch: String(int(condition, 3, 1)), equals: true });
      if (flags & 4) conditions.push({ variable: String(int(condition, 4, 1)), atLeast: int(condition, 5) });
      const commandsData = findChunk(page.chunks, 0x34);
      const eventId = event.id;
      const converted = commandsData
        ? convertPageStory(parseCommands(commandsData.data), { mapId: id, eventId, rawEvents: raw.events })
        : { commands: [] };
      const spriteName = str(page.chunks, 0x15);
      if (spriteName) characterNames.add(spriteName);
      const movement = convertPageMovement(page.chunks, event.id);
      return {
        trigger: ['action', 'touch', 'eventTouch', 'autorun', 'parallel'][int(page.chunks, 0x21)] || 'action',
        conditions,
        commands: converted.commands,
        ...(converted.story ? { story: converted.story } : {}),
        ...(movement ? { movement } : {}),
        through: int(page.chunks, 0x22) === 0,
        priorityType: int(page.chunks, 0x22) === 1 ? 1 : 0,
        image: spriteName ? { name: spriteName, index: int(page.chunks, 0x16), direction: [8, 6, 2, 4][int(page.chunks, 0x17, 2)] || 2, pattern: Math.min(2, int(page.chunks, 0x18, 1)) } : null,
      };
    }),
  }));
  const info = tree.maps.find(map => map.id === id);
  maps.push({
    id, info: info ? { id, name: info.name, parentId: info.parentId } : { id, name: `Map ${id}` },
    data: { width: raw.width, height: raw.height, data: [...layer(raw.lower), ...layer(raw.upper), ...empty, ...empty, ...empty, ...empty], tilesetId: raw.chipsetId, encounterList: [], encounterStep: 30, autoplayBgm: false, bgm: null, autoplayBgs: false, bgs: null },
    mwgEvents,
  });
}

// Assets: chipsets, character sets, pictures and audio keep their folders.
await mkdir(join(output, 'assets', 'img', 'tilesets'), { recursive: true });
await mkdir(join(output, 'assets', 'img', 'characters'), { recursive: true });
const unconvertedImages = [];
const copyTree = async (from, to, exts, { transparent = true } = {}) => {
  if (!existsSync(from)) return 0;
  await mkdir(to, { recursive: true });
  let count = 0;
  const entries = await readdir(from);
  const names = new Set(entries.map(entry => entry.toLowerCase()));
  for (const entry of entries) {
    const extension = extname(entry).toLowerCase();
    if (exts && !exts.includes(extension)) continue;
    // The player asks for <name>.png: BMP and XYZ files (palette images whose entry 0 is the transparent colour) become PNGs,
    // unless the project already ships a PNG of that name.
    if (extension === '.bmp' || extension === '.xyz') {
      const png = `${basename(entry, extname(entry))}.png`;
      if (names.has(png.toLowerCase())) continue;
      try { await writeFile(join(to, png), toPng(await readFile(join(from, entry)), extension, { transparent })); count++; continue; }
      catch (error) { unconvertedImages.push(`${entry}: ${error.message}`); }
    }
    await copyFile(join(from, entry), join(to, entry)); count++;
  }
  return count;
};
const imageExts = ['.png', '.bmp', '.xyz'];
await copyTree(join(source, 'ChipSet'), join(output, 'assets', 'img', 'tilesets'), imageExts);
await copyTree(join(source, 'CharSet'), join(output, 'assets', 'img', 'characters'), imageExts);
await copyTree(join(source, 'Picture'), join(output, 'assets', 'img', 'pictures'), imageExts);
await copyTree(join(source, 'FaceSet'), join(output, 'assets', 'img', 'faces'), imageExts);
await copyTree(join(source, 'Panorama'), join(output, 'assets', 'img', 'parallaxes'), imageExts, { transparent: false });
await copyTree(join(source, 'Title'), join(output, 'assets', 'img', 'titles1'), imageExts, { transparent: false });
if (unconvertedImages.length) console.warn(`convert-lcf: ${unconvertedImages.length} image(s) kept as they are (not decodable): ${unconvertedImages.slice(0, 5).join('; ')}`);
for (const [folder, kind] of [['Music', 'bgm'], ['Sound', 'se']]) {
  const from = join(source, folder);
  if (!existsSync(from)) continue;
  const to = join(output, 'assets', 'audio', kind);
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from)) {
    const ext = extname(entry).toLowerCase();
    if (!['.mp3', '.ogg', '.wav', '.mid', '.midi'].includes(ext)) continue;
    await copyFile(join(from, entry), join(to, entry));
  }
}
const audioIndex = buildAudioIndex(join(output, 'assets', 'audio'));

const firstActor = db.actors.find(a => a && startParty.includes(a.id)) || db.actors.find(Boolean) || {};
const startMap = maps[0];
const manifest = {
  // "version" first: readManifestConverterVersion reads only the first bytes of the file.
  format: 'MWGP', version: 1, converter: { version: CONVERTER_VERSION, name: 'convert-lcf' },
  source: { engine: database.rpg2k3 ? 'rpg-maker-2003' : 'rpg-maker-2000', projectName: basename(source), title: titleName || basename(source) },
  display: { tileSize: 16, font: null },
  initialMapId: startMap?.id || 1,
  player: { mapId: startMap?.id || 1, x: Math.min(9, (startMap?.data.width || 20) - 1), y: Math.min(7, (startMap?.data.height || 15) - 1), direction: 2 },
  playerSprite: { name: firstActor.characterName || '', index: firstActor.characterIndex || 0 },
  characterFrames: Object.fromEntries([...characterNames, firstActor.characterName].filter(Boolean).map(name => [name, { format: 'rm2k', big: false, object: false, fw: 24, fh: 32 }])),
  assets: { root: 'assets', kind: 'decoded', tilesets: true, characters: true, pictures: true, faces: true, audio: Object.keys(audioIndex.bgm).length > 0 },
  audio: { index: audioIndex, system: {}, soundfont: null },
  tilesets, maps, database: db, commonEvents,
  // 2000/2003 items, weapons and armors share one id space: the kind (1 weapon, 2-5 armor type) of the ids a variable can name.
  itemKinds: Object.fromEntries([...unifiedType].filter(([, type]) => type >= 1 && type <= 5)),
  plugins: [], compatibility: { commands: {} }, titleScreen: { title1Name: '', title2Name: '', drawGameTitle: true },
};
await mkdir(output, { recursive: true });
await writeFile(join(output, 'mwgp.json'), JSON.stringify(manifest));
console.log(JSON.stringify({ project: basename(source), maps: maps.length, events: maps.reduce((n, m) => n + m.mwgEvents.length, 0), tilesets: tilesets.length, actors: db.actors.filter(Boolean).length, out: output }, null, 2));
